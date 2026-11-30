const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const bcrypt = require('bcryptjs');
const { normalizeZone, parseTimestamp, filenameDate, embeddedDate, captureDate, compareCaptures } = require('../lib/capture-dates');
const { CaptureDateState } = require('../lib/capture-date-state');
const { readCaptureTags } = require('../lib/media-probe');

const now = Date.parse('2026-11-30T00:00:00Z');

test('recognized exporters preserve their evidence and distinguish UTC from wall clocks', () => {
  const zone = 'Asia/Riyadh';
  for (const [filename, expected, platform] of [
    ['Elden Ring/clip_250320_20261127_121848.mp4', '2026-11-27T09:18:48Z', 'Steam'],
    ['Elden Ring/20261127121848_1.jpg', '2026-11-27T09:18:48Z', 'Steam'],
    ['Game - XBOX Series X/Game-2024_03_01-11_17_36.png', '2024-03-01T11:17:36Z', 'Xbox'],
    ['Game - XBOX Series X/Game-2024_03_01-11_17_36.JXR', '2024-03-01T11:17:36Z', 'Xbox'],
    ['Game/Game-2024_03_01-11_17_36.mp4', '2024-03-01T08:17:36Z', 'Xbox'],
    ['Game/2024070316134900_c.jpg', '2024-07-03T13:13:49Z', 'Nintendo Switch'],
    ['Game/2024070316134900-0123456789abcdef0123456789abcdef.MP4', '2024-07-03T13:13:49Z', 'Nintendo Switch'],
    ['Game - PC/Game 1_4_2025 12_01_00 AM.png', '2025-01-03T21:01:00Z', 'PC'],
    ['Game - PC/Game 3_15_2025 12_01_00 PM.jxr', '2025-03-15T09:01:00Z', 'PC'],
    ['Game - PC/Game 2025_10_31-14_29_58.png', '2025-10-31T11:29:58Z', 'PC'],
    ['Game - PC/Game-2025_10_31-14_29_58.png', '2025-10-31T11:29:58Z', 'PC'],
    ['Game - PC/Game 2025_10_31 14_29_58.png', '2025-10-31T11:29:58Z', 'PC'],
    ['Game/Game 2025-10-31 14-29-58+05:30.mp4', '2025-10-31T08:59:58Z', 'PC'],
    ['Game/Game 2025-10-31 14-29-58Z.mp4', '2025-10-31T14:29:58Z', 'PC'],
  ]) {
    const result = filenameDate(filename, zone, now);
    assert.equal(result?.instant, Date.parse(expected), filename);
    assert.equal(result.platform, platform, filename);
  }
  assert.equal(filenameDate('Game/20261127121848_1.jpg', '', now).status, 'timezone-required');
  assert.equal(filenameDate('Game/20261127121848.jpg', zone, now), null);
  assert.equal(filenameDate('Game/2024070316134900_archive.jpg', zone, now), null);
  assert.equal(filenameDate('Game/Game 1_4_2025 12_01_00 AM.png', zone, now).status, 'ambiguous-date-order');
  assert.equal(filenameDate('Game/2025_10_31 14_29_58.png', zone, now), null);
});

