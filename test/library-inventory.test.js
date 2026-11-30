const assert = require('node:assert/strict');
const { fork, execFileSync } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const bcrypt = require('bcryptjs');
const { LibraryInventory } = require('../lib/library-inventory');

async function eventually(check, label, timeout = 12000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  assert.fail(label);
}

test('watch signals coalesce, a failed watch restarts, and polling covers missed signals and unsupported watches', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-watch-'));
  fs.mkdirSync(path.join(root, 'Game'));
  const watched = new Map();
  let disabled = false;
  const watch = (dir, options, hint) => {
    if (disabled) throw new Error('watch unsupported');
    const watcher = new EventEmitter();
    watcher.hint = hint;
    watcher.close = () => { watched.delete(dir); watcher.emit('close'); };
    watched.set(dir, watcher);
    return watcher;
  };
  const service = new LibraryInventory({ watch, interval: 1000, debounce: 50, quiet: 80 });
  t.after(() => { service.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const state = await service.read(root);
  assert.equal(state.status, 'healthy');
  assert.deepEqual(Object.keys(state.games), []);
  assert.equal(watched.size, 2);

  const inspect = service.inspect;
  let scans = 0;
  service.inspect = async dir => { scans++; return inspect(dir); };
  const game = path.join(root, 'Game');
  const watchedGame = watched.get(game);
  for (let i = 0; i < 60; i++) watchedGame.hint();
  await eventually(() => scans > 0 && !state.flight, 'watch burst should reconcile');
  assert.equal(scans, 1);
  watchedGame.emit('error', new Error('watch queue failed'));
  await eventually(() => watched.get(game) && watched.get(game) !== watchedGame, 'game watcher should restart');

  const captured = Promise.withResolvers();
  const release = Promise.withResolvers();
  service.inspect = async dir => {
    const result = await inspect(dir);
    captured.resolve();
    await release.promise;
    return result;
  };
  const inFlight = service.read(root, true);
  await captured.promise;
  fs.writeFileSync(path.join(game, 'during-scan.jpg'), 'fixture');
  watched.get(game).hint();
  await delay(80);
  service.inspect = inspect;
  release.resolve();
  await inFlight;
  await eventually(() => state.games.Game?.some(item => item.name === 'during-scan.jpg'), 'event during scan should trigger another scan');

  disabled = true;
  watched.get(game).emit('error', new Error('watch unavailable'));
  fs.writeFileSync(path.join(game, 'discovered.jpg'), 'fixture');
  await eventually(() => state.games.Game?.some(item => item.name === 'discovered.jpg'), 'periodic scan discovers a missed event');
  await eventually(() => state.stable.Game?.some(item => item.name === 'discovered.jpg'), 'unchanged file becomes renderable');
  assert.equal(watched.has(game), false);
});

test('settling fences a changing file and an in-flight scan cannot publish a previous root', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-settle-'));
  const first = path.join(parent, 'first');
  const second = path.join(parent, 'second');
  const game = path.join(first, 'Game');
  fs.mkdirSync(game, { recursive: true });
  fs.mkdirSync(second);
  const file = path.join(game, 'clip.mp4');
  fs.writeFileSync(file, '');
  const service = new LibraryInventory({ watch: () => { throw new Error('unavailable'); }, interval: 20000, quiet: 100 });
  t.after(() => { service.close(); fs.rmSync(parent, { recursive: true, force: true }); });
  const state = await service.read(first);
  assert.equal(state.stable.Game, undefined);
  fs.writeFileSync(file, 'part one');
  await service.read(first, true);
  assert.equal(state.stable.Game, undefined);
  const firstRevision = state.revision;
  fs.appendFileSync(file, ' part two');
  await service.read(first, true);
  assert.equal(state.stable.Game, undefined);
  assert.notEqual(state.revision, firstRevision);
  await eventually(() => state.stable.Game?.[0], 'renderable only after stable observation');
  const inspect = service.inspect;
  const interrupted = Promise.withResolvers();
  const resume = Promise.withResolvers();
  service.inspect = async root => {
    const result = await inspect(root);
    if (root === first) { interrupted.resolve(); await resume.promise; }
    return result;
  };
  const running = service.read(first, true);
  await interrupted.promise;
  fs.writeFileSync(path.join(game, 'old-work.jpg'), 'obsolete');
  const changed = await service.read(second);
  resume.resolve();
  await running;
  assert.equal(service.active, changed);
  assert.deepEqual(Object.keys(changed.games), []);
});

