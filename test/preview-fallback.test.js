const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { validateArtifact } = require('../lib/cache-files');
const { MediaCache } = require('../lib/media-cache');
const { libraryIdentity, describeSource, cacheEntry } = require('../lib/cache-identity');
const { BackgroundJobs } = require('../lib/background-jobs');
const term = require('../term');
const thumbs = require('../thumbs');

const run = promisify(execFile);
const hardware = thumbs._test.getGpuEncoders({ vaapiDevices: ['/dev/dri/renderD128'] })
  .find(enc => enc.name === 'h264_vaapi');
const hardwareChoice = {
  inputArgs: hardware.inputArgs,
  filter: hardware.previewFilter,
  args: hardware.encodeArgs,
  outputArgs: hardware.outputArgs,
  encoder: hardware.name,
  hardware: true,
};

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-preview-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const captures = path.join(root, 'captures');
  fs.mkdirSync(captures);
  const source = path.join(captures, 'source.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=480x270:r=60',
    '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', source,
  ]);
  const output = path.join(root, 'output.mp4');
  const warnings = [];
  t.mock.method(term, 'logWarn', (_scope, message) => warnings.push(message));
  return { root, captures, source, output, warnings };
}

function simulatedHardware(source, attempts, { softwareInvalid = false, fail = false, emptySeek = false } = {}) {
  return async args => {
    const isHardware = args.includes('h264_vaapi');
    const dest = args.at(-1);
    attempts.push({ isHardware, seek: args.includes('-ss') ? args[args.indexOf('-ss') + 1] : '0' });
    assert.equal(fs.existsSync(dest), false, 'discard staged failed attempt before retrying');
    if (isHardware && fail) throw new Error('hardware session unavailable');
    if (!isHardware && emptySeek && args.includes('-ss')) return;
    if (isHardware || softwareInvalid) fs.copyFileSync(source, dest);
    else await run('ffmpeg', args);
  };
}

test('full-range yuvj420p video previews validate and publish without hardware fallback', async t => {
  const { root, captures, output, warnings } = fixture(t);
  const fullRangeSource = path.join(captures, 'full-range.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=60',
    '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-pix_fmt', 'yuvj420p', '-color_range', 'pc', '-y', fullRangeSource,
  ]);
  const fullRangePreview = path.join(root, 'full-range-preview.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error', '-i', fullRangeSource, '-t', '2', '-fpsmax', '24',
    '-vf', "scale='min(iw,480)':-2:flags=lanczos",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuvj420p', '-color_range', 'pc',
    '-an', '-movflags', '+faststart', '-y', fullRangePreview,
  ]);

  const probe = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=pix_fmt', '-of', 'json', fullRangePreview,
  ], { encoding: 'utf8' }));
  assert.equal(probe.streams[0].pix_fmt, 'yuvj420p');

  const validated = await validateArtifact('preview', fullRangePreview);
  assert.equal(validated.width, 480);
  assert.equal(validated.height, 270);
  assert.equal(validated.ext, 'mp4');

  // Hardware preview producing valid full-range yuvj420p stays on hardware without fallback.
  let attempts = 0;
  const result = await thumbs._test.makeVideoPreview(fullRangeSource, output, {
    pickVideoEncodeArgs: async () => hardwareChoice,
    runFfmpeg: async args => { attempts++; fs.copyFileSync(fullRangePreview, args.at(-1)); },
  });
  assert.equal(result.encoder, 'h264_vaapi');
  assert.equal(attempts, 1);
  assert.deepEqual(warnings, []);

  // End-to-end software publish on full-range source also succeeds cleanly.
  const state = path.join(root, 'state');
  fs.mkdirSync(state);
  const library = libraryIdentity(captures);
  const entry = cacheEntry(describeSource(library, 'full-range.mp4'), 'preview', { mode: 'software' });
  const store = new MediaCache(state);
  store.prepare(library);
  t.after(() => store.close());
  const published = await store.publish(entry, 0, async dest => {
    const used = await thumbs._test.makeVideoPreview(fullRangeSource, dest, {
      seekSeconds: 0.25,
      pickVideoEncodeArgs: async () => ({
        inputArgs: [],
        filter: "scale='min(iw,480)':-2:flags=lanczos",
        args: ['-c:v', 'libx264', '-preset', 'ultrafast'],
        outputArgs: ['-pix_fmt', 'yuv420p'],
        encoder: 'libx264',
        hardware: false,
      }),
    });
    return used.encoder;
  }, () => true);
  assert.equal(published, true);
  const cached = store.open(entry);
  assert.ok(cached);
  cached.close();
});

