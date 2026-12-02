const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, fork } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const bcrypt = require('bcryptjs');

test('a restart rebuilds missing media and keeps the signed-in session, task limit and share', { timeout: 60000 }, async t => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-restart-'));
  const state = path.join(fixture, 'state');
  const captures = path.join(fixture, 'captures');
  const relative = 'Game/20250102030405_1.jpg';
  const file = path.join(captures, relative);
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => {
    await stop();
    fs.rmSync(fixture, { recursive: true, force: true });
  });

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(state);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x48',
    '-frames:v', '1', '-threads', '1', file], { timeout: 10000 });
  const original = fs.readFileSync(file);
  const configPath = path.join(state, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ username: 'owner', passwordHash: bcrypt.hashSync('fixture-password', 4),
    sessionSecret: 'fixture-restart-key', capturesPath: captures, captureTimezone: 'UTC', renderMode: 'software' }));
  fs.writeFileSync(path.join(state, 'favorites.json'), JSON.stringify([relative]));

  async function start(pregenerate) {
    child = fork('-e', [
      "const server = require('./server').startServer(); server.once('listening', () => process.send(server.address().port));",
    ], { cwd: path.join(__dirname, '..'), execArgv: [], env: { ...process.env, STASH_DATA_DIR: state,
      PREGENERATE_THUMBS: String(pregenerate), PORT: '0', SESSION_COOKIE_SECURE: 'false' } });
    const [port] = await Promise.race([once(child, 'message'),
      once(child, 'exit').then(([code]) => { throw new Error('Fixture server exited ' + code); })]);
    return 'http://127.0.0.1:' + port;
  }

  let base = await start(false);
  const get = (url, headers) => fetch(base + url, { headers, signal: AbortSignal.timeout(5000) });
  const post = (url, body, headers) => fetch(base + url, { method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const csrf = await get('/api/csrf');
  const login = await post('/login', { username: 'owner', password: 'fixture-password' }, {
    Cookie: csrf.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': (await csrf.json()).csrfToken,
  });
  assert.equal(login.status, 200);
  const session = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const auth = { ...session, 'X-CSRF-Token': (await (await get('/api/csrf', session)).json()).csrfToken };
  const share = await post('/api/share', { filePath: relative }, auth);
  assert.equal(share.status, 200);
  const { url: shareUrl, expiresAt } = await share.json();
  const thumbUrl = '/thumb/' + encodeURIComponent(relative);
  assert.equal((await get(thumbUrl, session)).status, 404);
  assert.equal((await post('/api/tasks/concurrency', { workers: 2 }, auth)).status, 200);
  assert.equal((await post('/api/tasks/pause', {}, auth)).status, 200);
  const rebuild = await post('/api/cache/thumbnail/rebuild', { confirm: true }, auth);
  assert.equal(rebuild.status, 200);
  assert.equal((await rebuild.json()).scheduled, true);
  let before;
  for (let attempt = 0; attempt < 200; attempt++) {
    before = (await (await get('/api/cache', session)).json()).tasks.mediaWorkers;
    if (before.pending === 2) break;
    await delay(25);
  }
  assert.equal(before.pending, 2);
  assert.equal(before.active, 0);
  assert.equal(before.paused, true);
  assert.equal((await get(thumbUrl, session)).status, 404);

  await stop();
  base = await start(true);
  assert.deepEqual(await (await get('/api/favorites', session)).json(), [relative]);
  const meta = await get(shareUrl + '/meta');
  assert.equal(meta.status, 200);
  assert.equal((await meta.json()).expiresAt, expiresAt);
  const originalShare = await get(shareUrl + '/file');
  assert.deepEqual(Buffer.from(await originalShare.arrayBuffer()), original);
  const after = (await (await get('/api/cache', session)).json()).tasks.mediaWorkers;
  assert.equal(after.workerLimit, 2);
  assert.equal(after.paused, false);
  let thumbnail;
  for (let attempt = 0; attempt < 150; attempt++) {
    const response = await get(thumbUrl, session);
    const body = Buffer.from(await response.arrayBuffer());
    if (response.status === 200) { thumbnail = body; break; }
    assert.equal(response.status, 404);
    await delay(50);
  }
  assert.ok(thumbnail?.length > 0);
  assert.deepEqual(fs.readFileSync(file), original);

  for (let attempt = 0; attempt < 120; attempt++) {
    const retry = await post('/api/tasks/retry', {}, auth);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { scheduled: 0 });
  }
  const throttled = await post('/api/cache/thumbnail/rebuild', { confirm: true }, auth);
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) > 0);
  assert.deepEqual(Buffer.from(await (await get(thumbUrl, session)).arrayBuffer()), thumbnail);
});
