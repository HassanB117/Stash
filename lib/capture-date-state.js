const path = require('node:path');
const { digest, withPinnedSource } = require('./cache-identity');
const { readJson } = require('./cache-files');
const { writeJsonFileSync } = require('./state-files');
const { filenameDate, captureDate, compareCaptures } = require('./capture-dates');
const { hasCaptureTags, readCaptureTags } = require('./media-probe');

const MAX_TAG_RECORDS = 16384;
const NO_TAG_TTL = 30 * 60 * 1000;
const OVERRIDES_LIMIT = 16 * 1024 * 1024;
const OVERRIDE_SCHEMA = 1;
const priority = { manual: 4, filename: 3, embedded: 2, mtime: 1 };

function identity(namespace, file) {
  return digest([namespace, file.path, file.signature]);
}

class CaptureDateState {
  constructor(directory) {
    this.file = path.join(directory, 'capture-dates.json');
    this.metadata = new Map();
    this.revision = 0;
    this.worker = null;
    this.overrides = this.readOverrides();
  }

  readOverrides() {
    let data;
    try { data = readJson(this.file, OVERRIDES_LIMIT); }
    catch (err) {
      if (err.code !== 'ENOENT') this.overrideError = true;
      return Object.create(null);
    }
    if (data?.schema !== OVERRIDE_SCHEMA || !data.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) {
      this.overrideError = true;
      return Object.create(null);
    }
    return Object.assign(Object.create(null), data.entries);
  }

  describe(namespace, file, zone, now) {
    const key = identity(namespace, file);
    const entry = this.overrides[key];
    const override = entry && Number.isFinite(entry.instant) && typeof entry.zone === 'string' ? entry : null;
    return { ...file, ...captureDate(file, { zone, tags: this.metadata.get(key)?.tags, override, now }) };
  }

  update(namespace, file, choice) {
    if (this.overrideError) throw new Error('Capture date state is unreadable');
    const key = identity(namespace, file);
    const entries = Object.assign(Object.create(null), this.overrides);
    if (choice) entries[key] = { instant: choice.instant, zone: choice.zone };
    else delete entries[key];
    const updated = { schema: OVERRIDE_SCHEMA, entries };
    if (Buffer.byteLength(JSON.stringify(updated)) + 1 > OVERRIDES_LIMIT) throw new Error('Capture date state is full');
    writeJsonFileSync(this.file, updated);
    this.overrides = entries;
    this.revision++;
  }

  project(games, namespace, zone) {
    const now = Date.now();
    const date = file => this.describe(namespace, file, zone, now);
    return Object.fromEntries(Object.entries(games).map(([game, files]) => [game, files.map(item => {
      if (!item.variants) return date(item);
      const png = date(item.variants.png);
      const jpegXr = date(item.variants.jpegXr);
      // The group uses the strongest current date. The primary PNG wins ties;
      // each original keeps its own evidence and override for independent view.
      const selected = priority[jpegXr.dateSource] > priority[png.dateSource] ? jpegXr : png;
      const { path, name, mtime, type } = item;
      return { ...item, ...selected, path, name, mtime, type, dateVariant: selected.path, variants: { png, jpegXr } };
    }).sort(compareCaptures)]));
  }

  enrich(snapshot, library, zone, current) {
    if (!current()) return;
    if (this.worker) {
      if (this.worker.snapshot === snapshot && this.worker.namespace === library.namespace && this.worker.zone === zone) {
        return this.worker.promise;
      }
      return this.worker.promise.then(() => this.enrich(snapshot, library, zone, current));
    }
    const promise = this.scan(snapshot, library, zone, current).finally(() => { this.worker = null; });
    this.worker = { snapshot, namespace: library.namespace, zone, promise };
    return promise;
  }

  async scan(snapshot, library, zone, current) {
    const iterator = (function* () {
      for (const files of Object.values(snapshot)) yield* files;
    })();
    const now = Date.now();
    const run = async () => {
      for (const file of iterator) {
        if (!current()) return;
        if (!file.signature || !hasCaptureTags(file.path) || filenameDate(file.path, zone, now)?.status === 'valid') continue;
        const key = identity(library.namespace, file);
        if (this.metadata.get(key)?.expires > now) continue;
        let tags;
        try {
          tags = await withPinnedSource(library, { relative: file.path, signature: file.signature },
            pinned => readCaptureTags(pinned, file.path));
        } catch { tags = null; }
        if (!current()) return;
        this.metadata.delete(key);
        this.metadata.set(key, { tags, expires: tags ? Infinity : Date.now() + NO_TAG_TTL });
        if (this.metadata.size > MAX_TAG_RECORDS) {
          const oldest = this.metadata.keys().next().value;
          if (this.metadata.get(oldest).tags) this.revision++;
          this.metadata.delete(oldest);
        }
        if (tags) this.revision++;
      }
    };
    await Promise.all([run(), run()]);
  }
}

module.exports = { CaptureDateState, identity };
