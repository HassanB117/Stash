const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { SCHEMA, FORMATS, digest, libraryIdentity, requireSeparateStorage } = require('./cache-identity');
const { openDir, openRegular, readJson, stamp, checksum, validateArtifact, discardEntry, lockState } = require('./cache-files');

const KEY = /^[a-f0-9]{64}$/;
const TEMP = /^\.tmp-[a-f0-9-]{36}$/;
const categories = Object.keys(FORMATS);
const tick = () => new Promise(resolve => setImmediate(resolve));

function blankStats() {
  return {
    totalBytes: 0, temporaryBytes: 0, invalidCount: 0, orphanCount: null,
    categories: Object.fromEntries(categories.map(category => [category, { count: 0, bytes: 0 }])),
  };
}

function checkedDirectory(parent, name) {
  const location = path.join(parent.path, name);
  try { fs.mkdirSync(location, { mode: 0o700 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  return openDir(location, parent);
}

function validRecord(record, key, category) {
  const source = record?.source;
  return record?.schema === SCHEMA && record.category === category && record.key === key &&
    KEY.test(source?.namespace) && typeof source.relative === 'string' && source.relative.length > 0 &&
    !path.isAbsolute(source.relative) && path.normalize(source.relative) === source.relative &&
    !source.relative.split(path.sep).includes('..') && Array.isArray(source.signature) &&
    Array.isArray(record.recipe) && record.key === digest([SCHEMA, category, source.namespace,
      source.relative, source.signature, record.recipe]) && KEY.test(record.artifact?.sha256);
}

function recordAt(dir, key, category) {
  const record = readJson(path.join(dir.path, 'record.json'));
  if (!validRecord(record, key, category)) throw new Error('Invalid cache record');
  return record;
}

async function directoryBytes(dir, recursive) {
  let bytes = 0;
  const entries = await fs.promises.opendir(dir.path);
  for await (const item of entries) {
    const name = path.join(dir.path, item.name);
    if (item.isFile()) bytes += (await fs.promises.lstat(name).catch(() => null))?.size || 0;
    if (recursive && item.isDirectory()) {
      const child = openDir(name, dir);
      try { bytes += await directoryBytes(child, true); } finally { child.close(); }
    }
  }
  return bytes;
}

function artifactExt(category, record, preferred) {
  if (preferred) return preferred;
  if (typeof record?.artifact?.ext === 'string' && /^[a-z0-9]+$/.test(record.artifact.ext)) return record.artifact.ext;
  if (category === 'thumbnail' && typeof record?.recipe?.[0] === 'string' && record.recipe[0].startsWith('jpeg-')) {
    return 'jpg';
  }
  return FORMATS[category];
}

class MediaCache {
  constructor(stateDir) {
    this.stateDir = fs.realpathSync.native(stateDir);
    this.lock = lockState(this.stateDir);
    this.dirs = new Map();
    this.generations = new Map(categories.map(category => [category, 0]));
    this.active = new Set();
    this.clearing = new Set();
    this.stats = null;
    this.revision = 0;
    this.scan = null;
    this.mutations = Promise.resolve();
  }

  // An offline configured library cannot authorize cache mutation.
  prepare(library) {
    if (this.libraryNamespace !== library.namespace) {
      requireSeparateStorage(library, this.stateDir);
      this.libraryNamespace = library.namespace;
    }
    if (this.root) return;
    const root = checkedDirectory(this.lock, 'media-cache-v2');
    try {
      const marker = path.join(root.path, 'schema.json');
      if (!fs.existsSync(marker) && fs.readdirSync(root.path).length === 0) {
        fs.writeFileSync(marker, JSON.stringify({ owner: 'stash-media-cache', version: SCHEMA }), { flag: 'wx', mode: 0o600 });
      }
      const schema = readJson(marker);
      if (schema.owner !== 'stash-media-cache' || schema.version !== SCHEMA) throw new Error('Unrecognized media cache');
      for (const category of categories) this.dirs.set(category, checkedDirectory(root, category));
      this.root = root;
    } catch (err) {
      for (const dir of this.dirs.values()) dir.close();
      this.dirs.clear();
      root.close();
      throw err;
    }
  }

  close() {
    for (const dir of this.dirs.values()) dir.close();
    this.root?.close();
    this.lock.close();
  }

  generation(category) { return this.generations.get(category); }

  open(entry, options = {}) {
    const parent = this.dirs.get(entry.category);
    if (!parent || this.clearing.has(entry.category)) return null;
    let dir;
    let file;
    try {
      dir = openDir(path.join(parent.path, entry.key), parent);
      const record = recordAt(dir, entry.key, entry.category);
      const ext = artifactExt(entry.category, record, options.ext || entry.ext);
      file = openRegular(path.join(dir.path, 'output.' + ext));
      if (stamp(file.stat) !== record.artifact.stamp) throw new Error('Artifact changed');
      file.ext = ext;
      file.engine = record.engine;
      file.sha256 = record.artifact.sha256;
      file.etag = '"' + entry.key + '-' + record.artifact.sha256 + '"';
      return file;
    } catch {
      file?.close();
      return null;
    } finally { dir?.close(); }
  }

  has(entry) {
    const file = this.open(entry);
    file?.close();
    return Boolean(file);
  }

  // Each directory rename publishes the manifest and its validated bytes together.
  async publish(entry, generation, render, current) {
    const { category, key } = entry;
    const parent = this.dirs.get(category);
    const allowed = () => this.generation(category) === generation && !this.clearing.has(category) && current();
    if (!allowed() || this.has(entry)) return false;
    const name = '.tmp-' + randomUUID();
    fs.mkdirSync(path.join(parent.path, name), { mode: 0o700 });
    const stage = openDir(path.join(parent.path, name), parent);
    this.active.add(name);
    try {
      const output = path.join(stage.path, 'output.' + FORMATS[category]);
      const engine = await render(output, stage.path);
      const artifact = await validateArtifact(category, output, { maxWidth: entry.width });
      const { key: entryKey, category: entryCategory, source, recipe } = entry;
      const record = { schema: SCHEMA, key: entryKey, category: entryCategory, source, recipe, artifact, engine };
      fs.writeFileSync(path.join(stage.path, 'record.json'), JSON.stringify(record), { mode: 0o600, flag: 'wx' });
      if (!allowed() || this.has(entry)) return false;
      const dest = path.join(parent.path, key);
      if (fs.existsSync(dest) && !discardEntry(parent, key, category, false)) throw new Error('Unmanaged cache object');
      fs.renameSync(path.join(parent.path, name), dest);
      this.revision++;
      return true;
    } finally {
      this.active.delete(name);
      stage.close();
      if (fs.existsSync(path.join(parent.path, name))) discardEntry(parent, name, category, true);
    }
  }

  serialized(work) {
    const pending = this.mutations.then(work);
    this.mutations = pending.catch(() => {});
    return pending;
  }

  clear(category) {
    if (!this.dirs.has(category)) throw new Error('Unknown cache category');
    return this.serialized(async () => {
      this.clearing.add(category);
      this.generations.set(category, this.generation(category) + 1);
      let removed = 0;
      try {
        const parent = this.dirs.get(category);
        const entries = await fs.promises.opendir(parent.path);
        for await (const item of entries) {
          if (item.isDirectory() && KEY.test(item.name) && discardEntry(parent, item.name, category, false)) removed++;
        }
        return { removed, generation: this.generation(category) };
      } finally {
        this.clearing.delete(category);
        this.revision++;
      }
    });
  }

  // Phase 6 supplies this proof. An ordinary captures map (including {}) has
  // no authority to delete. Recheck the proof and root immediately before unlink.
  confirmedOrphan(source, inventory) {
    if (!inventory || inventory.health !== 'healthy' || inventory.complete !== true ||
        inventory.mountVerified !== true || inventory.namespace !== source.namespace ||
        !inventory.isCurrent() || inventory.paths.has(source.relative)) return false;
    try { if (libraryIdentity(inventory.root).namespace !== source.namespace) return false; }
    catch { return false; }
    try {
      fs.lstatSync(path.join(inventory.root, source.relative));
    } catch (err) { return err.code === 'ENOENT' && inventory.isCurrent(); }
    return false;
  }

  async inspect(category, key, stats, cleanup, inventory, replacementFor, canClean) {
    const parent = this.dirs.get(category);
    const dir = openDir(path.join(parent.path, key), parent);
    try { await this.inspectDirectory(dir, parent, category, key, stats, cleanup, inventory, replacementFor, canClean); }
    finally { dir.close(); }
  }

  async inspectDirectory(dir, parent, category, key, stats, cleanup, inventory, replacementFor, canClean) {
    let file;
    let invalid = false;
    let orphan = false;
    let record;
    try {
      record = recordAt(dir, key, category);
      const ext = artifactExt(category, record);
      file = openRegular(path.join(dir.path, 'output.' + ext));
      if (stamp(file.stat) !== record.artifact.stamp) {
        if (Number(file.stat.size) !== record.artifact.bytes || await checksum(file.path) !== record.artifact.sha256) {
          invalid = true;
        } else if (cleanup && canClean()) {
          // Restoring permissions changes ctime even when the bytes still match.
          const current = fs.statSync(path.join(dir.path, 'output.' + ext), { bigint: true });
          if (stamp(current) !== stamp(file.stat)) return;
          record.artifact.stamp = stamp(current);
          const temp = path.join(parent.path, '.tmp-' + randomUUID());
          fs.mkdirSync(temp, { mode: 0o700 });
          try {
            fs.writeFileSync(path.join(temp, 'record.json'), JSON.stringify(record), { mode: 0o600, flag: 'wx' });
            fs.renameSync(path.join(temp, 'record.json'), path.join(dir.path, 'record.json'));
          } finally { discardEntry(parent, path.basename(temp), category, true); }
        }
      }
      orphan = this.confirmedOrphan(record.source, inventory);
    } catch (err) {
      // I/O outages and permission errors are not proof of corruption.
      if (!['ENOENT', 'ELOOP', 'ENOTDIR', undefined].includes(err.code)) throw err;
      invalid = true;
    } finally { file?.close(); }
    // Another render can replace an invalid entry during an async digest.
    const target = fs.statSync(path.join(parent.path, key), { bigint: true, throwIfNoEntry: false });
    if (target?.ino !== fs.fstatSync(dir.fd, { bigint: true }).ino) return;
    // A missing or unreachable source cannot prove a revision is superseded.
    const rawReplacement = cleanup && !invalid && replacementFor?.(record);
    const replacements = Array.isArray(rawReplacement) ? rawReplacement.filter(Boolean) : (rawReplacement ? [rawReplacement] : []);
    const isCurrent = replacements.some(r => r.key === key);
    const superseded = !isCurrent && replacements.length > 0 && replacements.every(r =>
      r.category === category &&
      r.source.namespace === record.source.namespace &&
      r.source.relative === record.source.relative &&
      this.has(r));
    if (cleanup && canClean() && (invalid || superseded || (orphan && this.confirmedOrphan(record.source, inventory)))) {
      if (discardEntry(parent, key, category, false)) return;
    }
    const bytes = await directoryBytes(dir, false);
    stats.totalBytes += bytes;
    const group = stats.categories[category];
    group.bytes += bytes;
    if (invalid) stats.invalidCount++;
    else group.count++;
    if (orphan) stats.orphanCount++;
  }

  survey({ cleanup = false, inventory = null, replacementFor = null, canClean = () => true } = {}) {
    if (!cleanup && !inventory && this.stats?.revision === this.revision && Date.now() - this.stats.at < 30000) return Promise.resolve(this.stats.value);
    if (!cleanup && !inventory && this.scan) return this.scan;
    const work = this.serialized(async () => {
      const revision = this.revision;
      const stats = blankStats();
      if (inventory?.health === 'healthy' && inventory.complete && inventory.mountVerified && inventory.isCurrent()) stats.orphanCount = 0;
      stats.totalBytes = fs.statSync(path.join(this.root.path, 'schema.json')).size;
      for (const [category, parent] of this.dirs) {
        const entries = await fs.promises.opendir(parent.path);
        for await (const item of entries) {
          if (!item.isDirectory()) continue;
          if (KEY.test(item.name)) {
            await this.inspect(category, item.name, stats, cleanup, inventory, replacementFor, canClean);
          } else if (TEMP.test(item.name)) {
            let temp;
            try {
              if (cleanup && canClean() && !this.active.has(item.name) && discardEntry(parent, item.name, category, true)) continue;
              temp = openDir(path.join(parent.path, item.name), parent);
              const bytes = await directoryBytes(temp, false);
              stats.temporaryBytes += bytes;
              stats.totalBytes += bytes;
            } catch (err) { if (err.code !== 'ENOENT') throw err; }
            finally { temp?.close(); }
          }
        }
        await tick();
      }
      this.stats = { at: Date.now(), revision, value: stats };
      return stats;
    });
    if (cleanup || inventory) return work;
    this.scan = work.finally(() => { this.scan = null; });
    return this.scan;
  }
}

module.exports = { MediaCache, categories };
