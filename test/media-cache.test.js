const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { fork, execFileSync } = require('node:child_process');
const { libraryIdentity, cacheEntry, describeSource } = require('../lib/cache-identity');
const { MediaCache } = require('../lib/media-cache');
const { BackgroundJobs } = require('../lib/background-jobs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-media-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, 'state');
  const root = path.join(dir, 'captures');
  fs.mkdirSync(state);
  fs.mkdirSync(root);
  const name = 'sample.jpg';
  const original = path.join(root, name);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=32x24', '-frames:v', '1', original]);
  const jpeg = fs.readFileSync(original);
  const webpFile = path.join(dir, 'sample.webp');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=32x24', '-frames:v', '1', '-c:v', 'libwebp', '-quality', '82', webpFile]);
  const webp = fs.readFileSync(webpFile);
  const library = libraryIdentity(root);
  const entry = (kind, settings) => cacheEntry(describeSource(library, name), kind, settings);
  const store = new MediaCache(state);
  store.prepare(library);
  t.after(() => store.close());
  const publish = (e, render = dest => fs.writeFileSync(dest, e.category === 'thumbnail' ? webp : jpeg), current = () => true) =>
    store.publish(e, store.generation(e.category), render, current);
  return { state, store, root, library, original, name, jpeg, webp, entry, publish };
}

test('pending and running jobs coalesce independently and failures back off per revision', async () => {
  const jobs = new BackgroundJobs(1, 300000);
  const gate = Promise.withResolvers();
  let starts = 0;
  assert.deepEqual(jobs.status(), { pending: 0, active: 0, workerLimit: 1 });
  const first = jobs.schedule('thumbnail-a', async () => { starts++; await gate.promise; });
  assert.equal(jobs.schedule('thumbnail-a', () => assert.fail()), first);
  const second = jobs.schedule('preview-a', () => { starts++; throw new Error('bad preview'); });
  assert.equal(jobs.schedule('preview-a', () => assert.fail()), second);
  assert.deepEqual(jobs.status(), { pending: 1, active: 1, workerLimit: 1 });
  gate.resolve();
  await Promise.all([first, assert.rejects(second, /bad preview/)]);
  assert.equal(starts, 2);
  assert.equal(await jobs.schedule('preview-a', () => assert.fail()), false);
  assert.equal(await jobs.schedule('preview-b', () => 'new revision'), 'new revision');
  await new Promise(setImmediate);
  assert.deepEqual(jobs.status(), { pending: 0, active: 0, workerLimit: 1 });
});

test('render batches account for pause, retries, changing limits and skips', async () => {
  const jobs = new BackgroundJobs(1, 300000, ['thumbnail', 'preview', 'rendition']);
  const gate = Promise.withResolvers();
  const attempts = [];
  const first = jobs.schedule('thumb', () => gate.promise, { kind: 'thumbnail' });
  jobs.setPaused(true);
  const preview = jobs.schedule('preview', () => {
    attempts.push('preview');
    if (attempts.length === 1) throw Object.assign(new Error('/private/library/token'), { code: 'ENOENT' });
    return false;
  }, { kind: 'preview', retryable: true });
  const rendition = jobs.schedule('rendition-job', () => true, { kind: 'rendition' });
  jobs.setConcurrency(2);
  assert.deepEqual(jobs.status(), { pending: 2, active: 1, workerLimit: 2 });
  assert.deepEqual(jobs.report().batch.kinds.preview, { total: 1, remaining: 1 });
  gate.resolve(true);
  await first;
  assert.deepEqual(jobs.status(), { pending: 2, active: 0, workerLimit: 2 });
  assert.equal(jobs.report().batch.total, 3);
  assert.equal(jobs.report().batch.remaining, 2);
  assert.deepEqual(attempts, []);
  jobs.setPaused(false);
  await Promise.all([assert.rejects(preview, /private/), rendition]);
  assert.equal(jobs.report().batch.failed, 1);
  assert.equal(jobs.report().recentErrors[0].message, 'A required file or media tool was unavailable.');
  assert.equal(jobs.retryFailed(), 1);
  assert.equal(jobs.retryFailed(), 0);
  await new Promise(setImmediate);
  assert.equal(jobs.report().batch.total, 1);
  assert.equal(jobs.report().batch.skipped, 1);
  assert.equal(jobs.report().batch.remaining, 0);
  assert.equal(jobs.report().kinds.preview.failed, 1);
  assert.equal(jobs.report().kinds.rendition.completed, 1);
});