test('a partial scan or bare mount retains the last safe view until recovery', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-mount-'));
  const original = path.join(root, 'Game');
  fs.mkdirSync(original);
  fs.writeFileSync(path.join(original, 'capture.jpg'), 'fixture');
  const service = new LibraryInventory();
  t.after(() => { service.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const state = await service.read(root);
  const revision = state.revision;
  const scan = service.inspect;
  service.inspect = async dir => {
    const reading = await scan(dir);
    reading.directories.set('Game', null);
    return reading;
  };
  await service.read(root, true);
  assert.equal(state.status, 'partial');
  assert.equal(state.stale, true);
  assert.equal(state.revision, revision);
  assert.equal(state.stable.Game, undefined);

  const save = path.join(root, 'Game', 'capture.jpg');
  fs.unlinkSync(save);
  service.inspect = async dir => ({ ...await scan(dir), mount: 'a different mount identity' });
  await service.read(root, true);
  assert.equal(state.status, 'unavailable');
  assert.equal(state.games.Game[0].name, 'capture.jpg');
  service.inspect = scan;
  await service.read(root, true);
  assert.equal(state.status, 'healthy');
  assert.equal(state.stale, false);
  assert.deepEqual(Object.keys(state.games), []);
  assert.notEqual(state.revision, revision);
});

test('refresh API detects same-mtime changes, renders discovered files beyond a cap, and safely recovers storage', { timeout: 60000 }, async t => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-refresh-api-'));
  const root = path.join(fixture, 'captures');
  const game = path.join(root, 'Game');
  const state = path.join(fixture, 'state');
  fs.mkdirSync(game, { recursive: true });
  fs.mkdirSync(state);
  const config = { username: 'tester', passwordHash: bcrypt.hashSync('fixture-password', 4), capturesPath: root };
  const token = 'a'.repeat(64);
  const recent = 'Game/recent.jpg';
  const older = 'Game/older.jpg';
  const oldTime = new Date('2025-01-01T00:00:00Z');
  const recentTime = new Date('2025-02-01T00:00:00Z');
  const makeImage = (relative, color, stamp) => {
    const file = path.join(root, relative);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':size=48x32', '-frames:v', '1', file]);
    fs.utimesSync(file, stamp, stamp);
  };
  makeImage(recent, 'red', recentTime);
  makeImage(older, 'blue', oldTime);
  const preserved = fs.readFileSync(path.join(root, recent));
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(state, 'favorites.json'), JSON.stringify([recent]));
  fs.writeFileSync(path.join(state, 'shares.json'), JSON.stringify({
    [token]: { file_path: recent, created_at: Date.now(), expires_at: Date.now() + 3600000 },
  }));
  const child = fork('-e', [
    "const server = require('./server').startServer(); server.once('listening', () => process.send(server.address().port));",
  ], { cwd: path.join(__dirname, '..'), execArgv: [], env: {
    ...process.env, STASH_DATA_DIR: state, PORT: '0', PREGENERATE_THUMBS: 'true', SESSION_COOKIE_SECURE: 'false',
    PREGENERATE_THUMBS_LIMIT: '1', PREGENERATE_CONCURRENCY: '1', CAPTURE_CACHE_TTL: '30000',
  } });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  const [port] = await Promise.race([once(child, 'message'),
    once(child, 'exit').then(([code]) => { throw new Error('Fixture server exited ' + code); })]);
  const base = 'http://127.0.0.1:' + port;
  const guest = await fetch(base + '/api/csrf');
  const login = await fetch(base + '/login', { method: 'POST', headers: {
    Cookie: guest.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': (await guest.json()).csrfToken,
    'Content-Type': 'application/json',
  }, body: JSON.stringify({ username: 'tester', password: 'fixture-password' }) });
  assert.equal(login.status, 200);
  const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const get = url => fetch(base + url, { headers });
  const version = async (force = false) => (await (await get('/api/captures/version?view=gallery' + (force ? '&refresh=1' : ''))).json());
  const rows = async () => (await (await get('/api/captures?view=gallery')).json()).Game;
  const thumb = relative => '/thumb/' + encodeURIComponent(relative);
  const original = relative => '/files/' + encodeURIComponent(relative);
  const before = await version();
  const initialRows = await rows();
  assert.equal(before.library.status, 'healthy');
  assert.equal(before.total, 2);
  const waitThumb = async name => eventually(async () => {
    const response = await get(thumb(name));
    const body = await response.arrayBuffer();
    return response.ok && body.byteLength;
  }, 'missing rendered thumbnail for ' + name);
  await waitThumb(recent);
  await waitThumb(older);

  makeImage('Game/staged.jpg', 'green', oldTime);
  fs.renameSync(path.join(root, 'Game/staged.jpg'), path.join(root, older));
  const after = await eventually(async () => {
    const result = await version();
    return result.revision !== before.revision && result;
  }, 'watch must detect old replacement with same path, mtime and count');
  assert.equal(after.maxMtime, before.maxMtime);
  assert.equal(after.total, before.total);
  assert.notEqual((await rows()).find(item => item.path === older).sourceRevision, initialRows.find(item => item.path === older).sourceRevision);
  assert.equal((await get('/api/captures/recent?view=gallery&offset=1&revision=' + before.revision)).status, 409);

  const renamed = 'Game/renamed.jpg';
  fs.renameSync(path.join(root, older), path.join(root, renamed));
  await eventually(async () => (await rows()).some(item => item.path === renamed), 'watch must detect rename');
  assert.equal((await version()).total, 2);
  assert.equal((await get(original(older))).status, 404);
  await waitThumb(renamed);

  const moved = root + '-away';
  fs.renameSync(root, moved);
  let unavailable = await version(true);
  assert.deepEqual(unavailable.library, { status: 'unavailable', stale: true });
  assert.equal(unavailable.total, 2);
  assert.equal((await get(original(recent))).status, 404);
  assert.equal((await get(thumb(recent))).status, 404);
  assert.equal((await get('/s/' + token + '/file')).status, 404);
  assert.deepEqual(await (await get('/api/favorites')).json(), [recent]);

  fs.mkdirSync(root);
  unavailable = await version(true);
  assert.deepEqual(unavailable.library, { status: 'unavailable', stale: true });
  assert.equal(unavailable.total, 2);
  fs.rmdirSync(root);
  fs.renameSync(moved, root);
  const restored = await version(true);
  assert.deepEqual(restored.library, { status: 'healthy', stale: false });
  assert.deepEqual(Buffer.from(await (await get('/s/' + token + '/file')).arrayBuffer()), preserved);
  assert.deepEqual(Buffer.from(await (await get(original(recent))).arrayBuffer()), preserved);
  await waitThumb(recent);
  fs.unlinkSync(path.join(root, recent));
  fs.unlinkSync(path.join(root, renamed));
  const emptied = await version(true);
  assert.deepEqual(emptied.library, { status: 'healthy', stale: false });
  assert.equal(emptied.total, 0);
});
