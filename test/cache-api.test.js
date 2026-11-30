const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const bcrypt = require('bcryptjs');

test('private media and confirmed category controls follow the current source and preserve originals', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-cache-api-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const state = path.join(tmp, 'state');
  const captures = path.join(tmp, 'library');
  const other = path.join(tmp, 'another-library');
  const game = 'Game 100%';
  const relative = game + '/clip %23.mp4';
  for (const dir of [state, path.join(captures, game), path.join(other, game)]) fs.mkdirSync(dir, { recursive: true });
  const original = path.join(captures, relative);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x24:rate=12',
    '-t', '0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', original]);
  const originalBytes = fs.readFileSync(original);
  fs.copyFileSync(original, path.join(other, relative));
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({
    username: 'tester', passwordHash: bcrypt.hashSync('fixture-password', 4), capturesPath: captures, renderMode: 'software',
  }));
  Object.assign(process.env, { STASH_DATA_DIR: state, PREGENERATE_THUMBS: 'false', PREGENERATE_CONCURRENCY: '1',
    PORT: '0', SESSION_COOKIE_SECURE: 'false' });
  const legacyDir = path.join(state, 'thumbs', game);
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'clip %23.jpg'), 'damaged legacy thumbnail');
  const { migration } = require('../thumbs');
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const decide = migration.decide.bind(migration);
  t.mock.method(migration, 'decide', async request => {
    started.resolve();
    await gate.promise;
    return decide(request);
  });
  const server = require('../server').startServer();
  t.after(() => new Promise(resolve => server.close(resolve)));
  if (!server.listening) await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const csrf = async headers => {
    const result = await fetch(base + '/api/csrf', { headers });
    return { token: (await result.json()).csrfToken, cookie: result.headers.get('set-cookie')?.split(';')[0] };
  };
  const guest = await csrf({});
  const post = (url, data, headers) => fetch(base + url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data) });
  assert.equal((await fetch(base + '/api/cache')).status, 401);
  assert.equal((await post('/api/tasks/pause', {}, {})).status, 401);
  assert.equal((await post('/api/cache/thumbnail/clear', { confirm: true }, {})).status, 401);
  const login = await post('/login', { username: 'tester', password: 'fixture-password' },
    { Cookie: guest.cookie, 'X-CSRF-Token': guest.token });
  assert.equal(login.status, 200);
  const session = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const auth = { ...session, 'X-CSRF-Token': (await csrf(session)).token };
  const action = (category, command) => post('/api/cache/' + category + '/' + command, { confirm: true }, auth);
  const share = await (await post('/api/share', { filePath: relative }, auth)).json();
  const publicMetadata = await fetch(base + share.url + '/meta');
  assert.equal(publicMetadata.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await publicMetadata.json(), { name: 'clip %23.mp4', type: 'video', expiresAt: share.expiresAt });
  assert.equal((await post('/api/cache/thumbnail/clear', { confirm: true }, session)).status, 403);
  assert.equal((await post('/api/tasks/pause', {}, session)).status, 403);
  assert.equal((await post('/api/cache/thumbnail/clear', {}, auth)).status, 400);
  assert.equal((await action('unknown', 'clear')).status, 400);
  const thumb = '/thumb/' + encodeURIComponent(relative) + '?v=2';
  const preview = '/preview/' + encodeURIComponent(relative) + '?v=2';
  const get = (url, extra = {}) => fetch(base + url, { headers: { ...session, ...extra } });
  assert.equal((await get(thumb)).status, 404);
  assert.equal((await get(preview)).status, 404);
  await started.promise;
  const taskResponse = await get('/api/cache');
  assert.match(taskResponse.headers.get('cache-control'), /private, no-store/);
  const liveStats = await taskResponse.json();
  assert.equal(liveStats.migration.stage, 'checking');
  assert.equal(liveStats.tasks.scan.status, 'healthy');
  assert.ok(liveStats.tasks.scan.lastSuccessfulAt > 0);
  assert.equal(liveStats.tasks.mediaWorkers.active, 0);
  assert.equal(liveStats.tasks.mediaWorkers.workerLimit, 1);
  assert.equal((await post('/api/tasks/concurrency', { workers: 0 }, auth)).status, 400);
  assert.equal((await post('/api/tasks/concurrency', { workers: '2' }, auth)).status, 400);
  assert.deepEqual(await (await post('/api/tasks/concurrency', { workers: 2 }, auth)).json(), { workerLimit: 2 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'config.json'))).renderConcurrency, 2);
  assert.equal((await (await get('/api/cache')).json()).tasks.mediaWorkers.workerLimit, 2);
  assert.deepEqual(await (await post('/api/tasks/retry', {}, auth)).json(), { scheduled: 0 });
  const gallery = await (await get('/api/captures')).json();
  assert.equal(gallery[game][0].path, relative);
  gate.resolve();
  await migration.pending;
  // Startup publishes the cache survey asynchronously after the migration.
  let stats;
  for (let i = 0; i < 100; i++) {
    stats = await (await get('/api/cache')).json();
    if (!stats.pending) break;
    await delay(25);
  }
  assert.equal(stats.migration.invalid, 1);
  assert.equal(stats.migration.processed, stats.migration.total);
  assert.equal(stats.categories.thumbnail.count, 0);
  assert.equal(stats.orphanCount, null);
  assert.deepEqual(await (await post('/api/tasks/pause', {}, auth)).json(), { paused: true });
  assert.equal((await action('thumbnail', 'rebuild')).status, 200);
  assert.equal((await action('preview', 'rebuild')).status, 200);
  assert.deepEqual(await (await post('/api/tasks/rescan', {}, auth)).json(), { status: 'healthy' });
  assert.equal((await get(thumb)).status, 404);
  assert.deepEqual(await (await post('/api/tasks/resume', {}, auth)).json(), { paused: false });
  async function ready(url) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const result = await get(url);
      if (result.ok) return result;
      assert.equal(result.status, 404);
      await delay(50);
    }
    assert.fail('Timed out waiting for ' + url);
  }
  const rendered = await ready(thumb);
  assert.match(rendered.headers.get('cache-control'), /private, no-cache/);
  assert.equal(rendered.headers.get('content-type'), 'image/jpeg');
  assert.ok((await rendered.arrayBuffer()).byteLength > 0);
  const previewResponse = await ready(preview);
  const renderTasks = (await (await get('/api/cache')).json()).tasks;
  assert.doesNotMatch(JSON.stringify(renderTasks), new RegExp(share.token));
  assert.ok(!JSON.stringify(renderTasks).includes(captures));
  assert.equal(renderTasks.diagnostics.engines.actual.preview.engine, 'libx264');
  assert.ok(renderTasks.mediaWorkers.kinds.thumbnail.completed >= 1);
  assert.ok(renderTasks.mediaWorkers.kinds.preview.completed >= 1);
  assert.equal(renderTasks.mediaWorkers.batch.remaining, 0);
  const tag = previewResponse.headers.get('etag');
  await previewResponse.arrayBuffer();
  assert.ok(tag);
  assert.equal((await get(preview, { 'If-None-Match': tag, 'Cache-Control': 'max-age=0' })).status, 304);
  const range = await get(preview, { Range: 'bytes=0-7' });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 8);
  assert.equal((await (await action('thumbnail', 'clear')).json()).removed, 1);
  assert.equal((await get(thumb)).status, 404);
  assert.equal((await get(preview)).status, 200);
  assert.equal((await (await get('/api/cache')).json()).categories.preview.count, 1);
  assert.deepEqual(fs.readFileSync(original), originalBytes);
  assert.equal((await post('/api/config/path', { capturesPath: other }, auth)).status, 200);
  assert.equal((await get(preview)).status, 404);
  assert.equal((await post('/api/config/path', { capturesPath: captures }, auth)).status, 200);
  assert.equal((await get(preview)).status, 200);
  fs.renameSync(original, original + '.old');
  fs.writeFileSync(original, originalBytes);
  assert.equal((await get(preview)).status, 404);
  assert.equal((await get(preview, { 'If-None-Match': tag })).status, 404);
  fs.unlinkSync(original);
  assert.equal((await get(preview)).status, 404);
});
