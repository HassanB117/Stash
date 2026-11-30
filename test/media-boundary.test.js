const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const test = require('node:test');
const bcrypt = require('bcryptjs');

test('original response pins a validated file and public tokens retain their scope and cache policy', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-media-boundary-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state');
  const captures = path.join(root, 'captures');
  const relative = 'Game/A #1.mp4';
  const original = path.join(captures, relative);
  const sibling = path.join(captures, 'Game', 'Sibling.mp4');
  const outside = path.join(root, 'outside.mp4');
  const denied = 'Game/Outside.mp4';
  const contents = 'fixture original bytes';
  fs.mkdirSync(state);
  fs.mkdirSync(path.dirname(original), { recursive: true });
  fs.writeFileSync(original, contents);
  fs.writeFileSync(sibling, 'fixture sibling bytes');
  fs.writeFileSync(outside, 'fixture outside bytes');
  fs.symlinkSync(outside, path.join(captures, denied));
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({
    username: 'tester', passwordHash: bcrypt.hashSync('fixture-password', 4), capturesPath: captures,
  }));
  const shares = path.join(state, 'shares.json');
  const expired = 'a'.repeat(64);
  fs.writeFileSync(shares, JSON.stringify({ [expired]: { file_path: relative, expires_at: Date.now() - 1000 } }));
  Object.assign(process.env, { STASH_DATA_DIR: state, SESSION_COOKIE_SECURE: 'false', PREGENERATE_THUMBS: 'false' });
  const diagnostics = t.mock.method(require('../term'), 'logError', () => {});
  const { app } = require('../server');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = (endpoint, headers) => fetch(base + endpoint, { headers, redirect: 'manual' });
  const send = (endpoint, data, headers) => fetch(base + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data),
  });
  const signedOut = await get('/files/' + encodeURIComponent(relative), { Accept: 'application/json' });
  assert.equal(signedOut.status, 401);
  const guest = await get('/api/csrf');
  const login = await send('/login', { username: 'tester', password: 'fixture-password' }, {
    Cookie: guest.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': (await guest.json()).csrfToken,
  });
  assert.equal(login.status, 200);
  const cookie = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const csrf = await get('/api/csrf', cookie);
  const auth = { ...cookie, 'X-CSRF-Token': (await csrf.json()).csrfToken };
  const privateFile = '/files/' + encodeURIComponent(relative);
  const range = await get(privateFile, { ...cookie, Range: 'bytes=0-6' });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 0-6/' + contents.length);
  assert.equal(range.headers.get('content-type'), 'video/mp4');
  assert.equal(await range.text(), 'fixture');
  const head = await fetch(base + privateFile, { method: 'HEAD', headers: cookie });
  assert.equal(head.headers.get('content-length'), String(contents.length));
  assert.equal((await get('/files/' + encodeURIComponent(denied), cookie)).status, 404);
  assert.equal((await send('/api/share', { filePath: relative }, cookie)).status, 403);

  const { url } = await (await send('/api/share', { filePath: relative }, auth)).json();
  const download = await get(url + '/file');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('cache-control'), 'private, no-store');
  assert.equal(await download.text(), contents);
  const invalidRange = await get(url + '/file', { Range: 'bytes=1000-' });
  assert.equal(invalidRange.status, 416);
  assert.equal(invalidRange.headers.get('content-range'), 'bytes */' + contents.length);
  assert.equal(invalidRange.headers.get('cache-control'), 'no-store');
  assert.deepEqual(diagnostics.mock.calls.at(-1).arguments, ['http', 'GET /s/:token/file: HTTP 416']);
  // A persisted token follows its exact original name. A link to another
  // capture no longer qualifies for an absolute share row.
  fs.renameSync(original, original + '.saved');
  fs.symlinkSync(sibling, original);
  assert.equal((await get(url + '/file')).status, 404);
  for (const route of ['', '/file', '/meta', '/rendition']) {
    const response = await get('/s/' + expired + route);
    assert.equal(response.status, 404);
    assert.match(response.headers.get('cache-control'), /no-store/);
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await send('/login', { username: 'tester', password: 'incorrect' }, auth);
    assert.equal(response.status, attempt === 4 ? 429 : 401);
  }
});