test('readers see validated commits only and stale workers cannot undo a clear or replacement', async t => {
  const { store, jpeg, webp, original, entry, publish } = fixture(t);
  const thumb = entry('thumbnail');
  const rendition = entry('rendition');
  await publish(rendition);
  const gate = Promise.withResolvers();
  const writing = publish(thumb, async output => {
    fs.writeFileSync(output, webp);
    await gate.promise;
  });
  assert.equal(store.has(thumb), false);
  const during = await store.survey({ cleanup: true });
  assert.ok(during.temporaryBytes >= webp.length);
  await store.clear('thumbnail');
  gate.resolve();
  assert.equal(await writing, false);
  assert.equal(store.has(thumb), false);
  assert.equal(store.has(rendition), true);
  assert.equal(await publish(thumb), true);
  const retained = store.open(thumb);
  await store.clear('thumbnail');
  try { assert.deepEqual(fs.readFileSync(retained.fd), webp); } finally { retained.close(); }
  assert.deepEqual(fs.readFileSync(original), jpeg);
  await assert.rejects(publish(thumb, dest => fs.writeFileSync(dest, 'broken media')));
  assert.equal(store.has(thumb), false);
  const sourceGate = Promise.withResolvers();
  const obsolete = publish(thumb, async dest => {
    fs.writeFileSync(dest, webp);
    await sourceGate.promise;
  }, () => entry('thumbnail').key === thumb.key);
  fs.writeFileSync(original + '.replacement', jpeg);
  fs.renameSync(original + '.replacement', original);
  sourceGate.resolve();
  assert.equal(await obsolete, false);
  assert.equal(store.has(thumb), false);
  const newer = entry('rendition');
  const maintenance = () => store.survey({ cleanup: true, replacementFor: () => newer });
  await maintenance();
  assert.ok(store.has(rendition), 'retain the previous revision while its replacement is pending');
  await publish(newer);
  await maintenance();
  assert.equal(store.has(rendition), false);
  assert.ok(store.has(newer));
});

test('orphan cleanup requires current complete inventory and matching live mount', async t => {
  const { store, original, root, library, name, entry, publish } = fixture(t);
  const item = entry('thumbnail');
  await publish(item);
  const inventory = { root, namespace: library.namespace, health: 'healthy', complete: true,
    mountVerified: true, paths: new Set(), isCurrent: () => true };
  const sweep = value => store.survey({ cleanup: true, inventory: value });
  await sweep(inventory);
  assert.ok(store.has(item), 'contradictory live source protects output');
  fs.renameSync(original, original + '.away');
  for (const proof of [null, {}, { health: 'unavailable' }, { ...inventory, complete: false },
    { ...inventory, health: 'partial' }, { ...inventory, mountVerified: false },
    { ...inventory, isCurrent: () => false }, { ...inventory, namespace: 'old root' },
    { ...inventory, paths: new Set([name]) }]) {
    await sweep(proof);
    assert.ok(store.has(item));
  }
  fs.renameSync(root, root + '.away');
  await sweep(inventory);
  assert.ok(store.has(item));
  fs.mkdirSync(root);
  await sweep(inventory);
  assert.ok(store.has(item), 'bare mountpoint is a different library');
  fs.rmdirSync(root);
  fs.renameSync(root + '.away', root);
  const stats = await store.survey({ inventory });
  assert.equal(stats.orphanCount, 1);
  await sweep(inventory);
  assert.equal(store.has(item), false);
});

