const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { isPathInside, resolveCaptureFileAtRoot } = require('../lib/validation');
const { libraryIdentity } = require('../lib/cache-identity');
const { writeJsonFileSync } = require('../lib/state-files');

function readStateFile(file, type, fallback) {
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
  if (!stat.isFile()) throw new Error(`${path.basename(file)} must be a regular state file`);
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (type === 'array' ? !Array.isArray(value) : !value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path.basename(file)} has an unexpected format`);
  }
  return value;
}

function absolutePathDialect(value) {
  if (typeof value !== 'string' || value.includes('\0')) return null;
  if (/^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\/?\.][^\\/]*\\[^\\/]+/.test(value)) return path.win32;
  return path.posix.isAbsolute(value) ? path.posix : null;
}

function legacyRelativePath(value, dialect) {
  if (typeof value !== 'string' || value.includes('\0')) return null;
  const relative = dialect === path.win32 ? value.replace(/\\/g, '/') : value;
  if (relative.split('/').some(part => !part || part === '.' || part === '..')) return null;
  if (dialect === path.win32 && relative.includes(':')) return null;
  return relative;
}

function exactCapturePath(relative, root) {
  const realFile = relative && resolveCaptureFileAtRoot(relative, root);
  return realFile && path.relative(root, realFile) === relative ? realFile : null;
}

function relocateLibrary(stateDir, captures, { oldRealRoot, legacyCase, apply = false } = {}) {
  if (!path.isAbsolute(captures)) throw new Error('--captures must be an absolute Linux capture path');
  if (legacyCase !== undefined && !['sensitive', 'insensitive'].includes(legacyCase)) {
    throw new Error('--legacy-case must be sensitive or insensitive');
  }
  const stateRoot = fs.realpathSync.native(stateDir);
  const targetRoot = fs.realpathSync.native(captures);
  if (!fs.statSync(targetRoot).isDirectory()) throw new Error('--captures must point to a directory');
  if (isPathInside(targetRoot, stateRoot) || isPathInside(stateRoot, targetRoot)) {
    throw new Error('The capture and state directories must be separate');
  }
  fs.accessSync(targetRoot, fs.constants.R_OK | fs.constants.X_OK);

  const configPath = path.join(stateRoot, 'config.json');
  const sharesPath = path.join(stateRoot, 'shares.json');
  const favoritesPath = path.join(stateRoot, 'favorites.json');
  const config = readStateFile(configPath, 'object');
  const shares = readStateFile(sharesPath, 'object', {});
  const favorites = readStateFile(favoritesPath, 'array', []);
  const legacyRoot = oldRealRoot || config.capturesPath;
  const legacyDialect = absolutePathDialect(legacyRoot);
  const configuredDialect = absolutePathDialect(config.capturesPath);
  if (!configuredDialect || !legacyDialect || (config.capturesPath !== targetRoot && legacyDialect !== configuredDialect)) {
    throw new Error('The old configured root and any supplied --old-real-root must use valid, matching path syntax');
  }

  const result = { sharesRemapped: 0, sharesUnresolved: 0, favoritesNormalized: 0 };
  const now = Date.now();
  for (const [token, row] of Object.entries(shares)) {
    if (!/^[a-f\d]{64}$/i.test(token) || !Number.isFinite(row?.expires_at) || row.expires_at < now) continue;
    const relative = legacyRelativePath(row.file_path, legacyDialect);
    if (!row.abs_path) {
      if (relative && relative !== row.file_path && exactCapturePath(relative, targetRoot)) {
        shares[token] = { ...row, file_path: relative };
        result.sharesRemapped++;
      }
      continue;
    }
    const newFile = exactCapturePath(relative, targetRoot);
    if (newFile && row.root_real_path === targetRoot && row.abs_path === newFile) continue;

    if (!newFile || absolutePathDialect(row.root_real_path) !== legacyDialect ||
        legacyDialect.relative(legacyRoot, row.root_real_path) !== '' ||
        absolutePathDialect(row.abs_path) !== legacyDialect ||
        legacyDialect.relative(row.root_real_path, row.abs_path).split(legacyDialect.sep).join('/') !== relative) {
      result.sharesUnresolved++;
      continue;
    }

    shares[token] = { ...row, file_path: relative, abs_path: newFile, root_real_path: targetRoot };
    result.sharesRemapped++;
  }

  const nextFavorites = favorites.map(favorite => {
    if (legacyDialect !== path.win32 || typeof favorite !== 'string' || !favorite.includes('\\')) return favorite;
    const relative = legacyRelativePath(favorite, legacyDialect);
    if (!exactCapturePath(relative, targetRoot)) return favorite;
    result.favoritesNormalized++;
    return relative;
  });

  if (apply) {
    if (legacyCase) {
      const directory = fs.lstatSync(path.join(stateRoot, 'thumbs'), { bigint: true });
      if (!directory.isDirectory()) throw new Error('Expected a legacy thumbs directory');
      writeJsonFileSync(path.join(stateRoot, 'legacy-cache-origin.json'), {
        version: 1, namespace: libraryIdentity(targetRoot).namespace, legacyCase,
        directory: [directory.dev, directory.ino].map(String),
      });
    }
    // Write the root last so an interrupted run can use the old configuration
    // again. Already-remapped shares and favorites are harmless on retry.
    if (result.sharesRemapped) writeJsonFileSync(sharesPath, shares);
    if (result.favoritesNormalized) writeJsonFileSync(favoritesPath, nextFavorites);
    if (config.capturesPath !== targetRoot) {
      writeJsonFileSync(configPath, { ...config, capturesPath: targetRoot }, true);
    }
  }
  return result;
}

function main() {
  const { values } = parseArgs({ options: {
    captures: { type: 'string' },
    'old-real-root': { type: 'string' },
    'legacy-case': { type: 'string' },
    apply: { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  if (values.help || !values.captures) {
    console.log('Usage: node scripts/relocate-library.js --captures /new/captures [--old-real-root PATH] [--legacy-case sensitive|insensitive] [--apply]');
    console.log('Uses STASH_DATA_DIR. Stop Stash and back up its state before applying on the destination host.');
    if (!values.help) process.exitCode = 1;
    return;
  }
  const { DATA_DIR, assertSupportedHost } = require('../lib/runtime');
  assertSupportedHost();
  const result = relocateLibrary(DATA_DIR, values.captures, {
    oldRealRoot: values['old-real-root'], legacyCase: values['legacy-case'],
    apply: values.apply,
  });
  console.log(values.apply ? 'Library path updated.' : 'Preview only. Add --apply to update the library path.');
  console.log(`Shares remapped: ${result.sharesRemapped}. Unresolved shares: ${result.sharesUnresolved}. Favorites normalized: ${result.favoritesNormalized}.`);
}

if (require.main === module) {
  try { main(); }
  catch (err) { console.error(`Relocation failed: ${err.message}`); process.exitCode = 1; }
}

module.exports = { relocateLibrary };