test('validates clocks, leap dates, offsets and DST without the server timezone', () => {
  assert.equal(normalizeZone('  Asia/Riyadh '), 'Asia/Riyadh');
  for (const invalid of ['Mars/Olympus', '+03:00', 'PST', 'local', true]) assert.equal(normalizeZone(invalid), undefined);
  assert.equal(normalizeZone(''), '');
  const zone = 'America/New_York';
  assert.equal(parseTimestamp('2024-11-03T01:30', zone, now).status, 'ambiguous');
  assert.equal(parseTimestamp('2024-03-10 02:30:00', zone, now).status, 'nonexistent');
  assert.equal(parseTimestamp('2024-11-03T01:30:00-04:00', zone, now).instant, Date.parse('2024-11-03T05:30:00Z'));
  assert.equal(parseTimestamp('2024-11-03T01:30:00-05:00', zone, now).instant, Date.parse('2024-11-03T06:30:00Z'));
  assert.equal(parseTimestamp('2024-02-29T10:30:00', 'Asia/Kathmandu', now).instant, Date.parse('2024-02-29T04:45:00Z'));
  for (const bad of ['2023-02-29T13:12', '2024-04-31T10:12', '2024-01-01T24:01', '2024-01-01T23:60', '1601-01-01T00:00Z',
    '2024-01-01T10:10-14:01', '2024-01-01T10:10+03:99']) assert.equal(parseTimestamp(bad, zone, now).status, 'invalid');
  assert.equal(parseTimestamp('2026-12-03T00:00Z', zone, now).status, 'future');
  for (const bad of ['Game/1601_01_01-00_00_00.jpg', 'Game/Minecraft for Windows-1601_01_01-00_00_00.png',
    'Game/Call of Duty Black Ops-2024_03_13-19_28_60.MP4', 'Game - PC/Game 1_24_2025 00_59_00 AM.png']) {
    assert.equal(captureDate({ path: bad, mtime: 1234 }, { zone, now }).capturedAt, 1234);
  }
});

test('filename, original capture metadata, override and mtime retain distinct provenance', () => {
  const tags = { original: [{ date: '2024:02:29 11:30:00', offset: '+03:00' }], creation_time: '2025-01-03T13:00:00Z' };
  const file = { path: 'Game/other.jpg', mtime: now - 1 };
  let result = captureDate(file, { tags, now });
  assert.equal(result.dateSource, 'embedded');
  assert.equal(result.capturedAt, Date.parse('2024-02-29T08:30:00Z'));
  assert.equal(result.mtime, file.mtime);
  const override = { instant: 1800000000000, zone: 'UTC' };
  result = captureDate(file, { tags, override, now });
  assert.equal(result.dateSource, 'manual');
  assert.equal(result.capturedAt, override.instant);
  assert.equal(result.detectedSource, 'embedded');
  assert.equal(captureDate({ ...file, path: 'Game/20250715161044_1.jpg' }, { tags, zone: 'Asia/Riyadh', now }).dateSource,
    'filename');
  assert.equal(captureDate(file, { tags: { creation_time: '2025-01-01T00:00:00Z' }, now }).dateSource, 'mtime');
  assert.equal(embeddedDate({ ...tags, quickTime: ['2024-02-29T11:30:00Z'] }, '', now), null);
  assert.equal(embeddedDate({ original: [{ date: '2024:11:03 01:30:00' }] }, 'America/New_York', now), null);
  assert.deepEqual([{ path: 'c', mtime: 100, capturedAt: 7 }, { path: 'b', mtime: 9, capturedAt: 8 },
    { path: 'a', mtime: 99, capturedAt: 8 }].sort(compareCaptures).map(item => item.path), ['a', 'b', 'c']);
});

test('a grouped capture uses stronger evidence and keeps each variant’s date on ungrouping', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-group-dates-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new CaptureDateState(directory);
  const png = { path: 'Game/a.png', mtime: 222, signature: ['primary'] };
  const jpegXr = { path: 'Game/a.jxr', mtime: 223, signature: ['companion'] };
  const item = { ...png, groupId: 'group', variants: { png, jpegXr } };
  store.update('library', jpegXr, { instant: 999, zone: 'UTC' });
  const projected = store.project({ Game: [item] }, 'library', 'UTC').Game[0];
  assert.equal(projected.capturedAt, 999);
  assert.equal(projected.dateVariant, jpegXr.path);
  assert.equal(projected.variants.png.capturedAt, 222);
  const restarted = new CaptureDateState(directory);
  assert.equal(restarted.project({ Game: [png, jpegXr] }, 'library', 'UTC').Game[0].path, jpegXr.path);
  assert.equal(restarted.describe('different-library', jpegXr, 'UTC').dateSource, 'mtime');
  assert.equal(restarted.describe('library', { ...jpegXr, signature: ['replacement'] }, 'UTC').dateSource, 'mtime');
  assert.equal(restarted.describe('library', { ...jpegXr, path: 'Game/renamed.jxr' }, 'UTC').dateSource, 'mtime');
});

