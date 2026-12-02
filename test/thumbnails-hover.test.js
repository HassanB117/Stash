const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { SAMPLE_W, SAMPLE_H, candidateTimestamps, scoreRgbFrame, selectVideoMoment } = require('../lib/video-moment');
const { SCHEMA, libraryIdentity, describeSource, legacyEntriesFor, cacheEntry } = require('../lib/cache-identity');
const { stamp, checksum } = require('../lib/cache-files');

function solidFrame(r, g, b) {
  const buf = Buffer.alloc(SAMPLE_W * SAMPLE_H * 3);
  for (let i = 0; i < buf.length; i += 3) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
  }
  return buf;
}

function texturedFrame(base, contrast, colorBoost = 0) {
  const buf = Buffer.alloc(SAMPLE_W * SAMPLE_H * 3);
  for (let y = 0; y < SAMPLE_H; y++) {
    for (let x = 0; x < SAMPLE_W; x++) {
      const idx = (y * SAMPLE_W + x) * 3;
      const checker = ((x >> 1) + (y >> 1)) % 2 === 0 ? contrast : 0;
      const hud = y < 5 && x < 24 ? 140 : 0;
      buf[idx] = Math.min(255, base + checker + hud + colorBoost);
      buf[idx + 1] = Math.min(255, base + checker + hud);
      buf[idx + 2] = Math.min(255, base + (checker >> 1) + hud);
    }
  }
  return buf;
}

test('video moment selection skips black intro, handles dark gameplay and short clips, and early-exits on rich openings', async () => {
  assert.deepEqual(candidateTimestamps(0.4), [0]);
  assert.deepEqual(candidateTimestamps(null), [0]);
  assert.ok(candidateTimestamps(1.5).length >= 2);
  const longCandidates = candidateTimestamps(10);
  assert.ok(longCandidates.every(t => t <= 8), 'leaves at least 2s for hover playback');

  const black = scoreRgbFrame(solidFrame(2, 2, 2));
  const darkGameplay = scoreRgbFrame(texturedFrame(12, 24, 10));
  const brightGameplay = scoreRgbFrame(texturedFrame(60, 80, 50));
  assert.equal(black.blank, true);
  assert.equal(darkGameplay.blank, false);
  assert.equal(brightGameplay.usableEarly, true);
  assert.ok(darkGameplay.score > black.score);

  // Early-exit when first candidate is already rich (only 1 sample call)
  let calls = 0;
  const early = await selectVideoMoment('rich.mp4', {
    duration: 8,
    sampleFrame: async () => { calls++; return texturedFrame(70, 90, 60); },
  });
  assert.equal(early, 0.25);
  assert.equal(calls, 1);

  // Black intro skips forward to the gameplay moment
  const picked = await selectVideoMoment('black-intro.mp4', {
    duration: 8,
    sampleFrame: async (_src, t) => (t < 1.0 ? solidFrame(0, 0, 0) : texturedFrame(65, 80, 40)),
  });
  assert.ok(picked >= 1.5, 'expected moment past black intro, got ' + picked);

  // Genuinely dark gameplay throughout still picks the richest dark frame
  const darkPicked = await selectVideoMoment('dark-game.mp4', {
    duration: 8,
    sampleFrame: async (_src, t) => (t === 3.0 ? texturedFrame(14, 28, 12) : texturedFrame(8, 10, 4)),
  });
  assert.equal(darkPicked, 3.0);
});

