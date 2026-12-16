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

test('Node.js 24 is the enforced runtime floor', () => {
  assert.equal(runtime.assertSupportedNodeVersion('24.0.0'), 24);
  assert.throws(() => runtime.assertSupportedNodeVersion('22.23.5'), /requires Node\.js 24 or newer/);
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

test('unchanged normalized render settings retain cached and in-flight hardware probes', async t => {
  thumbs.setRenderMode('hardware', 'auto');
  thumbs._test.invalidateEncoderProbe();
  t.after(() => { thumbs.setRenderMode('software', 'auto'); thumbs._test.invalidateEncoderProbe(); });
  const gate = Promise.withResolvers();
  const result = { available: [], best: null };
  let calls = 0;
  const runProbe = async () => { calls++; await gate.promise; return result; };
  const first = thumbs.getRenderCapabilities({ runProbe });
  thumbs.setRenderMode('gpu', ' auto ');
  const second = thumbs.getRenderCapabilities({ runProbe });
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [result, result]);
  thumbs.setRenderMode('hardware');
  assert.equal(await thumbs.getRenderCapabilities({ runProbe }), result);
  assert.equal(calls, 1);
  thumbs.setRenderMode('hardware', '/dev/dri/renderD129');
  await thumbs.getRenderCapabilities({ runProbe });
  assert.equal(calls, 2, 'changing the selected device refreshes qualification');
  await thumbs.getRenderCapabilities({ runProbe, force: true });
  assert.equal(calls, 3, 'explicit refresh remains available');
});

test('probe TTL starts on completion and an invalidated result cannot overwrite a fresh probe', async t => {
  thumbs._test.invalidateEncoderProbe();
  t.after(() => thumbs._test.invalidateEncoderProbe());
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const result = { available: [], best: null };
  const runProbe = async () => { calls++; now += 310000; return result; };
  await thumbs.getRenderCapabilities({ runProbe });
  await thumbs.getRenderCapabilities({ runProbe });
  assert.equal(calls, 1, 'a slow probe is fresh when it completes');
  now += 300001;
  await thumbs.getRenderCapabilities({ runProbe });
  assert.equal(calls, 2);

  const gate = Promise.withResolvers();
  const old = thumbs.getRenderCapabilities({ force: true, runProbe: () => gate.promise });
  await new Promise(setImmediate);
  thumbs._test.invalidateEncoderProbe();
  const fresh = { available: [], best: null, fresh: true };
  await thumbs.getRenderCapabilities({ runProbe: async () => fresh });
  gate.resolve(result);
  await old;
  assert.equal(await thumbs.getRenderCapabilities({ runProbe: () => assert.fail('must use fresh cache') }), fresh);
});

test('encoder probe suppresses duplicate logs until detected capabilities change', async t => {
  thumbs._test.invalidateEncoderProbe();
  t.after(() => thumbs._test.invalidateEncoderProbe());
  const term = require('../term');
  const infoLog = t.mock.method(term, 'logInfo', () => {});
  const successLog = t.mock.method(term, 'logSuccess', () => {});
  const candidates = thumbs._test.getGpuEncoders({ vaapiDevices: ['/dev/dri/renderD128'] });
  const listEncoders = async () => ' V..... h264_nvenc \n V..... h264_vaapi \n V..... h264_qsv \n';
  const probeMediaTools = async () => ({ ffmpeg: { available: true, version: '7.1' }, ffprobe: { available: true, version: '7.1' } });

  let run = 0;
  let vaapiWorks = true;
  const testEncoder = async (enc) => {
    if (enc.name === 'h264_vaapi') return vaapiWorks ? { ok: true } : { ok: false, reason: 'device busy' };
    return { ok: false, reason: `Task finished with error code: -22 | [vost#0:0/${enc.name} @ 0x${(0x1000 + run).toString(16)}] failed` };
  };
  const runOnce = () => thumbs._test.runEncoderProbe({
    probeMediaTools,
    listEncoders,
    getGpuEncoders: () => candidates,
    testEncoder,
  });

  run = 1;
  const first = await runOnce();
  assert.equal(first.best.name, 'h264_vaapi');
  assert.equal(infoLog.mock.calls.length, 3);
  assert.equal(successLog.mock.calls.length, 1);

  run = 2;
  const second = await runOnce();
  assert.equal(second.best.name, 'h264_vaapi');
  assert.equal(infoLog.mock.calls.length, 3, 'identical outcomes with different error pointers must not log again');
  assert.equal(successLog.mock.calls.length, 1);

  run = 3;
  vaapiWorks = false;
  const third = await runOnce();
  assert.equal(third.best, null);
  assert.equal(infoLog.mock.calls.length, 7, 'changed outcomes must log again');
  assert.equal(successLog.mock.calls.length, 1);
});
