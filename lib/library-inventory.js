const fs = require('node:fs');
const path = require('node:path');
const { ALLOWED_CAPTURE_EXTENSIONS, VIDEO_EXTENSIONS } = require('./validation');
const { digest, libraryIdentity, libraryIdentityAsync, mountLocation, sourceSignature } = require('./cache-identity');

const WATCH_LIMIT = 512;
const RECHECK_MS = 650;
const QUIET_MS = 500;
const EMPTY = Object.freeze(Object.create(null));

function directoryStamp(dir) {
  return stampDirectory(fs.lstatSync(dir, { bigint: true }));
}

function stampDirectory(stat) {
  if (!stat.isDirectory()) throw new Error('Capture directory is unavailable');
  return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join('/');
}

function exactOrder(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

function publicInventoryRevision(namespace, games) {
  return digest([namespace, Object.keys(games).sort().map(game => [game,
    [...games[game]].sort((a, b) => exactOrder(a.path, b.path)).map(file => [file.path, file.signature])])]);
}

async function bounded(values, concurrency, work) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (index < values.length) await work(values[index++]);
  }));
}

function mountKey(dir, mounts) {
  const mount = mountLocation(dir, mounts);
  return JSON.stringify([mount.id, mount.device, mount.location]);
}

async function scan(root, current = () => true) {
  const library = await libraryIdentityAsync(root);
  const mounts = await fs.promises.readFile('/proc/self/mountinfo', 'utf8');
  const mount = mountKey(library.real, mounts);
  const stamp = stampDirectory(await fs.promises.lstat(library.real, { bigint: true }));
  const games = (await fs.promises.readdir(library.real, { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const directories = new Map();
  await bounded(games, 4, async game => {
    if (!current()) return;
    const dir = path.join(library.real, game);
    try {
      const before = stampDirectory(await fs.promises.lstat(dir, { bigint: true }));
      const location = mountKey(dir, mounts);
      const files = [];
      const names = await fs.promises.readdir(dir);
      let complete = true;
      await bounded(names.filter(name => ALLOWED_CAPTURE_EXTENSIONS.has(path.extname(name).toLowerCase())), 4, async name => {
        if (!current()) return;
        try {
          const stat = await fs.promises.lstat(path.join(dir, name), { bigint: true });
          if (!stat.isFile()) return;
          const file = {
            name, path: game + '/' + name,
            type: VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase()) ? 'video' : 'image',
            mtime: Number(stat.mtimeNs) / 1e6,
          };
          Object.defineProperty(file, 'signature', { value: sourceSignature(stat) });
          files.push(file);
        } catch { complete = false; }
      });
      if (!complete || before !== stampDirectory(await fs.promises.lstat(dir, { bigint: true }))) {
        throw new Error('Capture directory changed during scan');
      }
      files.sort((a, b) => b.mtime - a.mtime || exactOrder(a.path, b.path));
      Object.defineProperties(files, { pairable: { value: true }, directoryStamp: { value: before } });
      directories.set(game, { files, location });
    } catch { directories.set(game, null); }
  });
  const verifiedMounts = await fs.promises.readFile('/proc/self/mountinfo', 'utf8');
  if ((await libraryIdentityAsync(root)).namespace !== library.namespace || mountKey(library.real, verifiedMounts) !== mount) {
    throw new Error('Capture root changed during scan');
  }
  const complete = stampDirectory(await fs.promises.lstat(library.real, { bigint: true })) === stamp;
  return { library, mount, stamp, complete, directories };
}

class LibraryInventory {
  constructor({ onUpdate, inspect = scan, watch = fs.watch, interval = 30000, debounce = 250, quiet = QUIET_MS } = {}) {
    this.onUpdate = onUpdate;
    this.inspect = inspect;
    this.watch = watch;
    this.interval = interval;
    this.debounce = debounce;
    this.quiet = quiet;
    this.active = null;
  }

  open(root) {
    root = path.resolve(root);
    if (this.active?.root === root) return this.active;
    this.close();
    const state = {
      root, games: EMPTY, stable: EMPTY, namespace: '', working: new Map(), watches: new Map(),
      status: 'unavailable', stale: false, revision: publicInventoryRevision('', EMPTY),
      scans: { completed: 0, failed: 0, skipped: 0, lastSuccessfulAt: null, lastFailedAt: null },
    };
    this.active = state;
    state.poll = setInterval(() => this.refresh(state), this.interval);
    state.poll.unref();
    return state;
  }

  close() {
    const state = this.active;
    if (!state) return;
    this.active = null;
    clearTimeout(state.timer);
    clearInterval(state.poll);
    for (const entry of state.watches.values()) entry.watcher.close();
  }

  later(state, ms = this.debounce) {
    if (this.active !== state || state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = null;
      if (state.flight) state.pending = true;
      else this.refresh(state);
    }, ms);
    state.timer.unref();
  }

  read(root, force = false) {
    const state = this.open(root);
    if (!force && state.initialized) return Promise.resolve(state);
    return this.refresh(state);
  }

  matchesStorage(state) {
    try {
      const library = libraryIdentity(state.root);
      return library.namespace === state.namespace &&
        mountKey(library.real, fs.readFileSync('/proc/self/mountinfo', 'utf8')) === state.mount;
    } catch { return false; }
  }

  refresh(state) {
    if (this.active !== state || state.flight) return state.flight;
    state.flight = this.reconcile(state).finally(() => {
      state.flight = null;
      if (state.pending) {
        state.pending = false;
        this.later(state);
      }
    });
    return state.flight;
  }

  updateWatches(state, result) {
    const wanted = new Map([[result.library.real, result.stamp.split('/').slice(0, 2).join('/')]]);
    for (const [game, directory] of [...result.directories].sort(([a], [b]) => exactOrder(a, b))) {
      if (wanted.size >= WATCH_LIMIT) break;
      if (directory) wanted.set(path.join(result.library.real, game),
        directory.files.directoryStamp.split('/').slice(0, 2).join('/') + directory.location);
    }
    for (const [dir, entry] of state.watches) {
      if (entry.key !== wanted.get(dir)) { state.watches.delete(dir); entry.watcher.close(); }
    }
    for (const [dir, key] of wanted) {
      if (state.watches.has(dir)) continue;
      try {
        const watcher = this.watch(dir, { persistent: false }, () => this.later(state));
        const dropped = () => {
          if (state.watches.get(dir)?.watcher !== watcher) return;
          state.watches.delete(dir);
          watcher.close();
          this.later(state, RECHECK_MS);
        };
        watcher.on('error', dropped);
        watcher.on('close', dropped);
        state.watches.set(dir, { key, watcher });
      } catch { /* The periodic scan covers unsupported or exhausted watchers. */ }
    }
  }

  async reconcile(state) {
    let result;
    try { result = await this.inspect(state.root, () => this.active === state); }
    catch { /* Keep the last safe inventory for this configured root. */ }
    if (this.active !== state) return state;
    state.initialized = true;
    const oldRevision = state.revision;
    const oldStatus = state.status;
    const oldStable = state.stableRevision;
    if (result) this.apply(state, result);
    else {
      state.status = 'unavailable';
      state.stale = Object.keys(state.games).length > 0;
      state.stable = EMPTY;
      state.stableRevision = null;
      state.settling = false;
      state.observed = null;
      for (const [dir, entry] of state.watches) {
        state.watches.delete(dir);
        entry.watcher.close();
      }
    }
    if (state.status === 'healthy') {
      state.scans.completed++;
      state.scans.lastSuccessfulAt = Date.now();
    } else if (state.status === 'partial') state.scans.skipped++;
    else {
      state.scans.failed++;
      state.scans.lastFailedAt = Date.now();
    }
    if (oldRevision !== state.revision || oldStatus !== state.status || oldStable !== state.stableRevision) {
      this.onUpdate?.(state);
    }
    return state;
  }

  apply(state, result) {
    const { library, mount, complete, directories } = result;
    this.updateWatches(state, result);
    const sameRoot = state.namespace === library.namespace && state.mount === mount;
    const hasNewFiles = [...directories.values()].some(dir => dir?.files.length);
    if (!sameRoot && Object.keys(state.games).length && !hasNewFiles) {
      state.status = 'unavailable';
      state.stale = true;
      state.stable = EMPTY;
      state.stableRevision = null;
      state.settling = false;
      state.observed = null;
      return;
    }
    if (!complete) this.later(state, RECHECK_MS);
    const previous = sameRoot ? state.working : new Map();
    const working = new Map();
    if (!complete) for (const [game, directory] of previous) working.set(game, directory);
    const now = Date.now();
    const observed = new Map();
    const stable = Object.create(null);
    let settling = false;
    for (const [game, directory] of directories) {
      const old = previous.get(game);
      if (!directory || (old?.files.length && old.location !== directory.location && !directory.files.length)) {
        if (old) working.set(game, old);
        continue;
      }
      working.set(game, directory);
      const settled = directory.files.filter(file => {
        const signature = file.signature.join('/');
        const prior = sameRoot && state.observed?.get(file.path);
        const since = prior?.signature === signature ? prior.since : now;
        observed.set(file.path, { signature, since });
        if (file.signature[2] !== '0' && now - since < this.quiet) settling = true;
        return now - since >= this.quiet && file.signature[2] !== '0';
      });
      if (settled.length) {
        if (settled.length === directory.files.length) stable[game] = directory.files;
        else stable[game] = settled;
      }
    }
    const games = Object.assign(Object.create(null), Object.fromEntries(
      [...working].filter(([, directory]) => directory.files.length).map(([game, directory]) => [game, directory.files])));
    state.namespace = library.namespace;
    state.mount = mount;
    state.working = working;
    state.observed = observed;
    const revision = publicInventoryRevision(library.namespace, games);
    if (revision !== state.revision || Object.keys(games).some(game => state.games[game]?.directoryStamp !== games[game].directoryStamp)) {
      state.games = games;
    }
    state.revision = revision;
    const partial = !complete || [...directories].some(([game, directory]) => working.get(game) !== directory);
    state.status = partial ? 'partial' : 'healthy';
    state.stale = partial && Object.keys(games).length > 0;
    state.stable = partial ? EMPTY : stable;
    state.stableRevision = partial ? null : publicInventoryRevision(library.namespace, stable);
    state.settling = settling;
    if (settling) this.later(state, this.quiet + 20);
  }
}

module.exports = { LibraryInventory, directoryStamp };
