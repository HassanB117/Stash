const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const { relocateLibrary } = require('../scripts/relocate-library');

function makeFixture(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-relocation-test-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state');
  const captures = path.join(root, 'captures');
  const media = path.join(captures, 'Game', 'Café Clip.mp4');
  fs.mkdirSync(path.dirname(media), { recursive: true });
  fs.mkdirSync(path.join(state, 'thumbs', 'Game'), { recursive: true });
  const cached = path.join(state, 'thumbs', 'Game', 'Café Clip.jpg');
  fs.writeFileSync(media, 'original fixture');
  fs.writeFileSync(cached, 'legacy cache fixture');
  return {
    root, state, captures, media, cached,
    write(name, value) { fs.writeFileSync(path.join(state, name), JSON.stringify(value)); },
    read(name) { return JSON.parse(fs.readFileSync(path.join(state, name), 'utf8')); },
  };
}

test('Windows v1.5.0 favorites and valid links survive relocation using real app routes', async (context) => {
  const fixture = makeFixture(context);
  const token = 'a'.repeat(64);
  const expired = 'b'.repeat(64);
  const missing = 'c'.repeat(64);
  const relativeOnly = 'd'.repeat(64);
  const otherRoot = 'e'.repeat(64);
  const symlink = 'f'.repeat(64);
  const unproven = '1'.repeat(64);
  const relativeBackslashes = '2'.repeat(64);
  const outside = path.join(fixture.root, 'outside.mp4');
  fs.writeFileSync(outside, 'outside capture');
  fs.symlinkSync(outside, path.join(fixture.captures, 'Game', 'linked.mp4'));
  const legacyRoot = '\\\\server\\Captures';
  const legacy = {
    file_path: 'Game/Café Clip.mp4', abs_path: `${legacyRoot}\\Game\\Café Clip.mp4`,
    root_real_path: legacyRoot, expires_at: Date.now() + 60000, created_at: Date.now(),
  };
  const config = {
    username: 'owner', passwordHash: bcrypt.hashSync('fixture-password', 4),
    capturesPath: 'Z:\\Captured Games', sessionSecret: 'fixture-session-secret', siteUrl: 'https://stash.example',
    hardwareDevice: 'h264_videotoolbox:auto', cookieSecure: false,
  };
  const originalShares = {
    [token]: legacy,
    [expired]: { ...legacy, expires_at: 1000 },
    [missing]: { ...legacy, file_path: 'Game/missing.mp4', abs_path: `${legacyRoot}\\Game\\missing.mp4` },
    [relativeOnly]: { file_path: legacy.file_path, expires_at: legacy.expires_at },
    [relativeBackslashes]: { file_path: 'Game\\Café Clip.mp4', expires_at: legacy.expires_at },
    [otherRoot]: { ...legacy, root_real_path: 'D:\\Elsewhere', abs_path: 'D:\\Elsewhere\\Game\\Café Clip.mp4' },
    [symlink]: { ...legacy, file_path: 'Game/linked.mp4', abs_path: `${legacyRoot}\\Game\\linked.mp4` },
    [unproven]: { ...legacy, root_real_path: '' },
  };
  fixture.write('config.json', config);
  fixture.write('shares.json', originalShares);
  fixture.write('favorites.json', ['Game\\Café Clip.mp4', 'Game\\missing.mp4']);

  const options = { oldRealRoot: legacyRoot };
  assert.deepEqual(relocateLibrary(fixture.state, fixture.captures, options), {
    sharesRemapped: 2, sharesUnresolved: 4, favoritesNormalized: 1,
  });
  assert.deepEqual(fixture.read('config.json'), config);
  assert.deepEqual(fixture.read('shares.json'), originalShares);

  assert.equal(relocateLibrary(fixture.state, fixture.captures, { ...options, apply: true }).sharesRemapped, 2);
  assert.deepEqual(fixture.read('config.json'), { ...config, capturesPath: fixture.captures });
  assert.deepEqual(fixture.read('favorites.json'), ['Game/Café Clip.mp4', 'Game\\missing.mp4']);
  assert.deepEqual(fixture.read('shares.json'), {
    ...originalShares, [token]: { ...legacy, abs_path: fixture.media, root_real_path: fixture.captures },
    [relativeBackslashes]: { ...originalShares[relativeBackslashes], file_path: legacy.file_path },
  });
  assert.equal(relocateLibrary(fixture.state, fixture.captures, { ...options, apply: true }).sharesRemapped, 0);
  assert.equal(fs.readFileSync(fixture.media, 'utf8'), 'original fixture');
  assert.equal(fs.readFileSync(fixture.cached, 'utf8'), 'legacy cache fixture');

  process.env.STASH_DATA_DIR = fixture.state;
  const { app } = require('../server');
  const http = app.listen(0, '127.0.0.1');
  context.after(() => new Promise(resolve => http.close(resolve)));
  await new Promise((resolve, reject) => { http.once('listening', resolve); http.once('error', reject); });
  const url = `http://127.0.0.1:${http.address().port}`;
  for (const validToken of [token, relativeOnly, relativeBackslashes]) {
    const response = await fetch(`${url}/s/${validToken}/file`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(await response.text(), 'original fixture');
  }
  for (const invalidToken of [expired, missing, otherRoot, symlink, unproven]) {
    assert.equal((await fetch(`${url}/s/${invalidToken}/file`)).status, 404);
  }

  const csrfResponse = await fetch(`${url}/api/csrf`);
  const csrf = (await csrfResponse.json()).csrfToken;
  const login = await fetch(`${url}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-csrf-token': csrf,
      cookie: csrfResponse.headers.get('set-cookie').split(';')[0],
    },
    body: JSON.stringify({ username: 'owner', password: 'fixture-password' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const starred = await fetch(`${url}/api/favorites`, { headers: { cookie } });
  assert.equal(starred.status, 200);
  assert.ok((await starred.json()).includes('Game/Café Clip.mp4'));
});

test('POSIX v1.5.0 roots can move without accepting case-only capture mismatches', context => {
  const fixture = makeFixture(context);
  const legacyRoot = '/Users/owner/Old Captures';
  const good = {
    file_path: 'Game/Café Clip.mp4', abs_path: `${legacyRoot}/Game/Café Clip.mp4`,
    root_real_path: legacyRoot, expires_at: Date.now() + 60000,
  };
  const mismatched = { ...good, file_path: 'Game/CAFÉ Clip.mp4', abs_path: `${legacyRoot}/Game/CAFÉ Clip.mp4` };
  fixture.write('config.json', { capturesPath: legacyRoot });
  fixture.write('shares.json', { ['a'.repeat(64)]: good, ['b'.repeat(64)]: mismatched });
  assert.deepEqual(relocateLibrary(fixture.state, fixture.captures, { apply: true }), {
    sharesRemapped: 1, sharesUnresolved: 1, favoritesNormalized: 0,
  });
  assert.deepEqual(fixture.read('shares.json')['b'.repeat(64)], mismatched);
  assert.throws(() => relocateLibrary(fixture.state, fixture.root, { apply: true }), /must be separate/);
});
