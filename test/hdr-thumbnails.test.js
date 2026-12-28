const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { cacheEntry, legacyEntriesFor } = require('../lib/cache-identity');

test('HDR-capable formats replace pre-tone-map WebP keys while keeping them readable', () => {
  for (const ext of ['AVIF', 'heic', 'heif', 'png']) {
    const source = { relative: 'Game/sample.' + ext, namespace: 'test', signature: ['1'] };
    for (const width of [320, 640]) {
      const current = cacheEntry(source, 'thumbnail', { width });
      const [previous] = legacyEntriesFor(source, 'thumbnail', { width });
      assert.deepEqual(previous.recipe, [`webp-w${width}-q85-smartframe`, 2]);
      assert.notEqual(current.key, previous.key);
    }
  }
});

function writeAvif(file, transfer, levels) {
  // Five neutral patches in 10-bit limited range, followed by a red patch.
  const pixels = 960 * 120;
  const frame = Buffer.alloc(pixels * 3);
  for (let i = 0; i < pixels; i++) {
    const patch = Math.floor((i % 960) / 160);
    frame.writeUInt16LE(64 + Math.round(876 * (levels[patch] ?? 0.35)), i * 2);
  }
  for (let i = 0; i < pixels / 4; i++) {
    const red = i % 480 >= 400;
    frame.writeUInt16LE(red ? 400 : 512, pixels * 2 + i * 2);
    frame.writeUInt16LE(red ? 720 : 512, pixels * 2.5 + i * 2);
  }
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv420p10le',
    '-s', '960x120', '-i', 'pipe:0', '-frames:v', '1', '-c:v', 'libaom-av1',
    '-cpu-used', '8', '-crf', '0', '-still-picture', '1', '-color_range', 'tv',
    '-vf', 'setparams=color_primaries=bt2020:colorspace=bt2020nc:color_trc=' + transfer,
    '-color_trc', transfer, '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc', file], { input: frame });
}

test('AVIF thumbnails tone map PQ and HLG while preserving SDR levels', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-avif-'));
  const root = path.join(tmp, 'captures');
  process.env.STASH_DATA_DIR = path.join(tmp, 'state');
  fs.mkdirSync(process.env.STASH_DATA_DIR);
  fs.mkdirSync(path.join(root, 'Game'), { recursive: true });
  const thumbs = require('../thumbs');
  t.after(() => {
    thumbs.getCache().close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const fixtures = {
    smpte2084: [0, 0.15, 0.357, 0.508, 0.752], // 0, 1, 18, 100 and 1000 nits
    'arib-std-b67': [0, 0.1, 0.35, 0.75, 1],
    bt709: [0, 0.15, 0.357, 0.508, 0.752],
  };
  const captures = Object.entries(fixtures).map(([transfer, levels]) => {
    const relative = 'Game/' + transfer + '.AVIF';
    writeAvif(path.join(root, relative), transfer, levels);
    return { path: relative, type: 'image', mtime: 1 };
  });
  await thumbs.pregenerate({ Game: captures }, root);
  for (const capture of captures) {
    for (const width of [320, 640]) {
      const file = thumbs.lookup(root, capture.path, 'thumbnail', { width, allowFallback: false });
      assert.ok(file, capture.path);
      try {
        const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', file.path, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
        assert.equal(rgb.length, width * width / 8 * 3);
        const samples = Array.from({ length: 6 }, (_, i) => {
          const offset = 3 * (width * width / 16 + Math.floor((i + 0.5) * width / 6));
          return [...rgb.subarray(offset, offset + 3)];
        });
        t.diagnostic(capture.path + ' ' + width + ' ' + JSON.stringify(samples));
        const [black, shadow, mid, white, peak] = samples.map(pixel => pixel[0]);
        assert.ok(black < 5 && shadow > black && mid > shadow && white > mid && peak > white + 8);
        if (capture.path.includes('bt709')) {
          assert.ok(Math.abs(white - 130) < 6);
        } else {
          assert.ok(shadow < 32 && mid > 110 && white > 180 && peak > 240);
          for (const patch of samples.slice(0, 5)) assert.ok(Math.max(...patch) - Math.min(...patch) < 6);
          const [r, g, b] = samples[5];
          assert.ok(r > Math.max(g, b) + 120);
        }
      } finally { file.close(); }
    }
  }
});
