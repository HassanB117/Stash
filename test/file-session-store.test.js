const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');
const { FileSessionStore } = require('../lib/file-session-store');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-session-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new FileSessionStore({ dir, ttlMs: 60000 });
  const sessionId = 'fixture-session';
  const record = store.sessionFile(sessionId);
  const initialExpiry = Date.now() + 60000;
  return {
    record,
    initialExpiry,
    get: () => promisify(store.get.bind(store))(sessionId),
    save: sess => promisify(store.set.bind(store))(sessionId, sess),
    renew: sess => promisify(store.touch.bind(store))(sessionId, sess),
    signOut: () => promisify(store.destroy.bind(store))(sessionId),
    load: data => store.createSession({ sessionID: sessionId }, data),
  };
}

test('session renewal keeps the saved payload and extends its expiry', async t => {
  const { record, initialExpiry, get, save, renew, load } = fixture(t);
  await save({ authed: true, cookie: { expires: new Date(initialExpiry), originalMaxAge: 60000 } });
  const earlier = load(await get());
  const current = load(await get());
  current.csrfToken = 'fixture-csrf';
  await save(current);

  const renewedExpiry = initialExpiry + 30000;
  earlier.cookie.expires = new Date(renewedExpiry);
  await renew(earlier);
  const row = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(row.expires, renewedExpiry);
  assert.equal(new Date(row.sess.cookie.expires).getTime(), renewedExpiry);
  assert.equal(row.sess.csrfToken, 'fixture-csrf');

  current.cookie.expires = new Date(initialExpiry);
  await renew(current);
  assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).expires, renewedExpiry);
});

test('sign-out leaves the session absent when outstanding work finishes', async t => {
  const { record, initialExpiry, get, save, renew, signOut, load } = fixture(t);
  const original = { authed: true, cookie: { expires: new Date(initialExpiry), originalMaxAge: 60000 } };
  await save(original);
  const outstanding = load(await get());
  await signOut();
  await renew(outstanding);
  await save(outstanding);
  await save(original);
  assert.equal(await get(), null);
  assert.equal(fs.existsSync(record), false);
});
