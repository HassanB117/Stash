const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { MediaCache } = require('../lib/media-cache');
const { Migration, namesFor } = require('../lib/cache-migration');
const { libraryIdentity, describeSource, cacheEntry } = require('../lib/cache-identity');

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const entryFor = (library, file, category) => cacheEntry(describeSource(library, file), category);

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-migration-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const state = path.join(temp, 'state');
  const root = path.join(temp, 'library');
  const game = path.join(root, 'Game');
  const old = path.join(state, 'thumbs', 'Game');
  fs.mkdirSync(game, { recursive: true });
  fs.mkdirSync(state);
  const store = new MediaCache(state);
  t.after(() => store.close());
  const migration = new Migration();
  const options = { store, root, entryFor, currentRoot: () => true, log: () => {} };
  return { state, root, game, old, store, migration, options };
}

test('fresh schema, v1.5 name rules and conservative case handling', async t => {
  const { state, game, old, migration, options } = fixture(t);
  assert.deepEqual(namesFor('x/one.two.mp4'), [['x/one.two.jpg', 'thumbnail'], ['x/one.two_preview_480.mp4', 'preview']]);
  assert.deepEqual(namesFor('x/sub\\clip.png'), [['x/sub/clip.jpg', 'thumbnail']]);
  assert.equal((await migration.run(options)).total, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'media-cache-v2/schema.json'))).version, 2);
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(game, 'ONE.png'), 'first');
  fs.writeFileSync(path.join(game, 'one.jxr'), 'second');
  fs.writeFileSync(path.join(old, 'one.jpg'), 'unknown');
  fs.writeFileSync(path.join(old, 'gone.jpg'), 'keep');
  const s = await migration.run(options);
  assert.equal(s.processed, 2);
  assert.equal(s.ambiguous, 1);
  assert.equal(s.regenerationRequired, 1);
  assert.equal(s.unmatched, 1);
  assert.equal(s.orphaned, null);
  assert.equal(fs.readFileSync(path.join(old, 'gone.jpg'), 'utf8'), 'keep');
  const unreadable = path.join(options.root, 'another-game');
  fs.mkdirSync(unreadable);
  const opendir = fs.promises.opendir.bind(fs.promises);
  const mock = t.mock.method(fs.promises, 'opendir', async name => {
    if (fs.realpathSync.native(name) === unreadable) throw Object.assign(new Error(), { code: 'EACCES' });
    return opendir(name);
  });
  const partial = await migration.run(options);
  assert.equal(partial.stage, 'deferred');
  assert.equal(partial.processed, 0);
  assert.equal(partial.orphaned, null);
  mock.mock.restore();
  assert.equal((await migration.run(options)).processed, 2);
});