test('statistics reconcile owned bytes, repair restored metadata and reclaim corrupt artifacts', async t => {
  const { state, store, jpeg, original, entry, publish } = fixture(t);
  const item = entry('rendition');
  await publish(item);
  const objectDir = path.join(state, 'media-cache-v2', item.category, item.key);
  const file = path.join(objectDir, 'output.jpg');
  const legacy = path.join(state, 'thumbs');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'old.jpg'), jpeg);
  fs.symlinkSync(original, path.join(legacy, 'ignored.jpg'));
  fs.chmodSync(file, 0o600);
  const stats = await store.survey({ cleanup: true });
  assert.ok(store.has(item));
  assert.equal(stats.categories.rendition.count, 1);
  assert.equal(stats.categories.rendition.bytes, jpeg.length + fs.statSync(path.join(objectDir, 'record.json')).size);
  assert.equal(stats.legacyBytes, undefined);
  assert.equal(stats.temporaryBytes, 0);
  assert.equal(stats.orphanCount, null);
  assert.equal(stats.totalBytes, stats.categories.rendition.bytes +
    fs.statSync(path.join(state, 'media-cache-v2', 'schema.json')).size);
  fs.writeFileSync(file, Buffer.alloc(jpeg.length));
  assert.equal(store.has(item), false);
  assert.equal((await store.survey({ inventory: {} })).invalidCount, 1);
  await store.survey({ cleanup: true });
  assert.equal(fs.existsSync(objectDir), false);
  assert.deepEqual(fs.readFileSync(path.join(legacy, 'old.jpg')), jpeg);
  assert.deepEqual(fs.readFileSync(original), jpeg);
});

test('storage guards preserve unowned files, redirected directories, originals and legacy data', async t => {
  const { state, root, store, original, jpeg } = fixture(t);
  assert.throws(() => store.prepare(libraryIdentity(state)), /separate/);
  assert.throws(() => store.prepare(libraryIdentity(path.dirname(state))), /separate/);
  const category = path.join(state, 'media-cache-v2', 'thumbnail');
  fs.symlinkSync(root, path.join(category, 'a'.repeat(64)));
  const unknown = path.join(category, 'b'.repeat(64));
  fs.mkdirSync(unknown);
  fs.writeFileSync(path.join(unknown, 'unmanaged'), 'keep');
  fs.symlinkSync(original, path.join(unknown, 'output.jpg'));
  await store.clear('thumbnail');
  await store.survey({ cleanup: true });
  assert.deepEqual(fs.readFileSync(original), jpeg);
  assert.equal(fs.readFileSync(path.join(unknown, 'unmanaged'), 'utf8'), 'keep');
  const separate = path.join(path.dirname(state), 'another-state');
  fs.mkdirSync(separate);
  fs.symlinkSync(root, path.join(separate, 'media-cache-v2'));
  const redirected = new MediaCache(separate);
  try { assert.throws(() => redirected.prepare(libraryIdentity(root))); }
  finally { redirected.close(); }
  assert.deepEqual(fs.readdirSync(root), [path.basename(original)]);
});

test('owner death releases the state lock and interrupted output is reclaimed on restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-cache-crash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, 'state');
  const root = path.join(dir, 'library');
  fs.mkdirSync(state);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'one.png'), 'fixture');
  const child = fork('-e', [`
    const fs = require('node:fs');
    const { MediaCache } = require('./lib/media-cache');
    const { libraryIdentity, cacheEntry, describeSource } = require('./lib/cache-identity');
    const store = new MediaCache(process.argv[1]);
    const library = libraryIdentity(process.argv[2]);
    store.prepare(library);
    store.publish(cacheEntry(describeSource(library, 'one.png'), 'thumbnail'), 0, async file => {
      fs.writeFileSync(file, 'interrupted');
      process.send('staged');
      await new Promise(() => setInterval(() => {}, 10000));
    }, () => true);
  `, state, root], { cwd: path.join(__dirname, '..'), execArgv: [] });
  t.after(() => child.kill());
  await once(child, 'message');
  assert.throws(() => new MediaCache(state), /Another Stash/);
  const stopped = once(child, 'exit');
  child.kill('SIGKILL');
  await stopped;
  const store = new MediaCache(state);
  try {
    store.prepare(libraryIdentity(root));
    assert.equal((await store.survey()).temporaryBytes, 'interrupted'.length);
    const after = await store.survey({ cleanup: true });
    assert.equal(after.temporaryBytes, 0);
    assert.equal(after.categories.thumbnail.count, 0);
  } finally { store.close(); }
});
