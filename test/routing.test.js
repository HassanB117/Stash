const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const test = require('node:test');
const bcrypt = require('bcryptjs');

test('page routing enforces auth, safe next redirects, 404 statuses, and preserves public/API boundaries', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-routing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state');
  const captures = path.join(root, 'captures');
  fs.mkdirSync(state);
  fs.mkdirSync(path.join(captures, 'Halo Infinite - Xbox'), { recursive: true });
  fs.writeFileSync(path.join(captures, 'Halo Infinite - Xbox', 'shot.png'), 'fixture');
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({
    username: 'tester',
    passwordHash: bcrypt.hashSync('fixture-password', 4),
    capturesPath: captures,
  }));
  Object.assign(process.env, {
    STASH_DATA_DIR: state,
    SESSION_COOKIE_SECURE: 'false',
    PREGENERATE_THUMBS: 'false',
  });

  const { app } = require('../server');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  const get = (urlPath, headers = {}) =>
    fetch(base + urlPath, { headers: { Accept: 'text/html', ...headers }, redirect: 'manual' });
  const post = (urlPath, data, headers = {}) =>
    fetch(base + urlPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });

  // Unauthenticated root & protected routes redirect to /login with safe ?next=
  const anonRoot = await get('/');
  assert.equal(anonRoot.status, 302);
  assert.equal(anonRoot.headers.get('location'), '/login');

  const anonGame = await get('/games/Halo%20Infinite%20-%20Xbox');
  assert.equal(anonGame.status, 302);
  assert.equal(anonGame.headers.get('location'), '/login?next=%2Fgames%2FHalo%2520Infinite%2520-%2520Xbox');

  const anonSettings = await get('/settings');
  assert.equal(anonSettings.status, 302);
  assert.equal(anonSettings.headers.get('location'), '/login?next=%2Fsettings%2Fappearance');

  const anonStorage = await get('/settings/storage');
  assert.equal(anonStorage.status, 302);
  assert.equal(anonStorage.headers.get('location'), '/login?next=%2Fsettings%2Fstorage');

  // Unauthenticated unknown routes return 404 standalone page (no info leak)
  for (const unknown of ['/does-not-exist', '/settings/invalid-tab', '/index.html']) {
    const res = await get(unknown);
    assert.equal(res.status, 404, `expected 404 for unauthenticated ${unknown}`);
  }

  // Unknown API route returns JSON 404
  const unknownApi = await fetch(base + '/api/does-not-exist', { headers: { Accept: 'application/json' } });
  assert.equal(unknownApi.status, 404);
  assert.equal((await unknownApi.json()).error, 'not found');

  // Healthz stays public 200
  const health = await fetch(base + '/healthz');
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok');

  // Login with safe deep link returns redirectTo
  const csrfRes = await fetch(base + '/api/csrf');
  const guestCookie = csrfRes.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await csrfRes.json();

  const loginRes = await post('/login', {
    username: 'tester',
    password: 'fixture-password',
    next: '/games/Halo%20Infinite%20-%20Xbox',
  }, { Cookie: guestCookie, 'X-CSRF-Token': csrfToken });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  assert.equal(loginJson.ok, true);
  assert.equal(loginJson.redirectTo, '/games/Halo%20Infinite%20-%20Xbox');

  const authedCookie = { Cookie: loginRes.headers.get('set-cookie').split(';')[0] };

  // Open-redirect attempts on GET /login?next=... must safely fall back to /recent
  for (const evil of ['//evil.example', 'https://evil.example/p', '/\\evil.example', '/api/config', '/files/a.png', '/settings/bogus']) {
    const res = await get('/login?next=' + encodeURIComponent(evil), authedCookie);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/recent', `unsafe next ${evil} must redirect to /recent`);
  }

  // Authenticated GET / redirects to /recent, GET /settings redirects to /settings/appearance
  const authRoot = await get('/', authedCookie);
  assert.equal(authRoot.status, 302);
  assert.equal(authRoot.headers.get('location'), '/recent');

  const authSettingsRoot = await get('/settings', authedCookie);
  assert.equal(authSettingsRoot.status, 302);
  assert.equal(authSettingsRoot.headers.get('location'), '/settings/appearance');

  // All valid authenticated page routes return 200 no-store app shell
  const validRoutes = [
    '/recent',
    '/games',
    '/games/Halo%20Infinite%20-%20Xbox',
    '/starred',
    '/tasks',
    '/settings/appearance',
    '/settings/library',
    '/settings/rendering',
    '/settings/storage',
    '/settings/sharing',
    '/settings/security',
    '/settings/about',
  ];
  for (const route of validRoutes) {
    const res = await get(route, authedCookie);
    assert.equal(res.status, 200, `expected 200 for ${route}`);
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    const html = await res.text();
    assert.match(html, /id="panelNotFound"/);
  }

  // Authenticated unknown routes return HTTP 404 with the in-shell HTML for recovery
  for (const bad of ['/does-not-exist', '/settings/bogus-category']) {
    const res = await get(bad, authedCookie);
    assert.equal(res.status, 404, `expected 404 for authenticated ${bad}`);
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    const html = await res.text();
    assert.match(html, /id="panelNotFound"/);
  }
});