test('real JPEG and MP4 migrate byte-for-byte and recover a missing decision after publication', async t => {
  const { state, root, game, old, store, migration, options } = fixture(t);
  fs.mkdirSync(old, { recursive: true });
  const source = path.join(game, 'clip.mp4');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-t', '2', '-c:v', 'libx264', source);
  const jpg = path.join(old, 'clip.jpg');
  const mp4 = path.join(old, 'clip_preview_480.mp4');
  ffmpeg('-ss', '1', '-i', source, '-frames:v', '1', '-q:v', '4', jpg);
  ffmpeg('-i', source, '-t', '2', '-vf', 'scale=480:-2:flags=bicubic', '-c:v', 'libx264',
    '-preset', 'fast', '-crf', '26', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', mp4);
  const shared = migration.run(options);
  assert.equal(migration.run(options), shared);
  assert.equal(migration.status.total, null);
  const result = await shared;
  assert.equal(result.migrated, 2, JSON.stringify(result));
  const directory = path.join(state, 'media-cache-v2/migration-v1');
  const journal = fs.readdirSync(directory);
  assert.equal(journal.length, 2);
  fs.unlinkSync(path.join(directory, journal[0])); // Simulate the publication/journal crash window.
  const restarted = new Migration();
  assert.equal((await restarted.run(options)).migrated, 2);
  assert.equal(fs.readdirSync(directory).length, 2);
  for (const [kind, legacy] of [['thumbnail', jpg], ['preview', mp4]]) {
    const output = store.open(entryFor(libraryIdentity(root), 'Game/clip.mp4', kind));
    try { assert.deepEqual(fs.readFileSync(output.fd), fs.readFileSync(legacy)); }
    finally { output.close(); }
  }
  fs.renameSync(root, root + '-offline');
  assert.equal((await restarted.run(options)).stage, 'deferred');
  fs.renameSync(root + '-offline', root);
  assert.equal((await restarted.run(options)).migrated, 2);
  fs.copyFileSync(source, path.join(game, 'clip.webm'));
  const collision = await restarted.run(options);
  assert.equal(collision.ambiguous, 2);
  assert.equal(collision.replacementsReady, 0);
  assert.deepEqual(collision.processed, collision.total);
});

test('stale, corrupt and unrelated artifacts cannot become current thumbnails', async t => {
  const { root, game, old, store, migration, options } = fixture(t);
  fs.mkdirSync(old, { recursive: true });
  const image = path.join(game, 'current.png');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=320x240', '-frames:v', '1', image);
  fs.copyFileSync(image, path.join(game, 'stale.png'));
  fs.copyFileSync(image, path.join(game, 'invalid.png'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=320x240', '-frames:v', '1', '-q:v', '4', path.join(old, 'current.jpg'));
  fs.copyFileSync(path.join(old, 'current.jpg'), path.join(old, 'stale.jpg'));
  fs.utimesSync(path.join(old, 'stale.jpg'), 1, 1);
  fs.writeFileSync(path.join(old, 'invalid.jpg'), 'broken');
  const s = await migration.run(options);
  assert.equal(s.regenerationRequired, 3, JSON.stringify(s));
  assert.equal(s.invalid, 1);
  assert.equal(s.migrated, 0);
  assert.equal(store.has(entryFor(libraryIdentity(root), 'Game/current.png', 'thumbnail')), false);
});

test('explicit relocation semantics can recover a case-only match and never cross library namespaces', async t => {
  const { state, root, game, old, store, migration, options } = fixture(t);
  fs.mkdirSync(old, { recursive: true });
  const src = path.join(game, 'Case.png');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=320x240', '-frames:v', '1', src);
  const jpg = path.join(old, 'CASE.jpg');
  ffmpeg('-i', src, '-frames:v', '1', '-q:v', '4', jpg);
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ capturesPath: 'C:\\Captures' }));
  const { relocateLibrary } = require('../scripts/relocate-library');
  assert.equal((await migration.run(options)).ambiguous, 1);
  relocateLibrary(state, root, { legacyCase: 'insensitive', apply: true });
  assert.equal((await migration.run(options)).migrated, 1);
  const elsewhere = path.join(path.dirname(root), 'other');
  fs.mkdirSync(path.join(elsewhere, 'Game'), { recursive: true });
  const different = path.join(elsewhere, 'Game', 'CASE.png');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=320x240', '-frames:v', '1', different);
  fs.utimesSync(different, 1, 1);
  const s = await migration.run({ ...options, root: elsewhere });
  assert.equal(s.migrated, 0);
  assert.equal(s.regenerationRequired, 1);
  assert.equal(store.has(entryFor(libraryIdentity(elsewhere), 'Game/CASE.png', 'thumbnail')), false);
  assert.equal(store.has(entryFor(libraryIdentity(root), 'Game/Case.png', 'thumbnail')), true);
});

test('a new colliding capture during migration defers publication and a retry reconciles the counts', async t => {
  const { root, game, old, migration, options, store } = fixture(t);
  fs.mkdirSync(old, { recursive: true });
  const src = path.join(game, 'one.png');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=160x120', '-frames:v', '1', src);
  ffmpeg('-i', src, '-frames:v', '1', '-q:v', '4', path.join(old, 'one.jpg'));
  const result = await migration.run({ ...options, runJob: async (_, work) => {
    fs.copyFileSync(src, path.join(game, 'one.jxr'));
    return work();
  } });
  assert.equal(result.stage, 'deferred');
  assert.equal(store.has(entryFor(libraryIdentity(root), 'Game/one.png', 'thumbnail')), false);
  const retry = await migration.run(options);
  assert.equal(retry.stage, 'complete');
  assert.equal(retry.ambiguous, 1);
  assert.equal(retry.processed, retry.total);
});

test('transient migration failures retry on the next pass', async t => {
  const { game, old, migration, options } = fixture(t);
  fs.mkdirSync(old, { recursive: true });
  const src = path.join(game, 'one.png');
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=160x120', '-frames:v', '1', src);
  ffmpeg('-i', src, '-frames:v', '1', '-q:v', '4', path.join(old, 'one.jpg'));
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const progress = migration.run({ ...options, runJob: async () => {
    started.resolve();
    await gate.promise;
    throw new Error('temporary failure');
  } });
  await started.promise;
  assert.equal(migration.status.stage, 'checking');
  assert.equal(migration.status.processed, 0);
  assert.ok(fs.readFileSync(src).length > 0);
  gate.resolve();
  assert.equal((await progress).failed, 1);
  assert.equal((await migration.run(options)).migrated, 1);
});