test('responsive WebP thumbnails avoid upscaling, smart moments align poster and 24fps hover, and v2.0.0 JPEG cache degrades safely', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-thumbs-hover-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const state = path.join(tmp, 'state');
  const root = path.join(tmp, 'captures');
  const game = path.join(root, 'Test Game - PC');
  fs.mkdirSync(state);
  fs.mkdirSync(game, { recursive: true });

  // 1. Small 200x120 screenshot (must NOT upscale to 320 or 640)
  const smallPng = path.join(game, 'tiny.png');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=200x120:rate=1', '-frames:v', '1', '-y', smallPng]);

  // 2. 1280x720 screenshot (produces 320x180 and 640x360 WebP)
  const hdPng = path.join(game, 'hd.png');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=1', '-frames:v', '1', '-y', hdPng]);

  // 3. 5s 60fps video: first 1.2s solid black, followed by 3.8s colorful testsrc2
  const blackIntroMp4 = path.join(game, 'black-intro.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'color=black:size=1280x720:rate=60:duration=1.2',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=60:duration=3.8',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', blackIntroMp4,
  ]);

  process.env.STASH_DATA_DIR = state;
  const thumbs = require('../thumbs');
  thumbs.setRenderMode('software', 'auto');

  const library = libraryIdentity(root);
  const store = thumbs.getCache();
  store.prepare(library);
  t.after(() => store.close());

  // Seed a v2.0.0 legacy JPEG cache entry for hd.png BEFORE generating WebP
  const hdRel = 'Test Game - PC/hd.png';
  const hdSource = describeSource(library, hdRel);
  const [legacyThumb] = legacyEntriesFor(hdSource, 'thumbnail');
  const legacyDir = path.join(state, 'media-cache-v2', 'thumbnail', legacyThumb.key);
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacyJpgPath = path.join(legacyDir, 'output.jpg');
  execFileSync('ffmpeg', ['-v', 'error', '-i', hdPng, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', '-y', legacyJpgPath]);
  const legacyStat = fs.statSync(legacyJpgPath, { bigint: true });
  fs.writeFileSync(path.join(legacyDir, 'record.json'), JSON.stringify({
    schema: SCHEMA,
    key: legacyThumb.key,
    category: 'thumbnail',
    source: hdSource,
    recipe: legacyThumb.recipe,
    artifact: { bytes: Number(legacyStat.size), width: 480, height: 270, stamp: stamp(legacyStat), sha256: await checksum(legacyJpgPath) },
    engine: 'FFmpeg',
  }));

  // Before upgrade generation, lookup serves the legacy JPEG with ext='jpg'
  const fallback = thumbs.lookup(root, hdRel, 'thumbnail', { width: 320 });
  assert.ok(fallback, 'legacy JPEG thumbnail should serve during rollout');
  assert.equal(fallback.ext, 'jpg');
  fallback.close();

  // Maintain cache BEFORE replacements exist must KEEP the legacy JPEG
  await thumbs.maintainCache(root, () => true);
  assert.equal(fs.existsSync(legacyDir), true);

  // Pregenerate all captures
  const captures = {
    'Test Game - PC': [
      { path: 'Test Game - PC/tiny.png', type: 'image', mtime: 1 },
      { path: hdRel, type: 'image', mtime: 2 },
      { path: 'Test Game - PC/black-intro.mp4', type: 'video', mtime: 3 },
    ],
  };
  await thumbs.pregenerate(captures, root);

  // Small image must NOT upscale
  for (const w of [320, 640]) {
    const f = thumbs.lookup(root, 'Test Game - PC/tiny.png', 'thumbnail', { width: w, allowFallback: false });
    assert.ok(f);
    assert.equal(f.ext, 'webp');
    try { assert.deepEqual(await thumbs.getImageMeta(f.path), { width: 200, height: 120 }); }
    finally { f.close(); }
  }

  // HD image produces exact 320x180 and 640x360 WebP
  const hd320 = thumbs.lookup(root, hdRel, 'thumbnail', { width: 320, allowFallback: false });
  const hd640 = thumbs.lookup(root, hdRel, 'thumbnail', { width: 640, allowFallback: false });
  assert.equal(hd320.ext, 'webp');
  assert.equal(hd640.ext, 'webp');
  try {
    assert.deepEqual(await thumbs.getImageMeta(hd320.path), { width: 320, height: 180 });
    assert.deepEqual(await thumbs.getImageMeta(hd640.path), { width: 640, height: 360 });
  } finally {
    hd320.close();
    hd640.close();
  }

  // Once BOTH 320 and 640 WebP exist, maintainCache supersedes and cleans up the legacy JPEG
  await thumbs.maintainCache(root, () => true);
  assert.equal(fs.existsSync(legacyDir), false);
  assert.ok(store.has(cacheEntry(hdSource, 'thumbnail', { width: 320 })));
  assert.ok(store.has(cacheEntry(hdSource, 'thumbnail', { width: 640 })));

  // Video poster + hover clip skip the 1.2s black intro and start on a bright frame at <= 24 fps
  const videoPoster = thumbs.lookup(root, 'Test Game - PC/black-intro.mp4', 'thumbnail', { width: 320, allowFallback: false });
  const videoHover = thumbs.lookup(root, 'Test Game - PC/black-intro.mp4', 'preview', { allowFallback: false });
  assert.ok(videoPoster);
  assert.ok(videoHover);
  try {
    const posterRgb = execFileSync('ffmpeg', ['-v', 'error', '-i', videoPoster.path, '-frames:v', '1',
      '-vf', `scale=${SAMPLE_W}:${SAMPLE_H}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
    const hoverFrame0Rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', videoHover.path, '-frames:v', '1',
      '-vf', `scale=${SAMPLE_W}:${SAMPLE_H}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
    const posterMetrics = scoreRgbFrame(posterRgb);
    const hoverMetrics = scoreRgbFrame(hoverFrame0Rgb);
    assert.equal(posterMetrics.blank, false, 'poster must skip black intro');
    assert.equal(hoverMetrics.blank, false, 'hover frame 0 must skip black intro');

    const probe = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration:stream=width,height,avg_frame_rate,codec_name',
      '-of', 'json', videoHover.path,
    ], { encoding: 'utf8' }));
    const s = probe.streams[0];
    assert.equal(s.codec_name, 'h264');
    assert.equal(s.width, 480);
    assert.equal(s.height, 270);
    const [num, den] = s.avg_frame_rate.split('/').map(Number);
    assert.ok(num / den <= 24.5, 'hover fps must be capped at 24 fps, got ' + s.avg_frame_rate);
    assert.ok(Number(probe.format.duration) <= 2.25);
  } finally {
    videoPoster.close();
    videoHover.close();
  }
});
