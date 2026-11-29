const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');
const test = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-setup-api-test-'));
const dataDir = path.join(tempRoot, 'state');
const capturesDir = path.join(tempRoot, 'captures with spaces');
fs.mkdirSync(capturesDir, { recursive: true });

process.env.STASH_DATA_DIR = dataDir;
process.env.SETUP_TOKEN = 'cross-platform-test-token';
process.env.REQUIRE_SETUP_TOKEN = 'true';
process.env.SESSION_COOKIE_SECURE = 'false';
process.env.NODE_ENV = 'test';
process.env.PORT = '0';
process.env.NO_COLOR = '1';

const originalPath = process.env.PATH;
process.env.PATH = '';
const { startServer } = require('../server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(baseUrl + pathname, options);
  let body = null;
  try { body = await response.json(); } catch {}
  return { response, body };
}

test('setup capability probe is protected and setup still works on Linux without media tools', async () => {
  const server = startServer();
  if (!server.listening) await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const csrfResult = await request(baseUrl, '/api/csrf');
    assert.equal(csrfResult.response.status, 200);
    const cookie = csrfResult.response.headers.get('set-cookie').split(';')[0];
    const csrfToken = csrfResult.body.csrfToken;
    const headers = {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
      Cookie: cookie,
    };

    const denied = await request(baseUrl, '/api/setup/render-capabilities', {
      method: 'POST', headers, body: JSON.stringify({}),
    });
    assert.equal(denied.response.status, 403);

    const capabilities = await request(baseUrl, '/api/setup/render-capabilities', {
      method: 'POST',
      headers,
      body: JSON.stringify({ setupToken: process.env.SETUP_TOKEN }),
    });
    assert.equal(capabilities.response.status, 200);
    assert.equal(capabilities.body.platform.id, process.platform);
    assert.equal(capabilities.body.mediaTools.ffmpeg.available, false);
    assert.equal(capabilities.body.mediaTools.ffprobe.available, false);
    assert.deepEqual(capabilities.body.available, []);
    assert.equal(capabilities.body.best, null);
    assert.equal(capabilities.body.recommendedMode, 'software');

    const completed = await request(baseUrl, '/api/setup/complete', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        setupToken: process.env.SETUP_TOKEN,
        username: 'tester',
        password: 'correct horse battery staple',
        capturesPath: capturesDir,
        renderMode: capabilities.body.recommendedMode,
        hardwareDevice: 'auto',
      }),
    });
    assert.equal(completed.response.status, 200);
    assert.equal(completed.body.ok, true);

    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    assert.equal(saved.capturesPath, path.resolve(capturesDir));
    assert.equal(saved.renderMode, 'software');
    assert.equal(saved.hardwareDevice, 'auto');

    const afterSetup = await request(baseUrl, '/api/setup/render-capabilities', {
      method: 'POST',
      headers,
      body: JSON.stringify({ setupToken: process.env.SETUP_TOKEN }),
    });
    assert.equal(afterSetup.response.status, 403);

    const login = await request(baseUrl, '/login', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: 'tester',
        password: 'correct horse battery staple',
      }),
    });
    assert.equal(login.response.status, 200);
    const authCookie = login.response.headers.get('set-cookie').split(';')[0];
    const authenticatedCaps = await request(baseUrl, '/api/render-capabilities', {
      headers: { Cookie: authCookie },
    });
    assert.equal(authenticatedCaps.response.status, 200);
    assert.equal(authenticatedCaps.body.current, 'software');
    assert.equal(authenticatedCaps.body.hardwareDevice, 'auto');
    assert.equal(authenticatedCaps.body.platform.id, process.platform);
    assert.equal(authenticatedCaps.body.mediaTools.ffmpeg.available, false);
  } finally {
    process.env.PATH = originalPath;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