test('invalid nonempty hardware preview falls back to validated software and publishes without backoff', async t => {
  const { root, source, output, warnings } = fixture(t);
  await assert.rejects(validateArtifact('preview', source), /Invalid generated video preview/);
  const state = path.join(root, 'state');
  fs.mkdirSync(state);
  const library = libraryIdentity(path.dirname(source));
  const entry = cacheEntry(describeSource(library, 'source.mp4'), 'preview', { mode: 'hardware' });
  const store = new MediaCache(state);
  store.prepare(library);
  t.after(() => store.close());
  const attempts = [];
  const jobs = new BackgroundJobs(1, 300000, ['preview']);
  const generate = dest => thumbs._test.makeVideoPreview(source, dest, {
    seekSeconds: 0.25,
    pickVideoEncodeArgs: async () => hardwareChoice,
    runFfmpeg: simulatedHardware(source, attempts),
  });
  const published = await jobs.schedule(entry.key, () => store.publish(entry, 0,
    async dest => (await generate(dest)).encoder, () => true), { kind: 'preview', retryable: true });
  assert.equal(published, true);
  assert.equal(jobs.inBackoff(entry.key), false);
  assert.equal(jobs.report().kinds.preview.failed, 0);
  assert.deepEqual(attempts.map(a => a.isHardware), [true, false]);
  assert.deepEqual(attempts.map(a => a.seek), ['0.25', '0.25']);
  assert.match(warnings.join('\n'), /h264_vaapi.*retrying in software/);
  assert.match(warnings.join('\n'), /fps <= 25\.5/);
  assert.match(warnings.join('\n'), /duration > 0 && duration <= 2\.35/);
  const cached = store.open(entry);
  assert.ok(cached);
  try {
    assert.equal(cached.engine, 'libx264');
    await validateArtifact('preview', path.join(state, 'media-cache-v2', 'preview', entry.key, 'output.mp4'));
  } finally { cached.close(); }
  assert.equal(fs.existsSync(output), false);
  assert.equal(fs.readdirSync(path.join(state, 'media-cache-v2', 'preview')).some(n => n.startsWith('.tmp-')), false);
});

test('invalid software fallback is rejected and never published', async t => {
  const { source, output } = fixture(t);
  const attempts = [];
  const state = path.join(path.dirname(output), 'state');
  fs.mkdirSync(state);
  const library = libraryIdentity(path.dirname(source));
  const store = new MediaCache(state);
  store.prepare(library);
  t.after(() => store.close());
  const entry = cacheEntry(describeSource(library, 'source.mp4'), 'preview', { mode: 'hardware' });
  await assert.rejects(store.publish(entry, 0, dest => thumbs._test.makeVideoPreview(source, dest, {
    pickVideoEncodeArgs: async () => hardwareChoice,
    runFfmpeg: simulatedHardware(source, attempts, { softwareInvalid: true }),
  }), () => true), /Invalid generated video preview/);
  assert.equal(store.has(entry), false);
  assert.deepEqual(fs.readdirSync(path.join(state, 'media-cache-v2', 'preview')), []);
  assert.deepEqual(attempts.map(a => a.isHardware), [true, false]);
});

test('execution failures fall back to software, including an empty software seek retry at zero', async t => {
  const { source, output } = fixture(t);
  const attempts = [];
  const result = await thumbs._test.makeVideoPreview(source, output, {
    seekSeconds: 0.25,
    pickVideoEncodeArgs: async () => hardwareChoice,
    runFfmpeg: simulatedHardware(source, attempts, { fail: true, emptySeek: true }),
  });
  assert.equal(result.encoder, 'libx264');
  assert.deepEqual(attempts, [
    { isHardware: true, seek: '0.25' },
    { isHardware: false, seek: '0.25' },
    { isHardware: false, seek: '0' },
  ]);
  await validateArtifact('preview', output);
});

test('each preview validation failure reports the exact condition and measured media values', async t => {
  const { root, source } = fixture(t);
  const cases = [
    { name: 'fps', args: ['-t', '1', '-c:v', 'libx264'], condition: 'fps <= 25.5', actual: /"fps":60/ },
    { name: 'duration', args: ['-r', '24', '-c:v', 'libx264'], condition: 'duration > 0 && duration <= 2.35', actual: /"duration":3/ },
    { name: 'width', args: ['-t', '1', '-vf', 'scale=640:-2', '-r', '24', '-c:v', 'libx264'],
      condition: 'width > 0 && width <= 480', actual: /"width":640/ },
    { name: 'codec', args: ['-t', '1', '-r', '24', '-c:v', 'mpeg4'], condition: 'codec == h264', actual: /"codec":"mpeg4"/ },
    { name: 'pixel format', args: ['-t', '1', '-r', '24', '-c:v', 'libx264', '-pix_fmt', 'yuv444p'],
      condition: 'pixel format in {yuv420p, yuvj420p}', actual: /"pixelFormat":"yuv444p"/ },
  ];
  for (const item of cases) await t.test(item.name, async () => {
    const dest = path.join(root, item.name + '.mp4');
    await run('ffmpeg', ['-v', 'error', '-i', source, ...item.args, '-y', dest]);
    await assert.rejects(validateArtifact('preview', dest), error => {
      assert.ok(error.message.includes('failed ' + item.condition), error.message);
      assert.match(error.message, item.actual);
      for (const field of ['fps', 'duration', 'width', 'height', 'codec', 'pixelFormat']) {
        assert.ok(error.message.includes('"' + field + '":'), error.message);
      }
      return true;
    });
  });
});