function fixtureExif(jpg) {
  // Little-endian TIFF with IFD0 pointing to DateTimeOriginal and its offset.
  const tiff = Buffer.alloc(84);
  tiff.write('II');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x8769, 10);
  tiff.writeUInt16LE(4, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt32LE(26, 18);
  tiff.writeUInt16LE(2, 26);
  for (const [offset, tag, length, start] of [[28, 0x9003, 20, 56], [40, 0x9011, 7, 76]]) {
    tiff.writeUInt16LE(tag, offset);
    tiff.writeUInt16LE(2, offset + 2);
    tiff.writeUInt32LE(length, offset + 4);
    tiff.writeUInt32LE(start, offset + 8);
  }
  tiff.write('2024:06:01 11:12:13', 56);
  tiff.write('+03:00', 76);
  const payload = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  const marker = Buffer.from([0xff, 0xe1, 0, 0]);
  marker.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpg.subarray(0, 2), marker, payload, jpg.subarray(2)]);
}

test('real probe reads original EXIF and explicit QuickTime content dates while rejecting generic creation time', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-date-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const photo = path.join(dir, 'photo.jpg');
  const movie = path.join(dir, 'content.mov');
  const generic = path.join(dir, 'generic.mp4');
  const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=size=32x32:rate=8', ...args]);
  ff('-frames:v', '1', photo);
  fs.writeFileSync(photo, fixtureExif(fs.readFileSync(photo)));
  ff('-t', '0.25', '-c:v', 'libx264', '-metadata', 'com.apple.quicktime.creationdate=2024-03-01T11:30:00+03:00',
    '-metadata', 'creation_time=2026-01-01T00:00:00Z', '-movflags', 'use_metadata_tags', movie);
  ff('-t', '0.25', '-c:v', 'libx264', '-metadata', 'creation_time=2026-01-01T00:00:00Z', generic);
  assert.equal(embeddedDate(await readCaptureTags(photo, 'photo.jpg'), '', now).instant, Date.parse('2024-06-01T08:12:13Z'));
  assert.equal(embeddedDate(await readCaptureTags(movie, 'content.mov'), '', now).instant, Date.parse('2024-03-01T08:30:00Z'));
  assert.equal(await readCaptureTags(generic, 'generic.mp4'), null);
});

