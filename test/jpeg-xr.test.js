const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const { inspectJpegXr, mapPixel } = require('../lib/jpeg-xr-color');
const JPEG_XR_TEST_IMAGE = path.join(__dirname, '../lib/fixtures/jpeg-xr-sdr.jxr');
const JPEG_XR_HDR_TEST_IMAGE = path.join(__dirname, '../lib/fixtures/jpeg-xr-scrgb.jxr');

test('the linear scRGB curve preserves dark details, color and highlight separation', () => {
  assert.deepEqual(mapPixel(0, 0, 0), [0, 0, 0]);
  assert.deepEqual(mapPixel(0.18, 0.18, 0.18), [118, 118, 118]);
  assert.deepEqual(mapPixel(0.75, 0.75, 0.75), [225, 225, 225]);
  assert.deepEqual(mapPixel(1, 1, 1), [240, 240, 240]);
  assert.deepEqual(mapPixel(2, 2, 2), [250, 250, 250]);
  assert.deepEqual(mapPixel(6, 6, 6), [254, 254, 254]);
  assert.deepEqual(mapPixel(2, 1, 0.25), [250, 184, 97]);
  assert.throws(() => mapPixel(Infinity, 0, 0), /Non-finite/);
});

test('JPEG XR original downloads and full-size previews obey share scope and source availability', { timeout: 90000 }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-jxr-api-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const state = path.join(tmp, 'state');
  const root = path.join(tmp, 'captures');
  const game = path.join(root, 'Game');
  const original = path.join(game, 'hdr %23.JXR');
  const relative = 'Game/' + path.basename(original);
  const good = 'a'.repeat(64);
  const legacy = 'b'.repeat(64);
  const expired = 'c'.repeat(64);
  const bad = 'd'.repeat(64);
  const sibling = path.join(game, 'different.jxr');
  fs.mkdirSync(state);
  fs.mkdirSync(game, { recursive: true });
  fs.copyFileSync(JPEG_XR_HDR_TEST_IMAGE, original);
  fs.copyFileSync(JPEG_XR_TEST_IMAGE, sibling);
  const rotated = fs.readFileSync(JPEG_XR_HDR_TEST_IMAGE);
  const ifd = rotated.readUInt32LE(4);
  for (let i = 0; i < rotated.readUInt16LE(ifd); i++) {
    const offset = ifd + 2 + i * 12;
    if (rotated.readUInt16LE(offset) === 0xbc02) rotated.writeUInt32LE(4, offset + 8);
  }
  const rotatedFile = path.join(game, 'rotated.jxr');
  fs.writeFileSync(rotatedFile, rotated);
  assert.equal(inspectJpegXr(rotatedFile).orientation, 4);
  fs.writeFileSync(path.join(game, 'broken.jxr'), 'invalid');
  assert.equal(inspectJpegXr(original).linear, true);
  assert.equal(inspectJpegXr(sibling).linear, false);

  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({
    username: 'tester', passwordHash: bcrypt.hashSync('fixture-password', 4), capturesPath: root, renderMode: 'software',
  }));
  const row = { file_path: relative, abs_path: original, root_real_path: root, expires_at: Date.now() + 120000 };
  fs.writeFileSync(path.join(state, 'shares.json'), JSON.stringify({
    [good]: row,
    [legacy]: { file_path: relative, expires_at: row.expires_at },
    [expired]: { ...row, expires_at: 1 },
    [bad]: { file_path: 'Game/broken.jxr', expires_at: row.expires_at },
  }));
  Object.assign(process.env, { STASH_DATA_DIR: state, PREGENERATE_THUMBS: 'false', PORT: '0', SESSION_COOKIE_SECURE: 'false' });
  const { startServer } = require('../server');
  const thumbs = require('../thumbs');
  const server = startServer();
  t.after(() => new Promise(resolve => server.close(resolve)));
  if (!server.listening) await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = (url, headers = {}) => fetch(base + url, { headers, redirect: 'manual' });
  const pub = '/s/' + good;
  const privateView = '/rendition/' + encodeURIComponent(relative);

  assert.equal((await get(privateView, { Accept: 'application/json' })).status, 401);
  const pending = await get(pub + '/rendition');
  assert.equal(pending.status, 202);
  assert.equal((await pending.json()).state, 'pending');
  const invalid = await get('/s/' + expired + '/rendition');
  assert.equal(invalid.status, 404);
  assert.match(invalid.headers.get('cache-control'), /no-store/);
  const auth = await get('/api/csrf');
  const token = (await auth.json()).csrfToken;
  const login = await fetch(base + '/login', { method: 'POST', headers: {
    Cookie: auth.headers.get('set-cookie').split(';')[0],
    'X-CSRF-Token': token, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ username: 'tester', password: 'fixture-password' }) });
  assert.equal(login.status, 200);
  const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] };

  const originals = fs.readdirSync(game).map(name => ({ path: 'Game/' + name, type: 'image', mtime: 0 }));
  await thumbs.pregenerate({ Game: originals }, root);

  const ready = await get(pub + '/rendition?path=Game%2Fdifferent.jxr');
  assert.equal(ready.status, 200);
  assert.match(ready.headers.get('cache-control'), /no-store/);
  assert.equal(ready.headers.get('content-type'), 'image/jpeg');
  const jpeg = Buffer.from(await ready.arrayBuffer());
  assert.deepEqual(Buffer.from(await (await get(privateView, headers)).arrayBuffer()), jpeg);
  assert.deepEqual(Buffer.from(await (await get('/s/' + legacy + '/rendition')).arrayBuffer()), jpeg);
  assert.deepEqual(Buffer.from(await (await get(pub + '/file')).arrayBuffer()), fs.readFileSync(JPEG_XR_HDR_TEST_IMAGE));
  assert.deepEqual(Buffer.from(await (await get('/files/' + encodeURIComponent(relative), headers)).arrayBuffer()),
    fs.readFileSync(JPEG_XR_HDR_TEST_IMAGE));
  assert.equal((await get('/s/' + bad + '/rendition')).status, 422);
  const rotatedView = thumbs.lookup(root, 'Game/rotated.jxr', 'rendition');
  assert.ok(rotatedView, 'the rotation must produce a rendition');
  try { assert.deepEqual(await thumbs.getImageMeta(rotatedView.path), { width: 360, height: 640 }); }
  finally { rotatedView.close(); }

  const thumb = thumbs.lookup(root, relative, 'thumbnail', { width: 640 });
  const thumb320 = thumbs.lookup(root, relative, 'thumbnail', { width: 320 });
  const rendition = thumbs.lookup(root, relative, 'rendition');
  try {
    assert.equal(thumb.ext, 'webp');
    assert.equal(thumb320.ext, 'webp');
    assert.deepEqual(await thumbs.getImageMeta(thumb.path), { width: 640, height: 360 });
    assert.deepEqual(await thumbs.getImageMeta(thumb320.path), { width: 320, height: 180 });
    assert.deepEqual(await thumbs.getImageMeta(rendition.path), { width: 640, height: 360 });
    const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', rendition.path, '-frames:v', '1',
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1048576 });
    for (const [i, expected] of [0, 118, 225, 240, 250, 254].entries()) {
      const x = 40 + 80 * i;
      const y = 180;
      const samples = rgb.subarray(3 * (640 * y + x), 3 * (640 * y + x) + 3);
      for (const actual of samples) assert.ok(Math.abs(actual - expected) <= 4, String(actual) + ' vs ' + expected);
    }
    const thumbRgb = execFileSync('ffmpeg', ['-v', 'error', '-i', thumb.path, '-frames:v', '1',
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1048576 });
    for (const [i, expected] of [0, 118, 225, 240, 250, 254].entries()) {
      const x = 40 + 80 * i;
      const y = 180;
      const samples = thumbRgb.subarray(3 * (640 * y + x), 3 * (640 * y + x) + 3);
      for (const actual of samples) assert.ok(Math.abs(actual - expected) <= 8, 'WebP SDR tone map: ' + actual + ' vs ' + expected);
    }
  } finally {
    thumb?.close();
    thumb320?.close();
    rendition?.close();
  }

  // Outage and in-root symlink substitution must not serve another capture.
  fs.renameSync(original, original + '.away');
  assert.equal((await get(pub + '/rendition')).status, 404);
  fs.symlinkSync(sibling, original);
  assert.equal((await get(pub + '/rendition')).status, 404);
  assert.equal((await get('/s/' + legacy + '/rendition')).status, 404);
  fs.unlinkSync(original);
  fs.renameSync(original + '.away', original);
  await thumbs.pregenerate({ Game: originals }, root);
  assert.equal((await get(pub + '/rendition')).status, 200);
});

test('decoder probes coalesce and malformed headers fail before launching a decoder', async t => {
  const { renderJpegXr, probeJpegXr } = require('../lib/jpeg-xr');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-jxr-probe-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'not-an-image.jxr');
  fs.writeFileSync(input, 'a broken capture');
  await assert.rejects(renderJpegXr(input, path.join(dir, 'output.jpg'), 'rendition', dir, {
    encode: () => assert.fail('unqualified input'),
    decode: () => assert.fail('unqualified input'),
  }), /Invalid JPEG XR header/);
  const first = probeJpegXr();
  assert.equal(probeJpegXr(), first);
  assert.match(await first, /JxrDecApp|FFmpeg/);
});
