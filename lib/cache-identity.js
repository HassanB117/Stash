const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isPathInside, resolveCaptureFileAtRoot } = require('./validation');

const SCHEMA = 2;
const THUMB_WIDTHS = Object.freeze([320, 640]);
const DEFAULT_THUMB_WIDTH = 640;
const FORMATS = Object.freeze({ thumbnail: 'webp', preview: 'mp4', rendition: 'jpg' });

function normalizeThumbWidth(width) {
  const n = Number(width);
  return n === 320 ? 320 : DEFAULT_THUMB_WIDTH;
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function libraryIdentity(root) {
  const real = fs.realpathSync.native(root);
  const stat = fs.statSync(real, { bigint: true });
  return identityAt(root, real, stat);
}

async function libraryIdentityAsync(root) {
  const real = await fs.promises.realpath(root);
  const stat = await fs.promises.stat(real, { bigint: true });
  return identityAt(root, real, stat);
}

function identityAt(root, real, stat) {
  if (!stat.isDirectory()) throw new Error('Capture root is unavailable');
  return { real, namespace: digest([1, path.resolve(root), real, String(stat.dev), String(stat.ino)]) };
}

// Linux can expose the same directory under two unrelated bind-mount paths.
function mountLocation(real, mounts) {
  const decode = value => value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
  let best;
  for (const line of mounts.split('\n')) {
    const [id, , device, base, mount] = line.split(' ', 5);
    if (!mount) continue;
    const point = decode(mount);
    if ((!best || point.length >= best.point.length) && isPathInside(point, real)) {
      best = { id, point, device, location: path.join(decode(base), path.relative(point, real)) };
    }
  }
  if (!best) throw new Error('Cannot identify storage mount');
  return best;
}

function requireSeparateStorage(library, state) {
  const real = fs.realpathSync.native(state);
  const overlaps = (a, b) => isPathInside(a, b) || isPathInside(b, a);
  const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8');
  const src = mountLocation(library.real, mounts);
  const dest = mountLocation(real, mounts);
  if (overlaps(library.real, real) || (src.device === dest.device && overlaps(src.location, dest.location))) {
    throw new Error('Capture and state directories must be separate');
  }
}

function sourceSignature(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
}

function describeSource(library, relative, options) {
  const file = resolveCaptureFileAtRoot(relative, library.real, options);
  if (!file) return null;
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  return {
    namespace: library.namespace, relative: path.relative(library.real, file),
    signature: sourceSignature(stat),
  };
}

async function withPinnedSource(library, source, work) {
  const original = path.join(library.real, source.relative);
  const fd = fs.openSync(original, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const pinned = '/proc/' + process.pid + '/fd/' + fd;
    const signature = sourceSignature(fs.fstatSync(fd, { bigint: true }));
    if (fs.realpathSync.native(pinned) !== original || signature.join('/') !== source.signature.join('/')) {
      throw new Error('Capture changed before processing');
    }
    return await work(pinned);
  } finally { fs.closeSync(fd); }
}

function needsColorProbe(relative) {
  return /\.(avif|heic|heif|png)$/i.test(relative);
}

function recipeFor(category, settings = {}) {
  switch (category) {
    case 'thumbnail': {
      const width = normalizeThumbWidth(settings.width);
      return [`webp-w${width}-q85-smartframe`, settings.colorManaged ? 4 : settings.jpegXr ? 3 : 2];
    }
    case 'preview': {
      const hardware = settings.mode === 'hardware';
      return ['h264-480w-2s-24fps-smartframe-faststart', 2, hardware ? 'hardware' : 'software',
        hardware ? settings.device || 'auto' : null];
    }
    case 'rendition':
      return settings.companion
        ? ['jpeg-sdr-companion', 1, settings.companion.path, settings.companion.signature]
        : ['jpeg-sdr-full', 2];
    default: throw new Error('Unknown cache category');
  }
}

// Read-only fallback recipes so upgrading installations keep
// serving usable cached thumbnails and hover clips while replacements build.
function legacyEntriesFor(source, category, settings = {}) {
  const jpegXr = /\.jxr$/i.test(source.relative);
  if (category === 'thumbnail') {
    const recipe = ['jpeg-fit480-q4-seek1-fallback0', jpegXr ? 2 : 1];
    const key = digest([SCHEMA, category, source.namespace, source.relative, source.signature, recipe]);
    const entries = [{ key, category, source, recipe, ext: 'jpg' }];
    if (needsColorProbe(source.relative) && settings.width) {
      const previous = recipeFor(category, { width: settings.width });
      const previousKey = digest([SCHEMA, category, source.namespace, source.relative, source.signature, previous]);
      entries.unshift({ key: previousKey, category, source, recipe: previous, ext: 'webp', width: settings.width });
    }
    return entries;
  }
  if (category === 'preview') {
    const hardware = settings.mode === 'hardware';
    const recipe = ['h264-480w-2s-yuv420p-faststart', 1, hardware ? 'hardware' : 'software',
      hardware ? settings.device || 'auto' : null];
    const key = digest([SCHEMA, category, source.namespace, source.relative, source.signature, recipe]);
    return [{ key, category, source, recipe, ext: 'mp4' }];
  }
  return [];
}

function cacheEntry(source, category, settings = {}) {
  const width = category === 'thumbnail' ? normalizeThumbWidth(settings.width) : undefined;
  const recipe = recipeFor(category, { ...settings, width, jpegXr: /\.jxr$/i.test(source.relative),
    colorManaged: needsColorProbe(source.relative) });
  const key = digest([SCHEMA, category, source.namespace, source.relative, source.signature, recipe]);
  return width ? { key, category, source, recipe, width } : { key, category, source, recipe };
}

module.exports = {
  SCHEMA,
  FORMATS,
  THUMB_WIDTHS,
  DEFAULT_THUMB_WIDTH,
  normalizeThumbWidth,
  needsColorProbe,
  digest,
  libraryIdentity,
  libraryIdentityAsync,
  mountLocation,
  requireSeparateStorage,
  sourceSignature,
  withPinnedSource,
  describeSource,
  cacheEntry,
  legacyEntriesFor,
  recipeFor,
};