test('capture-date API persists corrections, keeps originals intact, and fences stale ordering', { timeout: 60000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-date-api-'));
  const state = path.join(temp, 'state');
  const root = path.join(temp, 'captures');
  fs.mkdirSync(state);
  for (const game of ['A', 'B']) fs.mkdirSync(path.join(root, game), { recursive: true });
  const stamp = new Date('2025-12-01T00:00:00Z');
  const first = 'A/20240505121212_1.jpg';
  const second = 'B/20240505121212_1.jpg';
  const third = 'A/unclassified.jxr';
  const sources = [first, second, third];
  for (const relative of sources) {
    fs.writeFileSync(path.join(root, relative), 'disposable capture bytes');
    fs.utimesSync(path.join(root, relative), stamp, stamp);
  }
  const photo = path.join(root, 'B', 'embedded.jpg');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32', '-frames:v', '1', photo]);
  fs.writeFileSync(photo, fixtureExif(fs.readFileSync(photo)));
  fs.utimesSync(photo, stamp, stamp);
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({
    username: 'tester', passwordHash: bcrypt.hashSync('fixture-password', 4), capturesPath: root,
  }));
  let child;
  let base;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
  t.after(async () => { await stop(); fs.rmSync(temp, { recursive: true, force: true }); });
  async function start() {
    child = fork('-e', [`
      const server = require('./server').startServer();
      server.once('listening', () => process.send(server.address().port));
    `], { cwd: path.join(__dirname, '..'), execArgv: [], env: {
      ...process.env, STASH_DATA_DIR: state, PORT: '0', PREGENERATE_THUMBS: 'false',
      SESSION_COOKIE_SECURE: 'false', TZ: 'Pacific/Honolulu',
    } });
    const [port] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code]) => { throw new Error('Fixture server exited ' + code); }),
    ]);
    base = 'http://127.0.0.1:' + port;
  }
  await start();
  const route = '/api/capture-date';
  const get = (url, headers) => fetch(base + url, { headers });
  assert.equal((await get(route + '?path=' + encodeURIComponent(first))).status, 401);
  const guest = await get('/api/csrf');
  const login = await fetch(base + '/login', { method: 'POST', headers: {
    Cookie: guest.headers.get('set-cookie').split(';')[0],
    'X-CSRF-Token': (await guest.json()).csrfToken, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ username: 'tester', password: 'fixture-password' }) });
  assert.equal(login.status, 200);
  const session = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const csrf = (await (await get('/api/csrf', session)).json()).csrfToken;
  const post = (url, body, auth = csrf) => fetch(base + url, { method: 'POST',
    headers: { ...session, 'X-CSRF-Token': auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const details = async relative => (await get(route + '?path=' + encodeURIComponent(relative), session)).json();
  const page = async (offset = 0, revision = '') => {
    const query = new URLSearchParams({ offset, limit: 1, revision, view: 'gallery' });
    return get('/api/captures/recent?' + query, session);
  };
  assert.equal((await details(first)).dateSource, 'mtime');
  assert.equal((await post('/api/config/capture-timezone', { zone: '+03:00' })).status, 400);
  assert.equal((await post('/api/config/capture-timezone', { zone: 'America/New_York' }, '')).status, 403);
  assert.equal((await post('/api/config/capture-timezone', { zone: 'America/New_York' })).status, 200);
  const dated = await details(first);
  assert.equal(dated.capturedAt, Date.parse('2024-05-05T16:12:12Z'));
  assert.equal(dated.mtime, stamp.getTime());
  assert.equal(dated.dateZone, 'America/New_York');

  for (let i = 0; i < 40 && (await details('B/embedded.jpg')).dateSource !== 'embedded'; i++) await delay(50);
  assert.equal((await details('B/embedded.jpg')).capturedAt, Date.parse('2024-06-01T08:12:13Z'));
  const before = await (await page()).json();
  assert.equal(before.items[0].path, third);
  assert.equal((await (await page(2, before.revision)).json()).items[0].path, first);
  assert.equal((await (await page(3, before.revision)).json()).items[0].path, second);
  const correction = value => post(route, { filePath: first, sourceId: dated.sourceId, value });
  assert.equal((await correction('2024-03-10 02:30:00')).status, 400);
  assert.equal((await correction('2024-11-03 01:30:00')).status, 400);
  assert.equal((await correction('2026-11-15T12:00:00Z')).status, 200);
  assert.equal((await page(1, before.revision)).status, 409);
  assert.equal((await (await page()).json()).items[0].path, first);
  const games = await (await get('/api/captures?view=gallery', session)).json();
  assert.equal(games.A[0].path, first);
  assert.equal(games.A[0].dateSource, 'manual');
  assert.equal(games.A[0].mtime, stamp.getTime());

  await stop();
  await start();
  assert.equal((await details(first)).capturedAt, Date.parse('2026-11-15T12:00:00Z'));
  assert.equal((await details(first)).dateSource, 'manual');
  assert.equal((await correction(null)).status, 200);
  assert.equal((await details(first)).dateSource, 'filename');
  assert.equal((await (await page()).json()).items[0].path, third);
  for (const relative of sources) {
    assert.equal(fs.readFileSync(path.join(root, relative), 'utf8'), 'disposable capture bytes');
    assert.equal(fs.statSync(path.join(root, relative)).mtimeMs, stamp.getTime());
  }
  fs.writeFileSync(path.join(root, first), 'replacement bytes');
  assert.equal((await correction('2024-02-01T10:00:00Z')).status, 409);
});
