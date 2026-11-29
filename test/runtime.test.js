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
    assert.equal(fs.statSync(target).mode & 0o777, 0o700);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('process failures report actionable Linux diagnostics', () => {
  assert.match(runtime.formatProcessError('ffmpeg', { code: 'ENOENT' }), /not found on PATH/);
  assert.match(runtime.formatProcessError('ffprobe', { code: 'EACCES' }), /permissions/);
  assert.equal(runtime.formatProcessError('ffmpeg', new Error('failed'), 'line one\nline two'), 'line one | line two');
});

test('unsupported native hosts receive Linux and Docker guidance before state is written', () => {
  assert.doesNotThrow(() => runtime.assertSupportedHost('linux'));
  assert.throws(() => runtime.assertSupportedHost('darwin'), /Unsupported native host.*Linux Docker/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-host-guard-'));
  const state = path.join(root, 'must-not-exist');
  const preload = path.join(root, 'native-host.js');
  fs.writeFileSync(preload, "Object.defineProperty(process, 'platform', { value: 'win32' });\n");
  try {
    for (const entry of ['server.js', 'scripts/doctor.js']) {
      const result = spawnSync(process.execPath, ['--require', preload, path.resolve(entry)], {
        encoding: 'utf8', env: { ...process.env, STASH_DATA_DIR: state },
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr + result.stdout, /Unsupported native host.*Linux Docker/);
      assert.equal(fs.existsSync(state), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Node.js 22 is the enforced runtime floor', () => {
  assert.equal(runtime.assertSupportedNodeVersion('22.0.0'), 22);
  assert.throws(() => runtime.assertSupportedNodeVersion('20.19.0'), /requires Node\.js 22 or newer/);
});

test('Linux hardware candidates retain NVENC, VAAPI, QSV and AMF', () => {
  assert.deepEqual(
    thumbs._test.getGpuEncoders({
      vaapiDevices: ['/dev/dri/renderD128', '/dev/dri/renderD129'],
    }).map((item) => item.name),
    ['h264_nvenc', 'h264_vaapi', 'h264_vaapi', 'h264_qsv', 'h264_amf']
  );
});

test('VAAPI discovery sorts render nodes and supports an explicit override', () => {
  const fsImpl = { readdirSync: () => ['card0', 'renderD130', 'renderD128', 'renderD129'] };
  assert.deepEqual(
    thumbs._test.findVaapiDevices({ env: {}, fsImpl }),
    ['/dev/dri/renderD128', '/dev/dri/renderD129', '/dev/dri/renderD130']
  );
  assert.deepEqual(
    thumbs._test.findVaapiDevices({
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

test('JPEG XR tries FFmpeg first and falls back to a bounded Linux decoder', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-jxr-test-'));
  const source = path.join(root, 'capture.jxr');
  const destination = path.join(root, 'capture.jpg');
  const { renderJpegXr } = require('../lib/jpeg-xr');
  const info = { width: 32, height: 24, orientation: 0, linear: false };
  fs.writeFileSync(source, 'fixture');
  try {
    const tmpDir = path.join(root, 'tmp');
    fs.mkdirSync(tmpDir);
    const inspect = () => info;
    const validate = async () => {
      assert.ok(fs.existsSync(destination));
      return info;
    };
    await assert.rejects(
      renderJpegXr(source, destination, 'thumbnail', tmpDir, {
        inspect,
        encode: async () => { throw new Error('decoder missing'); },
        decode: async () => { throw new Error('JxrDecApp was not found on PATH'); },
      }),
      /JPEG XR conversion failed: JxrDecApp was not found on PATH/
    );
    assert.deepEqual(fs.readdirSync(tmpDir), []);

    const calls = [];
    const engine = await renderJpegXr(source, destination, 'thumbnail', tmpDir, {
      inspect, validate,
      encode: async (input) => {
        calls.push(input);
        if (calls.length === 1) return; // Some builds exit without output.
        assert.equal(path.extname(input), '.tif');
        fs.writeFileSync(destination, 'rendered');
      },
      decode: async (input, output) => {
        assert.equal(input, source);
        fs.writeFileSync(output, 'converted');
      },
    });
    assert.equal(engine, 'JxrDecApp (SDR)');
    assert.equal(calls.length, 2);
    assert.equal(fs.readFileSync(destination, 'utf8'), 'rendered');
    assert.deepEqual(fs.readdirSync(tmpDir), []);
    assert.equal(fs.readFileSync(source, 'utf8'), 'fixture');

    assert.equal(await renderJpegXr(source, destination, 'thumbnail', tmpDir, {
      inspect, validate,
      encode: async () => fs.writeFileSync(destination, 'direct render'),
      decode: async () => assert.fail('The direct decoder succeeded'),
    }), 'FFmpeg (SDR)');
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
