const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { libraryIdentity, digest, withPinnedSource } = require('./cache-identity');
const { openDir, openRegular, stamp, readJson, checksum } = require('./cache-files');
const { ALLOWED_CAPTURE_EXTENSIONS } = require('./validation');
const { writeJsonFileSync } = require('./state-files');
const { qualifyLegacy } = require('./legacy-media');

const VERSION = 1;
const MAX_ARTIFACT = 32n * 1024n * 1024n;
const MAX_ENTRIES = 250000;
const pause = () => new Promise(resolve => setImmediate(resolve));
const folded = name => name.normalize('NFC').toLowerCase();

function legacyCaseMode(store, legacy, library) {
  try {
    const origin = readJson(path.join(store.lock.path, 'legacy-cache-origin.json'));
    const stat = fs.fstatSync(legacy.fd, { bigint: true });
    if (origin.version === 1 && origin.namespace === library.namespace &&
        origin.directory?.join('/') === [stat.dev, stat.ino].join('/')) return origin.legacyCase;
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
  return 'unknown';
}

function initialStatus() {
  return { stage: 'waiting', discovered: 0, total: null, processed: 0, migrated: 0,
    regenerationRequired: 0, replacementsReady: 0, ambiguous: 0, invalid: 0,
    unmatched: 0, orphaned: null, failed: 0 };
}

function namesFor(relative) {
  // Reproduce the v1.5 getSafeRelPath and path.parse rules, including the
  // backslash conversion made by the Linux renderer.
  const parts = path.normalize(relative).replace(/\\/g, '/').split('/')
    .filter(part => part && part !== '.' && part !== '..' && !/^[a-z]:$/i.test(part));
  const parsed = path.parse(parts.join('/'));
  const stem = path.join(parsed.dir, parsed.name);
  const names = [[stem + '.jpg', 'thumbnail']];
  if (/\.(mov|webm|mp4)$/i.test(relative)) names.push([stem + '_preview_480.mp4', 'preview']);
  return names;
}

function directoryRevision(dir) {
  const stat = fs.statSync(dir, { bigint: true });
  return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join('/');
}

async function physicalInventory(library) {
  const index = new Map();
  const directories = new Map();
  let count = 0;
  directories.set(library.real, directoryRevision(library.real));
  for await (const game of await fs.promises.opendir(library.real)) {
    if (!game.isDirectory()) continue;
    const gamePath = path.join(library.real, game.name);
    const dir = openDir(gamePath);
    try {
      directories.set(gamePath, directoryRevision(dir.path));
      for await (const item of await fs.promises.opendir(dir.path)) {
        if (++count > MAX_ENTRIES) throw new Error('Migration inventory limit exceeded');
        if (!item.isFile() || !ALLOWED_CAPTURE_EXTENSIONS.has(path.extname(item.name).toLowerCase())) continue;
        const relative = game.name + '/' + item.name;
        for (const [name, category] of namesFor(relative)) {
          const key = folded(name);
          if (!index.has(key)) index.set(key, []);
          index.get(key).push({ name, relative, category });
        }
      }
    } finally { dir.close(); }
  }
  const stable = () => {
    try {
      for (const [name, revision] of directories) if (directoryRevision(name) !== revision) return false;
      return true;
    } catch { return false; }
  };
  if (!stable()) throw new Error('Capture inventory changed');
  return { index, stable };
}

async function discover(dir, prefix, items, status) {
  for await (const item of await fs.promises.opendir(dir.path)) {
    const relative = prefix ? prefix + '/' + item.name : item.name;
    if (item.isDirectory()) {
      if (relative.split('/').length > 16) throw new Error('Legacy nesting limit exceeded');
      const child = openDir(path.join(dir.path, item.name), dir);
      try { await discover(child, relative, items, status); } finally { child.close(); }
    } else if (item.isFile() && /\.(jpg|mp4)$/i.test(relative)) {
      if (items.length >= MAX_ENTRIES) throw new Error('Legacy inventory limit exceeded');
      items.push(relative);
      status.discovered++;
    }
  }
}

function openLegacy(root, relative) {
  const parts = relative.split('/');
  const filename = parts.pop();
  let dir = root;
  try {
    for (const name of parts) {
      const child = openDir(path.join(dir.path, name), dir);
      if (dir !== root) dir.close();
      dir = child;
    }
    return openRegular(path.join(dir.path, filename));
  } finally { if (dir !== root) dir.close(); }
}

class Migration {
  constructor() {
    this.status = initialStatus();
    this.pending = null;
    this.replacements = [];
    this.lastFailedAt = null;
  }

  async refresh(store) {
    const status = this.status;
    let ready = 0;
    for (const [index, entries] of this.replacements.entries()) {
      if (index % 32 === 0) await pause();
      if (entries.every(entry => store.has(entry))) ready++;
    }
    status.replacementsReady = ready;
  }

  run(options) {
    if (this.pending && this.runningRoot !== options.root) return this.pending.then(() => this.run(options));
    if (this.pending) return this.pending;
    this.runningRoot = options.root;
    this.pending = this.process(options).finally(() => { this.pending = null; });
    return this.pending;
  }

  async process({ store, root, entryFor, currentRoot, log, runJob = (_, work) => work(), generations = new Map(store.generations) }) {
    const status = this.status = initialStatus();
    this.replacements = [];
    let legacy;
    let journal;
    try {
      const library = libraryIdentity(root);
      store.prepare(library);
      try { legacy = openDir(path.join(store.lock.path, 'thumbs'), store.lock); }
      catch (err) { if (err.code !== 'ENOENT') throw err; }
      status.stage = 'discovering';
      const items = [];
      if (legacy) await discover(legacy, '', items, status);
      status.total = items.length;
      if (items.length) {
        const where = path.join(store.root.path, 'migration-v1');
        try { fs.mkdirSync(where, { mode: 0o700 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
        journal = openDir(where, store.root);
        const nameCounts = new Map();
        for (const name of items) nameCounts.set(folded(name), (nameCounts.get(folded(name)) || 0) + 1);
        status.stage = 'inventory';
        log(status);
        const caseMode = legacyCaseMode(store, legacy, library);
        const inventory = await physicalInventory(library);
        if (!inventory.index.size) throw new Error('No positive inventory evidence');
        const activeRoot = () => currentRoot() && libraryIdentity(root).namespace === library.namespace;
        const live = () => activeRoot() && inventory.stable();
        status.stage = 'checking';
        for (const name of items) {
          await pause();
          if (!activeRoot()) throw new Error('Capture root changed');
          const aliases = inventory.index.get(folded(name)) || [];
          const candidates = caseMode === 'sensitive' ? aliases.filter(c => c.name === name) : aliases;
          const entries = candidates.map(c => entryFor(library, c.relative, c.category));
          if (entries.some(entry => !entry)) throw new Error('Capture inventory is incomplete');
          const collision = caseMode !== 'sensitive' && nameCounts.get(folded(name)) > 1;
          let outcome;
          try {
            outcome = await this.decide({ name, entries, candidates, caseMode, collision, runJob, library, store, legacy, journal,
              entryFor, generations, live });
          } catch (err) {
            if (!live()) throw err;
            outcome = 'failed';
          }
          if (outcome === 'failed') this.lastFailedAt = Date.now();
          status.processed++;
          if (outcome === 'migrated' || outcome === 'failed' || outcome === 'unmatched') status[outcome]++;
          else {
            status.regenerationRequired++;
            if (outcome === 'ambiguous' || outcome === 'invalid') status[outcome]++;
            this.replacements.push(entries);
          }
          if (status.processed % 50 === 0) log(status);
        }
        if (!live()) throw new Error('Capture inventory changed');
      }
      await this.refresh(store);
      status.stage = status.failed ? 'retry pending' : 'complete';
    } catch (err) {
      status.stage = 'deferred';
      status.reason = ['ENOENT', 'EACCES', 'EPERM', 'ESTALE', 'EIO'].includes(err.code)
        ? 'Storage unavailable or unreadable'
        : 'Inventory or migration state could not be verified';
    } finally {
      journal?.close();
      legacy?.close();
      if (status.discovered || status.stage === 'deferred') log(status);
    }
    return status;
  }

  async decide({ name, entries, candidates, caseMode, collision, runJob, library, store, legacy, journal, entryFor, generations, live }) {
    const recordPath = path.join(journal.path, digest([library.namespace, name]) + '.json');
    const old = openLegacy(legacy, name);
    try {
      const evidence = digest([VERSION, caseMode, collision, stamp(old.stat), entries.map(e => e.key).sort()]);
      let prior;
      try { prior = readJson(recordPath); } catch (err) { if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err; }
      if (prior?.version === VERSION && prior.evidence === evidence && prior.outcome !== 'failed') {
        if (prior.outcome === 'migrated' && !store.has(entries[0])) return 'rebuild';
        return prior.outcome;
      }
      let outcome;
      const entry = entries[0];
      if (!entries.length) outcome = 'unmatched';
      else if (collision || entries.length > 1 || (name !== candidates[0].name &&
               !(caseMode === 'insensitive' && name.toLowerCase() === candidates[0].name.toLowerCase()))) outcome = 'ambiguous';
      else if (!old.stat.size) outcome = 'invalid';
      else if (old.stat.size > MAX_ARTIFACT || /\.jxr$/i.test(entry.source.relative)) outcome = 'incompatible';
      else if (old.stat.mtimeNs < BigInt(entry.source.signature[3])) outcome = 'stale';
      else {
        try {
          outcome = await importCandidate({ entry, evidence, library, store, old, entryFor, generations, live, runJob });
        } catch (err) {
          if (!live()) throw err;
          // A failed decision stays retryable on the next background pass.
          writeJsonFileSync(recordPath, { version: VERSION, name, evidence, outcome: 'failed' });
          store.revision++;
          throw err;
        }
      }
      if (!live()) throw new Error('Capture inventory changed');
      writeJsonFileSync(recordPath, { version: VERSION, name, evidence, outcome });
      store.revision++;
      return outcome;
    } finally { old.close(); }
  }
}

class RejectedLegacy extends Error {
  constructor(outcome) { super(outcome); this.outcome = outcome; }
}

async function importCandidate({ entry, evidence, library, store, old, entryFor, generations, live, runJob }) {
  const tag = 'legacy-v1/' + evidence;
  const receipt = store.open(entry);
  if (receipt) {
    try {
      if (receipt.engine === tag) return 'migrated';
      if (receipt.engine?.startsWith('legacy-v1/') && await checksum(old.path) === receipt.sha256) return 'migrated';
      return 'replaced';
    } finally { receipt.close(); }
  }
  const generation = generations.get(entry.category);
  const current = () => live() && entryFor(library, entry.source.relative, entry.category)?.key === entry.key &&
    stamp(fs.fstatSync(old.fd, { bigint: true })) === stamp(old.stat);
  const importFile = output => withPinnedSource(library, entry.source, async pinned => {
    await pipeline(fs.createReadStream(old.path, { end: Number(old.stat.size) - 1 }),
      fs.createWriteStream(output, { flags: 'wx', mode: 0o600 }));
    const outcome = await qualifyLegacy(output, pinned, entry);
    if (outcome !== 'migrated') throw new RejectedLegacy(outcome);
    return tag;
  });
  // A content mismatch is a migration decision, not a failure of the regular
  // renderer. Keep its job key eligible for the regeneration pass.
  let rejected;
  await runJob(entry.key + '/' + generation, async () => {
    try { return await store.publish(entry, generation, importFile, current); }
    catch (err) {
      if (!(err instanceof RejectedLegacy)) throw err;
      rejected = err.outcome;
      return false;
    }
  });
  if (rejected) return rejected;
  const published = store.open(entry);
  if (!published) throw new Error('Publication superseded');
  try { return published.engine === tag ? 'migrated' : 'replaced'; }
  finally { published.close(); }
}

module.exports = { Migration, namesFor };
