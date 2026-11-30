const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync, fork } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const { candidates, correlation } = require('../lib/capture-groups');
const { libraryIdentity, sourceSignature } = require('../lib/cache-identity');

test('only unique exact stems in the same folder are candidates', () => {
  const make = (name, mtime = 1000) => ({ path: name, mtime, signature: [name] });
  const png = make('Game/Pair.png');
  const jxr = make('Game/Pair.JXR', 1800);
  assert.equal(candidates([png, jxr], 'library').length, 1);
  for (const conflict of [
    [png, make('Game/pair.jxr')], [png, make('Other/Pair.jxr')],
    [png, make('Game/Pair.jxr', 9000)], [png, jxr, make('Game/Pair.PNG')], [jxr],
  ]) assert.equal(candidates(conflict, 'library').length, 0);
  const flat = Buffer.alloc(4096, 100);
  assert.equal(correlation(flat, flat), false);
  const texture = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 31 + (i >> 6) * 17) % 170));
  const bright = Buffer.from(texture.map(v => v + 40));
  assert.equal(correlation(texture, bright), true);
  assert.equal(correlation(texture, texture.map(v => 255 - v)), false);
});

test('verified gallery pairs preserve physical favorites, variant downloads and legacy shares', { timeout: 90000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-group-api-'));
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
  t.after(async () => {
    await stop();
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const state = path.join(temp, 'state');
  const root = path.join(temp, 'captures');
  const game = path.join(root, 'Game');
  fs.mkdirSync(state);
  fs.mkdirSync(game, { recursive: true });
  Object.assign(process.env, { STASH_DATA_DIR: state, PREGENERATE_THUMBS: 'true', PORT: '0', SESSION_COOKIE_SECURE: 'false' });
  const { renderJpegXr, JPEG_XR_HDR_TEST_IMAGE } = require('../lib/jpeg-xr');
  const jxr = 'Game/Good.jxr';
  const png = 'Game/Good.png';
  const source = path.join(root, jxr);
  const companion = path.join(root, png);
  fs.copyFileSync(JPEG_XR_HDR_TEST_IMAGE, source);
  const tempJpeg = path.join(state, 'reference.jpg');
  await renderJpegXr(source, tempJpeg, 'rendition', state);
  const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  ff('-i', tempJpeg, '-frames:v', '1', companion);
  fs.copyFileSync(source, path.join(game, 'False.jxr'));
  ff('-i', tempJpeg, '-vf', 'negate', '-frames:v', '1', path.join(game, 'False.png'));
  fs.copyFileSync(source, path.join(game, 'Size.jxr'));
  ff('-i', tempJpeg, '-vf', 'scale=320:180', '-frames:v', '1', path.join(game, 'Size.png'));
  fs.copyFileSync(source, path.join(game, 'Tagged.jxr'));
  ff('-i', tempJpeg, '-pix_fmt', 'rgb48be', '-frames:v', '1', path.join(game, 'Tagged.png'));
  fs.copyFileSync(source, path.join(game, 'Solo.jxr'));
  const timestamp = new Date(1700000000000);
  for (const name of fs.readdirSync(game)) fs.utimesSync(path.join(game, name), timestamp, timestamp);

  const pngBytes = fs.readFileSync(companion);
  const jxrBytes = fs.readFileSync(source);
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({
    username: 'tester', passwordHash: bcrypt.hashSync('fixture-password', 4), capturesPath: root, renderMode: 'software',
  }));
  fs.writeFileSync(path.join(state, 'favorites.json'), JSON.stringify([jxr]));
  const tokenPng = '1'.repeat(64), tokenJxr = '2'.repeat(64);
  const expires_at = Date.now() + 120000;
  fs.writeFileSync(path.join(state, 'shares.json'), JSON.stringify({
    [tokenPng]: { file_path: png, expires_at },
    [tokenJxr]: { file_path: jxr, expires_at },
  }));

  async function start(pregenerate) {
    child = fork('-e', [`
      const server = require('./server').startServer();
      server.once('listening', () => process.send(server.address().port));
    `], { cwd: path.join(__dirname, '..'), execArgv: [], env: {
      ...process.env, PREGENERATE_THUMBS: String(pregenerate), PATH: pregenerate ? process.env.PATH : '/usr/bin',
    } });
    const [port] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code]) => { throw new Error('Fixture server exited ' + code); }),
    ]);
    return 'http://127.0.0.1:' + port;
  }
  let base = await start(true);
  const get = (url, headers = {}) => fetch(base + url, { headers, redirect: 'manual' });
  const csrf = await get('/api/csrf');
  const login = await fetch(base + '/login', { method: 'POST', headers: {
    Cookie: csrf.headers.get('set-cookie').split(';')[0],
    'X-CSRF-Token': (await csrf.json()).csrfToken, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ username: 'tester', password: 'fixture-password' }) });
  assert.equal(login.status, 200);
  const session = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const token = (await (await get('/api/csrf', session)).json()).csrfToken;
  const post = (url, data, csrf = token) => fetch(base + url, { method: 'POST',
    headers: { ...session, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const gallery = async () => (await (await get('/api/captures?view=gallery', session)).json()).Game;
  let items;
  for (let attempt = 0; attempt < 400; attempt++) {
    items = await gallery();
    if (items?.some(item => item.groupId)) break;
    await delay(50);
  }
  const grouped = items.find(item => item.groupId);
  assert.ok(grouped, 'the correlated PNG and JPEG XR should group');
  assert.equal(items.length, 8);
  assert.equal(grouped.path, png);
  assert.equal(grouped.variants.jpegXr.path, jxr);
  assert.ok(!('signature' in grouped.variants.png));
  const recent = await (await get('/api/captures/recent?view=gallery&limit=500', session)).json();
  assert.equal(recent.total, 8);
  assert.equal(recent.physicalTotal, 9);
  assert.equal(recent.items.filter(item => item.groupId).length, 1);
  assert.equal((await (await get('/api/captures', session)).json()).Game.length, 9);

  // The authenticated viewer can use verified PNG pixels even without a
  // JPEG XR decoder. A public token receives a background JPEG derivative.
  const endpoint = '/rendition/' + encodeURIComponent(jxr);
  let shared;
  for (let attempt = 0; attempt < 250; attempt++) {
    shared = await get('/s/' + tokenJxr + '/rendition?variant=png');
    if (shared.status === 200) break;
    assert.equal(shared.status, 202);
    await shared.arrayBuffer();
    await delay(40);
  }
  assert.equal(shared.status, 200);
  assert.equal(shared.headers.get('content-type'), 'image/jpeg');
  assert.match(shared.headers.get('cache-control'), /no-store/);
  const shareJpeg = Buffer.from(await shared.arrayBuffer());
  assert.notDeepEqual(shareJpeg, pngBytes);
  assert.notDeepEqual(shareJpeg, jxrBytes);
  assert.equal((await get('/s/' + tokenPng + '/rendition')).status, 404);
  await stop();
  base = await start(false);
  assert.equal((await gallery()).length, 8);
  const fallback = await get(endpoint, session);
  assert.equal(fallback.status, 200);
  assert.equal(fallback.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await fallback.arrayBuffer()), pngBytes);
  const restoredShare = await get('/s/' + tokenJxr + '/rendition');
  assert.equal(restoredShare.status, 200);
  assert.deepEqual(Buffer.from(await restoredShare.arrayBuffer()), shareJpeg);

  const before = (await (await get('/api/favorites?view=gallery', session)).json());
  assert.deepEqual(before.files, [jxr]);
  assert.equal((await post('/api/config/grouping', { enabled: false }, '')).status, 403);
  const toggle = () => post('/api/favorites/toggle', { filePath: png, groupId: grouped.groupId });
  assert.equal((await (await toggle()).json()).starred, false);
  assert.equal((await (await get('/api/favorites?view=gallery', session)).json()).groups[grouped.groupId], false);
  assert.equal((await post('/api/config/grouping', { enabled: false })).status, 200);
  assert.equal((await gallery()).length, 9);
  assert.equal((await toggle()).status, 409);
  assert.deepEqual(await (await get('/api/favorites', session)).json(), [jxr]);
  assert.equal((await post('/api/config/grouping', { enabled: true })).status, 200);
  assert.equal((await (await toggle()).json()).starred, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, 'favorites.json'))), [jxr]);

  const checkBytes = async (route, bytes, headers) =>
    assert.deepEqual(Buffer.from(await (await get(route, headers)).arrayBuffer()), bytes);
  await checkBytes('/s/' + tokenPng + '/file', pngBytes);
  await checkBytes('/s/' + tokenJxr + '/file?variant=png', jxrBytes);
  await checkBytes('/files/' + encodeURIComponent(png), pngBytes, session);
  await checkBytes('/files/' + encodeURIComponent(jxr), jxrBytes, session);

  const groups = new (require('../lib/capture-groups').CaptureGroups)(state);
  const library = libraryIdentity(root);
  const records = [png, jxr].map(file => {
    const stat = fs.statSync(path.join(root, file), { bigint: true });
    return { path: file, mtime: Number(stat.mtimeNs) / 1e6, signature: sourceSignature(stat) };
  });
  assert.equal(groups.match({ Game: records }, library, jxr).png.path, png, 'saved proof survives restart');
  fs.utimesSync(source, new Date(), new Date());
  assert.equal(groups.match({ Game: records }, library, jxr), null, 'changed source invalidates saved proof');
  assert.deepEqual(fs.readFileSync(source), jxrBytes);
  assert.deepEqual(fs.readFileSync(companion), pngBytes);
});
