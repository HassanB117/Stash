const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { libraryIdentity, describeSource, cacheEntry } = require('../lib/cache-identity');

test('identity includes the complete source name, library and category', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-keys-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const keys = new Set();
  const names = ['clip.png', 'clip.jxr', 'clip.mp4', 'clip.webm', 'Clip.png'];
  for (const name of ['a', 'b']) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    const library = libraryIdentity(dir);
    assert.deepEqual(libraryIdentity(dir), library);
    // Hard links deliberately share device, inode, times and contents.
    for (const filename of names) {
      if (filename === names[0]) fs.writeFileSync(path.join(dir, filename), 'test');
      else fs.linkSync(path.join(dir, names[0]), path.join(dir, filename));
    }
    for (const filename of names) {
      const source = describeSource(library, filename);
      for (const category of ['thumbnail', 'preview', 'rendition']) {
        const key = cacheEntry(source, category).key;
        assert.match(key, /^[a-f0-9]{64}$/);
        assert.ok(!keys.has(key));
        keys.add(key);
        assert.notEqual(key, cacheEntry({ ...source, namespace: 'different' }, category).key);
      }
    }
  }
});

test('physical replacement and relevant recipe changes invalidate independently', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-revision-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'clip.mp4');
  fs.writeFileSync(file, 'abcd');
  const mtime = new Date(1700000000000);
  fs.utimesSync(file, mtime, mtime);
  const library = libraryIdentity(root);
  const source = describeSource(library, 'clip.mp4');
  const key = (category, settings) => cacheEntry(source, category, settings).key;
  assert.equal(key('thumbnail'), key('thumbnail', { mode: 'hardware', capturedAt: 0 }));
  assert.equal(key('preview'), key('preview', { device: 'inactive', concurrency: 2 }));
  assert.notEqual(key('preview'), key('preview', { mode: 'hardware' }));
  assert.notEqual(key('preview', { mode: 'hardware' }), key('preview', { mode: 'hardware', device: 'gpu1' }));
  for (const i of [0, 1, 2, 3, 4]) {
    const signature = [...source.signature];
    signature[i] += '1';
    assert.notEqual(key('thumbnail'), cacheEntry({ ...source, signature }, 'thumbnail').key);
  }
  fs.writeFileSync(file + '.new', 'efgh');
  fs.utimesSync(file + '.new', mtime, mtime);
  fs.renameSync(file + '.new', file);
  assert.notEqual(key('thumbnail'), cacheEntry(describeSource(library, 'clip.mp4'), 'thumbnail').key);
});
