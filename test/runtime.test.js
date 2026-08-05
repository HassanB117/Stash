const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const test = require('node:test');
const runtime = require('../lib/runtime');
const thumbs = require('../thumbs');

test('resolveDataDir preserves the legacy default and accepts absolute overrides', () => {
  const appRoot = path.resolve('example app');
  assert.equal(runtime.resolveDataDir({}, appRoot), path.join(appRoot, 'data'));
  const custom = path.resolve('custom state');
  assert.equal(runtime.resolveDataDir({ STASH_DATA_DIR: custom }, appRoot), path.normalize(custom));
  assert.throws(
    () => runtime.resolveDataDir({ STASH_DATA_DIR: 'relative/state' }, appRoot),
    /must be an absolute path/
  );
});

test('assertDirectoryWritable creates a private writable directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-runtime-test-'));
  const target = path.join(root, 'state with spaces');
  try {
    assert.equal(runtime.assertDirectoryWritable(target), target);
    assert.equal(fs.statSync(target).isDirectory(), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(target).mode & 0o777, 0o700);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('process failures become actionable cross-platform messages', () => {
  assert.match(runtime.formatProcessError('ffmpeg', { code: 'ENOENT' }), /not found on PATH/);
  assert.match(runtime.formatProcessError('ffprobe', { code: 'EACCES' }), /permissions/);
  assert.equal(runtime.formatProcessError('ffmpeg', new Error('failed'), 'line one\nline two'), 'line one | line two');
});

test('platform labels cover the three supported native platforms', () => {
  assert.equal(runtime.platformLabel('win32'), 'Windows');
  assert.equal(runtime.platformLabel('linux'), 'Linux');
  assert.equal(runtime.platformLabel('darwin'), 'macOS');
});

test('Node.js 22 is the enforced runtime floor', () => {
  assert.equal(runtime.assertSupportedNodeVersion('22.0.0'), 22);
  assert.throws(() => runtime.assertSupportedNodeVersion('20.19.0'), /requires Node\.js 22 or newer/);
});

test('hardware candidates are ordered per operating system', () => {
  assert.deepEqual(
    thumbs._test.getGpuEncoders({ platform: 'win32' }).map((item) => item.name),
    ['h264_nvenc', 'h264_amf', 'h264_qsv']
  );
  assert.deepEqual(
    thumbs._test.getGpuEncoders({
      platform: 'linux',
      vaapiDevices: ['/dev/dri/renderD128', '/dev/dri/renderD129'],
    }).map((item) => item.name),
    ['h264_nvenc', 'h264_vaapi', 'h264_vaapi', 'h264_qsv', 'h264_amf']
  );
  const mac = thumbs._test.getGpuEncoders({ platform: 'darwin' });
  assert.deepEqual(mac.map((item) => item.name), ['h264_videotoolbox']);
  assert.deepEqual(mac[0].encodeArgs, ['-c:v', 'h264_videotoolbox', '-b:v', '1M']);
});

test('VAAPI discovery is Linux-only, sorted, and supports an explicit override', () => {
  const fsImpl = { readdirSync: () => ['card0', 'renderD130', 'renderD128', 'renderD129'] };
  assert.deepEqual(thumbs._test.findVaapiDevices({ platform: 'darwin', fsImpl }), []);
  assert.deepEqual(
    thumbs._test.findVaapiDevices({ platform: 'linux', env: {}, fsImpl }),
    ['/dev/dri/renderD128', '/dev/dri/renderD129', '/dev/dri/renderD130']
  );
  assert.deepEqual(
    thumbs._test.findVaapiDevices({
      platform: 'linux',
      env: { VAAPI_DEVICE: '/dev/dri/renderD140' },
      fsImpl,
    }),
    ['/dev/dri/renderD140']
  );
});

test('encoder probes are coalesced and cached', async () => {
  thumbs._test.invalidateEncoderProbe();
  let calls = 0;
  const result = {
    platform: { id: 'test', label: 'Test', arch: 'test', release: 'test' },
    mediaTools: {},
    available: [],
    best: null,
    recommendedMode: 'software',
  };
  const runProbe = async () => {
    calls++;
    await new Promise((resolve) => setImmediate(resolve));
    return result;
  };
  const [first, second] = await Promise.all([
    thumbs.getRenderCapabilities({ runProbe }),
    thumbs.getRenderCapabilities({ runProbe }),
  ]);
  const third = await thumbs.getRenderCapabilities({ runProbe });
  assert.equal(calls, 1);
  assert.strictEqual(first, result);
  assert.strictEqual(second, result);
  assert.strictEqual(third, result);
  await thumbs.getRenderCapabilities({ runProbe, now: Date.now() + (5 * 60 * 1000) + 1 });
  assert.equal(calls, 2, 'expired probes should be refreshed');
  thumbs._test.invalidateEncoderProbe();
});

test('JPEG XR tries ffmpeg first and only uses WIC fallback on Windows', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-jxr-test-'));
  const source = path.join(root, 'capture.jxr');
  const destination = path.join(root, 'capture.jpg');
  fs.writeFileSync(source, 'fixture');
  try {
    let linuxCalls = 0;
    await assert.rejects(
      thumbs._test.makeImageThumb(source, destination, {
        platform: 'linux',
        runFfmpegFn: async () => {
          linuxCalls++;
          throw new Error('decoder missing');
        },
        convertJxrFn: async () => assert.fail('Linux must not use Windows WIC'),
      }),
      /JPEG XR decoder unavailable in ffmpeg on Linux/
    );
    assert.equal(linuxCalls, 1);

    const calls = [];
    await thumbs._test.makeImageThumb(source, destination, {
      platform: 'win32',
      tmpDir: path.join(root, 'tmp'),
      runFfmpegFn: async (args) => {
        calls.push(args);
        if (calls.length === 1) throw new Error('decoder missing');
        fs.writeFileSync(destination, 'rendered');
      },
      convertJxrFn: async (_input, output) => fs.writeFileSync(output, 'converted'),
    });
    assert.equal(calls.length, 2);
    assert.equal(fs.readFileSync(destination, 'utf8'), 'rendered');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('video thumbnails retry at zero when a seek succeeds without producing a frame', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-video-thumb-test-'));
  const destination = path.join(root, 'thumb.jpg');
  const seeks = [];
  try {
    await thumbs._test.makeVideoThumb('fixture.mp4', destination, {
      runVideoThumb: async (_source, output, seekSeconds) => {
        seeks.push(seekSeconds);
        if (seekSeconds === 0) fs.writeFileSync(output, 'rendered');
      },
    });
    assert.deepEqual(seeks, [1, 0]);
    assert.equal(fs.readFileSync(destination, 'utf8'), 'rendered');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor fails clearly when media tools are missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-doctor-test-'));
  try {
    const result = spawnSync(process.execPath, [path.resolve('scripts/doctor.js')], {
      cwd: path.resolve('.'),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: '',
        STASH_DATA_DIR: root,
        NO_COLOR: '1',
      },
    });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /\[FAIL\] ffmpeg: ffmpeg was not found on PATH/);
    assert.match(result.stdout, /\[FAIL\] ffprobe: ffprobe was not found on PATH/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
