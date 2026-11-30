const express = require('express');
const session = require('express-session');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { MetadataCache, readMetadata } = require('./lib/media-metadata');
const { CaptureDateState, identity: dateIdentity } = require('./lib/capture-date-state');
const { normalizeZone, parseTimestamp, compareCaptures } = require('./lib/capture-dates');
const term = require('./term');
const {
  DATA_DIR,
  assertDirectoryWritable,
  assertSupportedHost,
  assertSupportedNodeVersion,
  ensurePrivateDirectory,
  getPlatformInfo,
} = require('./lib/runtime');
const { CaptureGroups } = require('./lib/capture-groups');
const { LibraryInventory, directoryStamp } = require('./lib/library-inventory');
const { getMetadataTaskStatus } = require('./lib/media-probe');
const { readJson } = require('./lib/cache-files');
const { libraryIdentity, requireSeparateStorage, withPinnedSource, describeSource, digest, FORMATS } = require('./lib/cache-identity');
const { writePrivateFileSync, writeJsonFileSync } = require('./lib/state-files');
const { pregenerate, setRenderMode, getRenderCapabilities, getHardwareDevice, getCache, getMediaWorkerStatus,
  lookup, lookupCompanionRendition, jpegXrStatus, maintainCache, migrateLegacy, migration, probeJpegXr, renderEngineStatus,
  setMediaWorkersPaused, retryFailedRenders, isRenderConcurrency, setRenderConcurrency, MAX_RENDER_WORKERS } = require('./thumbs');
const {
  ALLOWED_CAPTURE_EXTENSIONS: ALLOWED_EXT,
  VIDEO_EXTENSIONS: VIDEO_EXT,
  isPathInside,
  normalizeSiteUrl: normalizeSiteUrlValue,
  resolveSafeRelPath,
  resolveCaptureFileAtRoot,
  validatePassword: validatePasswordValue,
} = require('./lib/validation');

assertSupportedNodeVersion();
assertSupportedHost();

const app = express();
app.disable('x-powered-by');
const PORT = process.env.PORT || 7117;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;

function readPositiveIntEnv(name, fallback) {
  const raw = process.env[name];
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function readBooleanEnv(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const lower = String(raw).trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(lower)) return true;
  if (['0', 'false', 'off', 'no'].includes(lower)) return false;
  return fallback;
}

// Synchronous, uncached read of data/config.json. Used by startup helpers
// that need config values before loadConfig() is defined further down.
function readConfigFromDisk() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8')); }
  catch { return null; }
}

function envIsSet(name) {
  const raw = process.env[name];
  return raw !== undefined && raw !== '';
}

function readSessionCookieSecure() {
  const raw = process.env.SESSION_COOKIE_SECURE;
  if (raw !== undefined && raw !== '') {
    const lower = String(raw).trim().toLowerCase();
    if (lower === 'auto') return 'auto';
    if (['1', 'true', 'on', 'yes'].includes(lower)) return true;
    if (['0', 'false', 'off', 'no'].includes(lower)) return false;
    return process.env.NODE_ENV === 'production';
  }
  const cfg = readConfigFromDisk();
  if (cfg && cfg.cookieSecure !== undefined) {
    if (cfg.cookieSecure === 'auto') return 'auto';
    if (cfg.cookieSecure === true) return true;
    if (cfg.cookieSecure === false) return false;
  }
  return process.env.NODE_ENV === 'production';
}

function normalizeRenderMode(mode) {
  // Accept old config/API values from versions that used cpu/gpu names.
  return (mode === 'hardware' || mode === 'gpu') ? 'hardware' : 'software';
}

function normalizeHardwareDevice(device) {
  const value = typeof device === 'string' ? device.trim() : '';
  return value || 'auto';
}

function normalizeSiteUrl(siteUrl) {
  return normalizeSiteUrlValue(siteUrl, {
    allowInsecurePublicHttp: readBooleanEnv('ALLOW_INSECURE_SITE_URL', false),
  });
}

function publicHardwareTarget(target) {
  const label = target.deviceLabel ? `${target.label} - ${target.deviceLabel}` : target.label;
  return {
    id: target.id,
    name: target.name,
    label,
  };
}

function publicMediaTool(tool) {
  return {
    available: Boolean(tool && tool.available),
    error: tool && tool.error ? tool.error : '',
  };
}

function publicRenderCapabilities(caps, options = {}) {
  const result = {
    platform: caps && caps.platform ? caps.platform : getPlatformInfo(),
    mediaTools: {
      ffmpeg: publicMediaTool(caps && caps.mediaTools && caps.mediaTools.ffmpeg),
      ffprobe: publicMediaTool(caps && caps.mediaTools && caps.mediaTools.ffprobe),
    },
    available: (caps && caps.available ? caps.available : []).map(publicHardwareTarget),
    best: caps && caps.best ? publicHardwareTarget(caps.best) : null,
    recommendedMode: caps && caps.recommendedMode === 'hardware' ? 'hardware' : 'software',
  };
  if (options.current !== undefined) result.current = options.current;
  if (options.hardwareDevice !== undefined) result.hardwareDevice = options.hardwareDevice;
  if (options.error) result.error = options.error;
  return result;
}

function getTrustProxySetting() {
  const raw = process.env.TRUST_PROXY;
  if (raw !== undefined && raw !== '') {
    const lower = String(raw).trim().toLowerCase();
    if (['false', '0', 'off', 'no'].includes(lower)) return false;
    if (['true', 'on', 'yes'].includes(lower)) return true;
    if (['loopback', 'linklocal', 'uniquelocal'].includes(lower)) return lower;
    if (String(raw).includes(',')) {
      const values = String(raw).split(',').map(v => v.trim()).filter(Boolean);
      if (values.length > 0) return values;
    }
    const num = Number(raw);
    if (Number.isFinite(num)) return num;
    return false;
  }
  const cfg = readConfigFromDisk();
  if (cfg && cfg.trustProxy !== undefined) {
    if (cfg.trustProxy === true || cfg.trustProxy === false) return cfg.trustProxy;
    if (Number.isInteger(cfg.trustProxy) && cfg.trustProxy >= 0) return cfg.trustProxy;
  }
  return false;
}
const TRUST_PROXY_SETTING = getTrustProxySetting();
app.set('trust proxy', TRUST_PROXY_SETTING);
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const SHARES_FILE = path.join(DATA_DIR, 'shares.json');
const FAVORITES_FILE = path.join(DATA_DIR, 'favorites.json');
const SESSION_SECRET_FILE = path.join(DATA_DIR, 'session.secret');
const SESSION_DIR = path.join(DATA_DIR, 'sessions');
const SETUP_TOKEN_FILE = path.join(DATA_DIR, 'setup.token');
const SHARE_TOKEN_RE = /^[a-f0-9]{64}$/i;
const MAX_REL_PATH_LENGTH = readPositiveIntEnv('MAX_REL_PATH_LENGTH', 4096);
const MIN_PASSWORD_LENGTH = readPositiveIntEnv('MIN_PASSWORD_LENGTH', 8);
const MAX_PASSWORD_LENGTH = readPositiveIntEnv('MAX_PASSWORD_LENGTH', 1024);
const SESSION_MAX_AGE = readPositiveIntEnv('SESSION_MAX_AGE', 7 * 24 * 60 * 60 * 1000);
const REQUIRE_SETUP_TOKEN = readBooleanEnv('REQUIRE_SETUP_TOKEN', true);

const configuredRoot = readConfigFromDisk()?.capturesPath;
let initialLibrary;
if (configuredRoot) {
  try { initialLibrary = libraryIdentity(configuredRoot); }
  catch { /* An offline library must still allow login and settings changes. */ }
}
if (initialLibrary) requireSeparateStorage(initialLibrary, DATA_DIR);
assertDirectoryWritable(DATA_DIR);
getCache(); // Fence other writers before initializing session or configuration files.

const RECONCILE_INTERVAL = Math.max(1000, readPositiveIntEnv('CAPTURE_CACHE_TTL', 30000));
const FILE_META_CACHE_LIMIT = readPositiveIntEnv('FILE_META_CACHE_LIMIT', 500);
const PREGENERATE_THUMBS = readBooleanEnv('PREGENERATE_THUMBS', true);
const PREGENERATE_THUMBS_LIMIT = readPositiveIntEnv('PREGENERATE_THUMBS_LIMIT', Infinity);
const fileMetaCache = new MetadataCache(FILE_META_CACHE_LIMIT);

function safeCompareSecret(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string') return false;
  const suppliedBuf = Buffer.from(supplied);
  const expectedBuf = Buffer.from(expected);
  return suppliedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(suppliedBuf, expectedBuf);
}

function validatePassword(password, label = 'password') {
  return validatePasswordValue(password, label, {
    minLength: MIN_PASSWORD_LENGTH,
    maxLength: MAX_PASSWORD_LENGTH,
  });
}

class FileSessionStore extends session.Store {
  constructor(options) {
    super();
    this.dir = options.dir;
    this.ttlMs = options.ttlMs;
    ensurePrivateDirectory(this.dir);
    this.pruneTimer = setInterval(() => this.pruneExpired(), 60 * 60 * 1000);
    this.pruneTimer.unref();
  }

  sessionFile(sid) {
    const digest = crypto.createHash('sha256').update(String(sid)).digest('hex');
    return path.join(this.dir, `${digest}.json`);
  }

  getExpires(sess) {
    const cookieExpires = sess && sess.cookie && sess.cookie.expires;
    const expires = cookieExpires ? new Date(cookieExpires).getTime() : NaN;
    return Number.isFinite(expires) ? expires : Date.now() + this.ttlMs;
  }

  get(sid, cb) {
    fs.readFile(this.sessionFile(sid), 'utf8', (err, raw) => {
      if (err && err.code === 'ENOENT') return cb(null, null);
      if (err) return cb(err);
      try {
        const row = JSON.parse(raw);
        if (!row || !row.sess || !Number.isFinite(row.expires) || row.expires < Date.now()) {
          return this.destroy(sid, () => cb(null, null));
        }
        return cb(null, row.sess);
      } catch {
        return this.destroy(sid, () => cb(null, null));
      }
    });
  }

  set(sid, sess, cb) {
    try {
      writePrivateFileSync(this.sessionFile(sid), JSON.stringify({
        expires: this.getExpires(sess),
        sess,
      }));
      cb && cb(null);
    } catch (err) {
      cb && cb(err);
    }
  }

  destroy(sid, cb) {
    fs.unlink(this.sessionFile(sid), (err) => {
      if (err && err.code !== 'ENOENT') return cb && cb(err);
      return cb && cb(null);
    });
  }

  touch(sid, sess, cb) {
    this.set(sid, sess, cb);
  }

  pruneExpired() {
    fs.readdir(this.dir, (err, files) => {
      if (err) return;
      files.filter(file => file.endsWith('.json')).forEach((file) => {
        const filePath = path.join(this.dir, file);
        fs.readFile(filePath, 'utf8', (readErr, raw) => {
          if (readErr) return;
          try {
            const row = JSON.parse(raw);
            if (row && Number.isFinite(row.expires) && row.expires >= Date.now()) return;
          } catch {}
          fs.unlink(filePath, () => {});
        });
      });
    });
  }
}

// --- Config ---
let configCache = null;
let configCacheMtime = 0;
function loadConfig() {
  try {
    const mt = fs.statSync(CONFIG_FILE).mtimeMs;
    if (configCache && configCacheMtime === mt) return configCache;
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    configCache = parsed;
    configCacheMtime = mt;
    return parsed;
  } catch {
    configCache = null;
    configCacheMtime = 0;
    return null;
  }
}
function saveConfig(cfg) {
  writeJsonFileSync(CONFIG_FILE, cfg, true);
  configCache = cfg;
  try { configCacheMtime = fs.statSync(CONFIG_FILE).mtimeMs; } catch {}
}
function isConfigured() {
  const cfg = loadConfig();
  return cfg && cfg.username && cfg.passwordHash && cfg.capturesPath;
}

function getSessionSecret() {
  const cfg = loadConfig();
  if (cfg && cfg.sessionSecret) return cfg.sessionSecret;
  try {
    if (fs.existsSync(SESSION_SECRET_FILE)) {
      return fs.readFileSync(SESSION_SECRET_FILE, 'utf8').trim();
    }
    const secret = crypto.randomBytes(64).toString('hex');
    writePrivateFileSync(SESSION_SECRET_FILE, secret);
    return secret;
  } catch {
    return crypto.randomBytes(64).toString('hex');
  }
}

function getSetupToken() {
  if (!REQUIRE_SETUP_TOKEN || isConfigured()) return null;
  const envToken = typeof process.env.SETUP_TOKEN === 'string' ? process.env.SETUP_TOKEN.trim() : '';
  if (envToken) return envToken;
  try {
    if (fs.existsSync(SETUP_TOKEN_FILE)) {
      const existing = fs.readFileSync(SETUP_TOKEN_FILE, 'utf8').trim();
      if (existing) return existing;
    }
    const token = crypto.randomBytes(24).toString('hex');
    writePrivateFileSync(SETUP_TOKEN_FILE, token + '\n', { flag: 'wx' });
    return token;
  } catch {
    try {
      const existing = fs.readFileSync(SETUP_TOKEN_FILE, 'utf8').trim();
      if (existing) return existing;
    } catch {}
    return null;
  }
}

function clearGeneratedSetupToken() {
  if (process.env.SETUP_TOKEN) return;
  try { fs.unlinkSync(SETUP_TOKEN_FILE); } catch {}
}

function ensureSessionCsrfToken(req) {
  if (!req.session) return null;
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

function requireCsrf(req, res, next) {
  const supplied = req.get('x-csrf-token') || req.body?.csrfToken;
  const expected = ensureSessionCsrfToken(req);
  if (!supplied || !expected || supplied !== expected) {
    return res.status(403).json({ error: 'bad csrf token' });
  }
  next();
}

// --- Favorites ---
function loadFavorites() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FAVORITES_FILE, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    const cfg = loadConfig();
    if (!cfg || !cfg.capturesPath) return parsed.filter(v => typeof v === 'string');
    const capturesDir = path.resolve(cfg.capturesPath);
    return parsed
      .filter(v => typeof v === 'string' && v.trim())
      .map(v => {
        const full = sanitizeRelPath(v, cfg);
        if (!full) return v.replace(/\\/g, '/');
        return path.relative(capturesDir, full).split(path.sep).join('/');
      });
  }
  catch { return []; }
}
function saveFavorites(arr) { writeJsonFileSync(FAVORITES_FILE, arr); }

// --- Shares ---
function loadShares() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SHARES_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  }
  catch { return {}; }
}
function saveShares(s) { writeJsonFileSync(SHARES_FILE, s); }
function isShareToken(token) {
  return typeof token === 'string' && SHARE_TOKEN_RE.test(token);
}
function getShare(token) {
  if (!isShareToken(token)) return null;
  const row = loadShares()[token];
  if (!row || typeof row !== 'object') return null;
  if (typeof row.file_path !== 'string' || !Number.isFinite(row.expires_at)) return null;
  if (row.expires_at < Date.now()) return null;
  return row;
}
function addShare(token, filePath, absPath, expiresAt, cfg) {
  const shares = loadShares();
  let rootRealPath = '';
  try { rootRealPath = fs.realpathSync.native(path.resolve(cfg.capturesPath)); } catch {}
  shares[token] = {
    file_path: filePath,
    abs_path: absPath,
    root_real_path: rootRealPath,
    expires_at: expiresAt,
    created_at: Date.now(),
  };
  saveShares(shares);
}
const sharesCleanupTimer = setInterval(() => {
  if (!fs.existsSync(SHARES_FILE)) return;
  const shares = loadShares();
  const keys = Object.keys(shares);
  if (keys.length === 0) return;
  let changed = false;
  for (const t of keys) {
    const row = shares[t];
    if (!isShareToken(t) || !row || typeof row !== 'object' ||
        !Number.isFinite(row.expires_at) || row.expires_at < Date.now()) {
      delete shares[t];
      changed = true;
    }
  }
  if (changed) saveShares(shares);
}, 60 * 60 * 1000);
sharesCleanupTimer.unref();

// --- Middleware ---
// Helmet with CSP that allows our own scripts.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'none'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      mediaSrc: ["'self'"],
      connectSrc: ["'self'"],
    },
  },
  referrerPolicy: { policy: 'same-origin' },
  strictTransportSecurity: IS_PRODUCTION
    ? { maxAge: 15552000, includeSubDomains: true }
    : false,
  crossOriginEmbedderPolicy: false,
}));
app.use((_req, res, next) => {
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  next();
});

app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// HTML files are only served via explicit routes (which apply auth/redirects);
// block direct fetches like /index.html that would bypass the redirect logic.
app.use((req, res, next) => {
  if (/\.html$/i.test(req.path)) return res.status(404).send('not found');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));

app.get('/healthz', (_req, res) => {
  res.type('text/plain').send('ok');
});

app.use(session({
  name: 'stash.sid',
  store: new FileSessionStore({ dir: SESSION_DIR, ttlMs: SESSION_MAX_AGE }),
  secret: getSessionSecret(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: readSessionCookieSecure(),
    sameSite: 'lax',
    maxAge: SESSION_MAX_AGE,
  },
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const csrfLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 300,
  message: { error: 'Too many requests. Try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const setupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  message: { error: 'Too many setup attempts. Try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const mutationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  message: { error: 'Too many requests. Try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const shareLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  message: { error: 'Too many share requests. Try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

// Thumbnails/previews are the scroll hot path - auth-gated + 24 h client-cached,
// so the cap is high enough that a gallery scroll through thousands of tiles is fine.
const thumbLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 5000,
  message: { error: 'Too many thumbnail requests. Try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const fileMetaLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 2000,
  message: { error: 'Too many metadata requests. Try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const fileLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 1000,
  message: { error: 'Too many media requests. Try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

const publicShareLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 1000,
  message: { error: 'Too many share requests. Try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

// --- Helpers ---
function sanitizeRelPath(relPath, cfg) {
  cfg = cfg || loadConfig();
  return resolveSafeRelPath(relPath, cfg && cfg.capturesPath, {
    maxRelPathLength: MAX_REL_PATH_LENGTH,
  });
}

function resolveCaptureFile(relPath, cfg) {
  cfg = cfg || loadConfig();
  return resolveCaptureFileAtRoot(relPath, cfg?.capturesPath, {
    maxRelPathLength: MAX_REL_PATH_LENGTH,
  });
}

function canonicalCaptureRelPath(fullPath, cfg) {
  cfg = cfg || loadConfig();
  const capturesReal = fs.realpathSync.native(path.resolve(cfg.capturesPath));
  const fileReal = fs.realpathSync.native(fullPath);
  if (!isPathInside(capturesReal, fileReal)) return null;
  return path.relative(capturesReal, fileReal).split(path.sep).join('/');
}

function resolveSharedFile(row) {
  if (row.abs_path && typeof row.abs_path === 'string') {
    if (!path.isAbsolute(row.abs_path)) return null;
    const fullPath = row.abs_path;
    if (!ALLOWED_EXT.has(path.extname(fullPath).toLowerCase())) return null;
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) return null;
      const fileReal = fs.realpathSync.native(fullPath);
      if (row.root_real_path && typeof row.root_real_path === 'string') {
        if (!path.isAbsolute(row.root_real_path)) return null;
        const rootReal = fs.realpathSync.native(row.root_real_path);
        if (!isPathInside(rootReal, fileReal)) return null;
      } else if (fileReal !== resolveCaptureFile(row.file_path)) {
        return null;
      }
      return fileReal;
    } catch {
      return null;
    }
  }
  return resolveCaptureFile(row.file_path);
}

function requireAuth(req, res, next) {
  if (!isConfigured()) {
    if (req.path.startsWith('/api/')) return res.status(503).json({ error: 'setup required' });
    return res.redirect('/setup');
  }
  if (req.session.authed) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'unauthorized' });
  if (req.accepts('html')) return res.redirect('/login');
  return res.status(401).json({ error: 'unauthorized' });
}

function requireSetupNotDone(req, res, next) {
  if (isConfigured()) return res.status(403).json({ error: 'already configured' });
  next();
}

function requireSetupToken(req, res, next) {
  if (!REQUIRE_SETUP_TOKEN) return next();
  const expected = getSetupToken();
  const supplied = req.get('x-setup-token') || req.body?.setupToken || '';
  if (!expected || !safeCompareSecret(supplied, expected)) {
    return res.status(403).json({ error: 'setup token required' });
  }
  next();
}

function isTruthyFlag(value) {
  if (value === undefined || value === null) return false;
  return ['1', 'true', 'on', 'yes'].includes(String(value).trim().toLowerCase());
}

function shouldForceRefresh(req) {
  return isTruthyFlag(req.query.refresh) || isTruthyFlag(req.query.force);
}

function describeTrustProxy(value) {
  if (Array.isArray(value)) return value.join(', ');
  if (value === true) return 'enabled';
  if (value === false) return 'disabled';
  return String(value);
}

function describeCookieSecure(value) {
  if (value === true) return 'secure';
  if (value === 'auto') return 'auto';
  return 'off';
}

function printStartupBanner() {
  const configured = isConfigured();
  const url = `http://localhost:${PORT}`;
  const cfg = configured ? loadConfig() : null;
  const rows = [
    { key: 'url', value: url, tone: 'accent' },
    {
      key: 'state',
      value: configured
        ? term.badge('ONLINE', 'success')
        : term.badge('SETUP REQUIRED', 'warn'),
    },
  ];

  if (cfg) {
    const mode = normalizeRenderMode(cfg.renderMode);
    const device = normalizeHardwareDevice(cfg.hardwareDevice);
    rows.push(
      { key: 'render', value: mode === 'hardware' ? `hardware (${device})` : 'software' },
      { key: 'sharing', value: cfg.siteUrl ? cfg.siteUrl : 'public URL not set', tone: cfg.siteUrl ? 'accent' : 'warn' },
    );
  } else {
    rows.push({ key: 'next', value: 'open the URL and complete setup' });
  }

  if (!configured && REQUIRE_SETUP_TOKEN) {
    const setupToken = getSetupToken();
    if (setupToken) {
      rows.push(
        { key: 'token', value: setupToken, tone: 'accent' },
        { key: 'hint', value: 'enter this setup token in the first-run wizard' },
      );
    }
  }

  rows.push(
    { type: 'divider', label: 'security' },
    { key: 'setup', value: REQUIRE_SETUP_TOKEN ? 'token required' : 'token disabled', tone: REQUIRE_SETUP_TOKEN ? 'success' : 'warn' },
    { key: 'cookies', value: describeCookieSecure(readSessionCookieSecure()) },
    { key: 'proxy', value: describeTrustProxy(TRUST_PROXY_SETTING) },
    { key: 'public', value: 'use HTTPS before exposing outside your LAN' },
  );

  term.banner('STASH', rows, { subtitle: 'capture archive server' });
}

app.get('/api/csrf', csrfLimiter, (req, res) => {
  res.json({ csrfToken: ensureSessionCsrfToken(req) });
});

app.get('/api/version', csrfLimiter, (req, res) => {
  res.json({ version: APP_VERSION });
});

const inventory = new LibraryInventory({ interval: RECONCILE_INTERVAL, onUpdate: inventoryChanged });
const captureUrlRevisions = new WeakMap();

const captureGroups = new CaptureGroups(getCache().lock.path);
const groupFavoritesPath = path.join(getCache().lock.path, 'group-favorites.json');
const captureDates = new CaptureDateState(getCache().lock.path);
const datedViews = new Map();
let galleryCache;
function galleryProjection(snapshot, namespace, grouping) {
  const library = { namespace };
  const revision = captureGroups.revision;
  if (galleryCache?.snapshot === snapshot && galleryCache.namespace === library.namespace &&
      galleryCache.revision === revision && galleryCache.grouping === grouping) return galleryCache.value;
  const value = captureGroups.project(snapshot, library, grouping);
  galleryCache = { snapshot, namespace: library.namespace, revision, grouping, value };
  return value;
}

function sourceRevision(file, namespace) {
  if (captureUrlRevisions.has(file)) return captureUrlRevisions.get(file);
  const revision = digest([namespace, file.path, file.signature]);
  captureUrlRevisions.set(file, revision);
  return revision;
}

function captureView(state, cfg, gallery) {
  const { games: snapshot, namespace } = state;
  const zone = normalizeZone(cfg?.captureTimezone ?? '') || '';
  const grouping = gallery && cfg?.groupCaptures !== false;
  const pairRevision = grouping ? captureGroups.revision : 0;
  const key = JSON.stringify([state.revision, zone, grouping, pairRevision, captureDates.revision]);
  const cached = datedViews.get(Boolean(gallery));
  if (cached?.snapshot === snapshot && cached.key === key) return cached;
  const physicalOrGrouped = grouping ? galleryProjection(snapshot, namespace, true).games : snapshot;
  const games = captureDates.project(physicalOrGrouped, namespace, zone);
  const raw = new Map(Object.values(snapshot).flat().map(file => [file.path, file]));
  for (const files of Object.values(games)) {
    for (const item of files) {
      item.sourceRevision = sourceRevision(raw.get(item.path), namespace);
      for (const variant of Object.values(item.variants || {})) {
        variant.sourceRevision = sourceRevision(raw.get(variant.path), namespace);
      }
    }
  }
  const items = Object.entries(games).flatMap(([game, files]) => files.map(item => ({ ...item, game }))).sort(compareCaptures);
  const revision = digest([state.revision, zone, grouping, items]);
  let physicalTotal = 0;
  let maxMtime = 0;
  for (const files of Object.values(snapshot)) {
    physicalTotal += files.length;
    if (files.length && files[0].mtime > maxMtime) maxMtime = files[0].mtime;
  }
  const view = { snapshot, key, games, items, revision, grouping, physicalTotal, maxMtime };
  datedViews.set(Boolean(gallery), view);
  return view;
}

function queueCaptureDates(state = inventory.active) {
  if (state?.status !== 'healthy') return;
  const cfg = loadConfig();
  if (!cfg?.capturesPath || path.resolve(cfg.capturesPath) !== state.root) return;
  const zone = normalizeZone(cfg.captureTimezone ?? '') || '';
  const current = () => inventory.active === state && state.status === 'healthy' &&
    (normalizeZone(loadConfig()?.captureTimezone ?? '') || '') === zone;
  try {
    const work = captureDates.enrich(state.stable, libraryIdentity(state.root), zone, current);
    work?.catch(() => { /* Filename and filesystem dating remain available. */ });
  } catch { /* The source mount can go offline during a scan. */ }
}

function dateSourceFor(relative) {
  if (typeof relative !== 'string' || relative.length > MAX_REL_PATH_LENGTH) return null;
  const cfg = loadConfig();
  const library = libraryIdentity(cfg.capturesPath);
  const source = describeSource(library, relative);
  if (!source) return null;
  const file = { path: source.relative, signature: source.signature, mtime: Number(BigInt(source.signature[3])) / 1e6 };
  const zone = normalizeZone(cfg.captureTimezone ?? '') || '';
  return { library, file, zone, sourceId: dateIdentity(library.namespace, file) };
}

function dateDetails({ library, file, zone, sourceId }) {
  const { signature, ...date } = captureDates.describe(library.namespace, file, zone);
  return { ...date, sourceId, editingZone: zone || 'UTC' };
}

function currentCompanion(cfg, relative) {
  const dir = path.posix.dirname(relative);
  const state = inventory.active;
  const files = state?.games[dir];
  if (!files?.pairable || state.root !== path.resolve(cfg.capturesPath) || state.status !== 'healthy') return null;
  try {
    const library = libraryIdentity(cfg.capturesPath);
    if (directoryStamp(path.join(library.real, dir)) !== files.directoryStamp) return null;
    if (library.namespace !== state.namespace) return null;
    return captureGroups.match(state.games, library, relative);
  } catch { return null; }
}

function groupFavorites() {
  try {
    const values = readJson(groupFavoritesPath, 1048576);
    return Object.assign(Object.create(null), Object.fromEntries(Object.entries(values)
      .filter(([key, value]) => /^[a-f0-9]{64}$/.test(key) && typeof value === 'boolean')));
  } catch { return Object.create(null); }
}

function sharedJpegXrPaths(root) {
  const real = libraryIdentity(root).real;
  const paths = new Set();
  const now = Date.now();
  for (const [token, row] of Object.entries(loadShares())) {
    if (!isShareToken(token) || !(row?.expires_at >= now) ||
        typeof row.file_path !== 'string' || !/\.jxr$/i.test(row.file_path)) continue;
    if (row.abs_path) {
      if (row.root_real_path && row.root_real_path !== real) continue;
      if (!row.root_real_path && resolveCaptureFile(row.file_path, { capturesPath: root }) !== row.abs_path) continue;
    }
    paths.add(row.file_path);
  }
  return paths;
}

async function getInventory(force = false) {
  let root = loadConfig()?.capturesPath;
  while (root) {
    const state = await inventory.read(root, force);
    const configured = loadConfig()?.capturesPath;
    if (configured === root && inventory.active === state) {
      if (force && PREGENERATE_THUMBS && state.status === 'healthy') queueLibrary();
      return state;
    }
    root = configured;
  }
  return { games: {}, status: 'unavailable', stale: false, namespace: '', revision: '' };
}

function currentInventory(state, namespace = state.namespace, mount = state.mount) {
  return inventory.active === state && state.status === 'healthy' && state.namespace === namespace && state.mount === mount &&
    path.resolve(loadConfig()?.capturesPath || '') === state.root;
}

// Jobs only receive sources that held the same physical signature across two scans.
async function renderLibrary(state, { category, limit = PREGENERATE_THUMBS_LIMIT } = {}) {
  const snapshot = state.stable;
  const root = state.root;
  const namespace = state.namespace;
  const mount = state.mount;
  const currentRoot = () => currentInventory(state, namespace, mount);
  if (!currentRoot()) return false;
  const store = getCache();
  const generations = new Map(store.generations);
  const library = libraryIdentity(root);
  if (library.namespace !== namespace) return false;
  store.prepare(library);
  const grouping = loadConfig()?.groupCaptures !== false;
  const shared = sharedJpegXrPaths(root);
  const dates = captureDates.project(snapshot, namespace, normalizeZone(loadConfig()?.captureTimezone ?? '') || '');
  const physical = new Map(Object.values(snapshot).flat().map(file => [file.path, file.signature]));
  for (const files of Object.values(dates)) {
    for (const file of files) Object.defineProperty(file, 'signature', { value: physical.get(file.path) });
  }
  const render = (skip, selectCompanion) =>
    pregenerate(dates, root, { category, limit, generations, currentRoot, skip, selectCompanion });
  const sharedCompanion = relative => shared.has(relative) ? currentCompanion(loadConfig(), relative)?.png : null;
  let remaining;
  if (!category && grouping) {
    const initial = galleryProjection(snapshot, namespace, true);
    const verify = captureGroups.verify(snapshot, library, async file => {
      const existing = lookup(root, file.path, 'thumbnail');
      if (existing) return existing;
      await pregenerate({ candidate: [file] }, root, { category: 'thumbnail', generations, currentRoot });
      return lookup(root, file.path, 'thumbnail');
    }, () => currentRoot() && loadConfig()?.groupCaptures !== false);
    const skip = file => initial.pending.has(file.path) ||
      (initial.relationships.get(file.path)?.jxr.path === file.path && !shared.has(file.path));
    const [, moreInitial] = await Promise.all([verify, render(skip, sharedCompanion)]);
    if (!currentRoot()) return false;
    const checked = galleryProjection(snapshot, namespace, loadConfig()?.groupCaptures !== false);
    const morePairs = await render(file => !initial.pending.has(file.path) ||
      checked.pending.has(file.path) ||
      (checked.relationships.get(file.path)?.jxr.path === file.path && !shared.has(file.path)), sharedCompanion);
    remaining = moreInitial || morePairs;
  } else remaining = await render();
  if (!remaining) {
    await migration.refresh(store);
    await store.survey();
  }
  return remaining;
}

const renderQueue = new Map();
let rendering = false;
let maintenanceRequested = false;
let maintenanceActive = false;
let lastRenderPassAt = null;
const cleanup = { active: false, completed: 0, failed: 0, skipped: 0, lastFailedAt: null };
let lastRenderFailureAt = null;

function queueLibrary({ category, state = inventory.active } = {}) {
  if (!state) return;
  renderQueue.set(category || '', state);
  drainRenderQueue();
}

async function drainRenderQueue() {
  if (rendering) return;
  rendering = true;
  try {
    for (const [category, state] of renderQueue) {
      if (!currentInventory(state)) {
        if (inventory.active !== state) renderQueue.delete(category);
        continue;
      }
      if (category && state.settling) continue;
      if (!category && state.migratedNamespace !== state.namespace) continue;
      renderQueue.delete(category);
      try {
        const more = await renderLibrary(state, { category });
        if (!currentInventory(state)) continue;
        lastRenderPassAt = Date.now();
        if (more && !renderQueue.has(category)) {
          renderQueue.set(category, state);
        }
      } catch (err) {
        lastRenderFailureAt = Date.now();
        term.logWarn('render', err.message);
      }
    }
  } finally { rendering = false; }
}

function inventoryChanged(state) {
  if (state.status !== 'healthy') {
    maintenanceRequested = true;
    return;
  }
  if (state.migratedNamespace !== state.namespace) maintenanceRequested = true;
  queueCaptureDates(state);
  if (PREGENERATE_THUMBS) queueLibrary({ state });
  else drainRenderQueue();
  runMaintenance(state);
}

async function runMaintenance(state) {
  if (!maintenanceRequested || maintenanceActive || !currentInventory(state) || state.settling) return;
  maintenanceRequested = false;
  maintenanceActive = true;
  const { revision, namespace, mount } = state;
  const current = () => currentInventory(state, namespace, mount) && state.revision === revision;
  try {
    await migrateLegacy(state.root, current);
    if (current()) {
      state.migratedNamespace = namespace;
      drainRenderQueue();
      cleanup.active = true;
      const canClean = () => current() && inventory.matchesStorage(state);
      try {
        await maintainCache(state.root, canClean);
        if (canClean()) cleanup.completed++;
        else cleanup.skipped++;
      } catch (error) {
        cleanup.failed++;
        cleanup.lastFailedAt = Date.now();
        throw error;
      } finally { cleanup.active = false; }
    }
  } catch (err) { term.logWarn('cache', err.message); }
  finally {
    maintenanceActive = false;
    if (!current()) maintenanceRequested = true;
    if (maintenanceRequested && inventory.active) runMaintenance(inventory.active);
  }
}

async function renderSharedJpegXrs() {
  const cfg = loadConfig();
  const state = inventory.active;
  if (!state || !currentInventory(state)) return;
  const root = state.root;
  const paths = sharedJpegXrPaths(root);
  if (!paths.size) return;
  const { namespace, mount } = state;
  const currentRoot = () => currentInventory(state, namespace, mount);
  const projection = galleryProjection(state.stable, namespace, cfg.groupCaptures !== false);
  const shared = Object.values(state.stable).flat().filter(file => paths.has(file.path) &&
    (cfg.groupCaptures === false || !projection.pending.has(file.path)));
  await pregenerate({ shared }, root, {
    category: 'rendition', currentRoot, limit: PREGENERATE_THUMBS_LIMIT,
    selectCompanion: relative => currentCompanion(cfg, relative)?.png,
  });
}

function queueMaintenance() {
  const root = loadConfig()?.capturesPath;
  if (!root) return;
  maintenanceRequested = true;
  inventory.read(root, true).then(state => {
    if (!currentInventory(state)) return;
    queueCaptureDates(state);
    if (PREGENERATE_THUMBS) queueLibrary({ state });
    return runMaintenance(state);
  }).catch(err => term.logWarn('cache', err.message));
}

function libraryStatus(state) { return { status: state.status, stale: state.stale }; }

function setInventoryHeaders(res, state, revision) {
  return res.set({ 'Cache-Control': 'private, no-store', 'X-Capture-Revision': revision,
    'X-Library-Health': state.status, 'X-Library-Stale': String(state.stale) });
}

let dashboardCapabilities = null;
let dashboardProbe;

function refreshDashboardCapabilities() {
  if (dashboardProbe) return dashboardProbe;
  dashboardProbe = Promise.allSettled([getRenderCapabilities(), probeJpegXr(), probeJpegXr({ hdr: true })])
    .then(([encoders, sdr, hdr]) => {
      const caps = encoders.status === 'fulfilled' ? encoders.value : null;
      const tools = caps && Object.fromEntries(['ffmpeg', 'ffprobe'].map(name => {
        const tool = caps.mediaTools[name];
        const version = tool.version.match(/^\w+ version ([a-z\d][a-z\d.+_~:-]{0,95})(?:\s|$)/i)?.[1] || null;
        if (!tool.available && dashboardCapabilities?.tools?.[name]?.available !== false) {
          term.logWarn('runtime', tool.error || `${name} is unavailable`);
        }
        return [name, { available: tool.available, version }];
      }));
      dashboardCapabilities = {
        tools,
        hardware: caps ? [...new Set(caps.available.map(target => target.name))] : null,
        jpegXr: { sdr: sdr.status === 'fulfilled' ? sdr.value : null, hdr: hdr.status === 'fulfilled' ? hdr.value : null },
      };
    }).finally(() => { dashboardProbe = null; });
  return dashboardProbe;
}

function dashboardStatus(state) {
  const { recentErrors: mediaErrors, ...mediaWorkers } = getMediaWorkerStatus();
  const metadata = getMetadataTaskStatus();
  const recentErrors = [...mediaErrors, ...metadata.recentErrors];
  for (const [kind, at, message] of [
    ['scan', state?.scans.lastFailedAt, 'The capture library was unavailable during the scan.'],
    ['cleanup', cleanup.lastFailedAt, 'Cache maintenance failed. See the Stash server log for details.'],
    ['render', lastRenderFailureAt, 'The render pass failed. See the Stash server log for details.'],
    ['migration', migration.lastFailedAt, 'A legacy entry failed migration. See the migration counts and server log.'],
  ]) if (at) recentErrors.push({ kind, at, message });
  return {
    scan: {
      active: Boolean(state?.flight), pending: Boolean(state?.timer || state?.pending),
      status: state?.initialized ? state.status : 'waiting', stale: state?.stale ?? false,
      ...state?.scans,
    },
    mediaWorkers,
    metadata: { ...metadata.kinds.metadata, active: metadata.active, pending: metadata.pending, workerLimit: metadata.workerLimit },
    cleanup: { ...cleanup, pending: !cleanup.active && (maintenanceActive || maintenanceRequested) },
    diagnostics: { capabilities: dashboardCapabilities, engines: renderEngineStatus(), lastRenderPassAt,
      recentErrors: recentErrors.sort((a, b) => b.at - a.at).slice(0, 12) },
    maxWorkers: MAX_RENDER_WORKERS,
  };
}

app.get('/api/cache', requireAuth, fileMetaLimiter, (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const snapshot = getCache().stats;
  const tasks = dashboardStatus(inventory.active);
  if (!snapshot) return res.status(202).json({ pending: true, migration: migration.status, tasks });
  res.json({ ...snapshot.value, measuredAt: snapshot.at, migration: migration.status, tasks });
});

app.post('/api/tasks/:action', requireAuth, mutationLimiter, requireCsrf, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { action } = req.params;
  try {
    switch (action) {
      case 'pause':
      case 'resume':
        setMediaWorkersPaused(action === 'pause');
        return res.json({ paused: action === 'pause' });
      case 'retry':
        return res.json({ scheduled: retryFailedRenders() });
      case 'concurrency': {
        const workers = req.body?.workers;
        if (!isRenderConcurrency(workers)) return res.status(400).json({ error: `Enter a whole number between 1 and ${MAX_RENDER_WORKERS}.` });
        saveConfig({ ...loadConfig(), renderConcurrency: workers });
        setRenderConcurrency(workers);
        return res.json({ workerLimit: workers });
      }
      case 'rescan': {
        const state = await getInventory(true);
        if (state.status === 'unavailable') return res.status(503).json({ error: 'The capture library is unavailable.' });
        return res.json({ status: state.status });
      }
      default:
        return res.status(400).json({ error: 'Unknown task operation.' });
    }
  } catch {
    return res.status(503).json({ error: 'The task operation could not be completed.' });
  }
});

app.post('/api/cache/:category/:action', requireAuth, mutationLimiter, requireCsrf, async (req, res) => {
  const { category, action } = req.params;
  if (!Object.hasOwn(FORMATS, category) || !['clear', 'rebuild'].includes(action)) {
    return res.status(400).json({ error: 'Unknown cache operation' });
  }
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'Confirmation required' });
  try {
    const root = loadConfig().capturesPath;
    const store = getCache();
    store.prepare(libraryIdentity(root));
    const { removed, generation } = await store.clear(category);
    await store.survey();
    const scheduled = action === 'rebuild' &&
      store.generation(category) === generation && loadConfig().capturesPath === root;
    if (scheduled) queueLibrary({ category });
    res.json({ removed, scheduled });
  } catch { res.status(503).json({ error: 'Cache or library unavailable' }); }
});

// --- Routes ---

app.get('/', (req, res) => {
  if (!isConfigured()) return res.redirect('/setup');
  if (!req.session.authed) return res.redirect('/login');
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/setup', (req, res) => {
  if (isConfigured()) return res.redirect('/login');
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'setup.html'));
});

app.post('/api/setup/render-capabilities', setupLimiter, requireSetupNotDone, requireSetupToken, requireCsrf, async (req, res) => {
  try {
    const caps = await getRenderCapabilities();
    return res.json(publicRenderCapabilities(caps));
  } catch (err) {
    return res.json(publicRenderCapabilities(null, {
      error: err && err.message ? err.message : 'render capability probe failed',
    }));
  }
});

app.post('/api/setup/check-path', setupLimiter, requireSetupNotDone, requireSetupToken, requireCsrf, (req, res) => {
  const { path: folderPath } = req.body;
  if (!folderPath || typeof folderPath !== 'string') {
    return res.status(400).json({ ok: false, error: 'no path provided' });
  }
  try {
    const resolved = path.resolve(folderPath);
    if (!fs.existsSync(resolved)) return res.json({ ok: false, error: 'folder does not exist' });
    if (!fs.statSync(resolved).isDirectory()) return res.json({ ok: false, error: 'that path is not a folder' });
    fs.readdirSync(resolved);
    return res.json({ ok: true, resolved });
  } catch {
    return res.json({ ok: false, error: 'cannot access folder (permissions?)' });
  }
});

app.post('/api/setup/complete', setupLimiter, requireSetupNotDone, requireSetupToken, requireCsrf, async (req, res) => {
  const { username, password, capturesPath, renderMode, hardwareDevice } = req.body;
  if (!username || !password || !capturesPath) return res.status(400).json({ error: 'all fields required' });
  const mode = normalizeRenderMode(renderMode);
  const device = normalizeHardwareDevice(hardwareDevice);
  if (typeof username !== 'string' || username.length < 2 || username.length > 32) {
    return res.status(400).json({ error: 'username must be 2-32 characters' });
  }
  const passwordError = validatePassword(password);
  if (passwordError) return res.status(400).json({ error: passwordError });
  try {
    const resolved = path.resolve(capturesPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return res.status(400).json({ error: 'captures folder does not exist' });
    }
  } catch {
    return res.status(400).json({ error: 'cannot access captures folder' });
  }

  try { requireSeparateStorage(libraryIdentity(capturesPath), DATA_DIR); }
  catch { return res.status(400).json({ error: 'Capture and state directories must be separate' }); }
  const passwordHash = await bcrypt.hash(password, 12);
  const sessionSecret = getSessionSecret();
  // Re-check after the async bcrypt: another concurrent setup request may have completed
  // while we were hashing. Use the wx flag for a defensive atomic-create.
  if (isConfigured()) return res.status(409).json({ error: 'already configured' });
  const cfg = {
    username: username.trim(),
    passwordHash,
    capturesPath: path.resolve(capturesPath),
    sessionSecret,
    renderMode: mode,
    hardwareDevice: device,
    createdAt: Date.now(),
  };
  try {
    writePrivateFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { flag: 'wx' });
  } catch (e) {
    if (e && e.code === 'EEXIST') return res.status(409).json({ error: 'already configured' });
    return res.status(500).json({ error: 'failed to save config' });
  }
  clearGeneratedSetupToken();
  configCache = cfg;
  try { configCacheMtime = fs.statSync(CONFIG_FILE).mtimeMs; } catch {}
  inventory.close();
  setRenderMode(mode, device);
  refreshDashboardCapabilities().catch(err => term.logWarn('runtime', err.message));
  res.json({ ok: true });
  queueMaintenance();
});

app.get('/login', (req, res) => {
  if (!isConfigured()) return res.redirect('/setup');
  if (req.session.authed) return res.redirect('/');
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.post('/login', loginLimiter, requireCsrf, async (req, res) => {
  if (!isConfigured()) return res.status(400).json({ error: 'setup not complete' });
  const cfg = loadConfig();
  const { username, password } = req.body;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'missing fields' });
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({ error: 'password is too long' });
  }
  if (!cfg.passwordHash || typeof cfg.passwordHash !== 'string') {
    return res.status(500).json({ error: 'config corrupted' });
  }
  const userOk = username === cfg.username;
  const passOk = await bcrypt.compare(password, cfg.passwordHash);
  if (!userOk || !passOk) return res.status(401).json({ error: 'wrong username or password' });
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'login failed' });
    req.session.authed = true;
    ensureSessionCsrfToken(req);
    req.session.save((saveErr) => {
      if (saveErr) return res.status(500).json({ error: 'login failed' });
      res.json({ ok: true });
    });
  });
});

app.post('/logout', requireCsrf, (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/captures', requireAuth, (req, res, next) => {
  if (shouldForceRefresh(req)) return mutationLimiter(req, res, next);
  next();
}, async (req, res) => {
  try {
    const state = await getInventory(shouldForceRefresh(req));
    const cfg = loadConfig();
    const view = captureView(state, cfg, req.query.view === 'gallery');
    setInventoryHeaders(res, state, view.revision).json(view.games);
  } catch { res.status(500).json({ error: 'scan failed' }); }
});

app.get('/api/captures/recent', requireAuth, (req, res, next) => {
  if (shouldForceRefresh(req)) return mutationLimiter(req, res, next);
  next();
}, async (req, res) => {
  let state;
  try { state = await getInventory(shouldForceRefresh(req)); }
  catch { return res.status(500).json({ error: 'scan failed' }); }
  const gallery = req.query.view === 'gallery';
  const view = captureView(state, loadConfig(), gallery);
  setInventoryHeaders(res, state, view.revision);
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 120));
  if (offset > 0 && typeof req.query.revision === 'string' && req.query.revision !== view.revision) {
    return res.status(409).json({ error: 'Capture ordering changed', revision: view.revision });
  }
  res.json({ total: view.items.length, items: view.items.slice(offset, offset + limit), revision: view.revision, library: libraryStatus(state),
    ...(gallery && { physicalTotal: view.physicalTotal, groupingVersion: view.revision }) });
});

app.get('/api/captures/version', requireAuth, async (req, res) => {
  let state;
  try { state = await getInventory(shouldForceRefresh(req)); }
  catch { return res.status(500).json({ error: 'scan failed' }); }
  const gallery = req.query.view === 'gallery';
  const view = captureView(state, loadConfig(), gallery);
  setInventoryHeaders(res, state, view.revision);
  res.json({ total: view.items.length, games: Object.keys(view.games).length, maxMtime: view.maxMtime,
    revision: view.revision, library: libraryStatus(state),
    ...(gallery && { physicalTotal: view.physicalTotal, grouping: view.grouping, pairRevision: captureGroups.revision }) });
});

app.get('/api/config', requireAuth, (req, res) => {
  const cfg = loadConfig();
  const trustProxySaved = cfg && cfg.trustProxy !== undefined ? cfg.trustProxy : false;
  const cookieSecureSaved = cfg && cfg.cookieSecure !== undefined ? cfg.cookieSecure : 'auto';
  res.json({
    username: cfg.username,
    capturesPath: cfg.capturesPath,
    siteUrl: cfg.siteUrl || '',
    renderMode: normalizeRenderMode(cfg.renderMode),
    groupCaptures: cfg.groupCaptures !== false,
    captureTimezone: normalizeZone(cfg.captureTimezone ?? '') || '',
    hardwareDevice: normalizeHardwareDevice(cfg.hardwareDevice),
    trustProxy: trustProxySaved,
    cookieSecure: cookieSecureSaved,
    trustProxyManagedByEnv: envIsSet('TRUST_PROXY'),
    cookieSecureManagedByEnv: envIsSet('SESSION_COOKIE_SECURE'),
  });
});

app.post('/api/config/capture-timezone', requireAuth, mutationLimiter, requireCsrf, (req, res) => {
  const captureTimezone = normalizeZone(req.body?.zone);
  if (captureTimezone === undefined) return res.status(400).json({ error: 'Enter an IANA timezone such as Europe/Paris, or leave it blank.' });
  const cfg = loadConfig();
  saveConfig({ ...cfg, captureTimezone });
  res.json({ captureTimezone });
  queueCaptureDates();
});

app.get('/api/capture-date', requireAuth, fileMetaLimiter, (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const source = dateSourceFor(req.query.path);
    if (source) return res.json(dateDetails(source));
  } catch {}
  return res.status(404).json({ error: 'Capture unavailable' });
});

app.post('/api/capture-date', requireAuth, mutationLimiter, requireCsrf, (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { filePath, sourceId, value } = req.body || {};
  if (typeof filePath !== 'string' || typeof sourceId !== 'string' || (value !== null && typeof value !== 'string')) {
    return res.status(400).json({ error: 'Capture and date required' });
  }
  let source;
  try { source = dateSourceFor(filePath); } catch {}
  if (!source) return res.status(404).json({ error: 'Capture unavailable' });
  if (source.sourceId !== sourceId) return res.status(409).json({ error: 'The original changed. Reopen the date editor.' });
  const choice = value === null ? null : parseTimestamp(value, source.zone || 'UTC');
  if (choice && choice.status !== 'valid') {
    const error = choice.status === 'ambiguous' ? 'This local time occurs twice. Add an explicit UTC offset.' :
      choice.status === 'nonexistent' ? 'This local time falls inside a clock change. Choose a valid time or add an explicit offset.' :
      'Enter a valid capture date with a year of 1970 or later and no more than 48 hours in the future.';
    return res.status(400).json({ error });
  }
  try { captureDates.update(source.library.namespace, source.file, choice); }
  catch { return res.status(503).json({ error: 'Capture date state is unavailable' }); }
  return res.json(dateDetails(source));
});

app.post('/api/config/grouping', requireAuth, mutationLimiter, requireCsrf, (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Expected a grouping setting' });
  const cfg = loadConfig();
  cfg.groupCaptures = req.body.enabled;
  saveConfig(cfg);
  res.json({ enabled: cfg.groupCaptures });
});

app.get('/api/render-capabilities', requireAuth, async (req, res) => {
  const cfg = loadConfig();
  try {
    const caps = await getRenderCapabilities();
    res.json(publicRenderCapabilities(caps, {
      current: normalizeRenderMode(cfg.renderMode),
      hardwareDevice: normalizeHardwareDevice(cfg.hardwareDevice || getHardwareDevice()),
    }));
  } catch {
    res.status(500).json({ error: 'probe failed' });
  }
});

app.post('/api/config/render-mode', requireAuth, mutationLimiter, requireCsrf, async (req, res) => {
  const requestedMode = req.body.mode;
  if (!['software', 'hardware', 'cpu', 'gpu'].includes(requestedMode)) {
    return res.status(400).json({ error: 'mode must be software or hardware' });
  }
  const mode = normalizeRenderMode(requestedMode);
  const hardwareDevice = normalizeHardwareDevice(req.body.hardwareDevice);
  const cfg = loadConfig();
  const changed = normalizeRenderMode(cfg.renderMode) !== mode ||
    normalizeHardwareDevice(cfg.hardwareDevice) !== hardwareDevice;
  cfg.renderMode = mode;
  cfg.hardwareDevice = hardwareDevice;
  saveConfig(cfg);
  setRenderMode(mode, hardwareDevice);
  refreshDashboardCapabilities().catch(err => term.logWarn('runtime', err.message));
  term.logInfo('render', `${term.badge('MODE', 'accent')} ${mode} (${hardwareDevice})`);
  res.json({ ok: true, mode, hardwareDevice, rerendering: changed });
  if (changed) queueLibrary({ category: 'preview' });
});

app.post('/api/config/path', requireAuth, mutationLimiter, requireCsrf, (req, res) => {
  const { capturesPath } = req.body;
  if (!capturesPath || typeof capturesPath !== 'string') return res.status(400).json({ error: 'no path' });
  try {
    const resolved = path.resolve(capturesPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return res.status(400).json({ error: 'folder does not exist' });
    }
    const cfg = loadConfig();
    requireSeparateStorage(libraryIdentity(resolved), DATA_DIR);
    cfg.capturesPath = resolved;
    saveConfig(cfg);
    inventory.close();
    res.json({ ok: true, capturesPath: resolved });
    queueMaintenance();
  } catch {
    res.status(400).json({ error: 'cannot access folder' });
  }
});

app.post('/api/config/url', requireAuth, mutationLimiter, requireCsrf, (req, res) => {
  const normalized = normalizeSiteUrl(req.body.siteUrl);
  if (!normalized.ok) return res.status(400).json({ error: normalized.error });
  const cfg = loadConfig();
  cfg.siteUrl = normalized.value;
  saveConfig(cfg);
  res.json({ ok: true, siteUrl: normalized.value });
});

app.post('/api/config/password', requireAuth, mutationLimiter, requireCsrf, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const cfg = loadConfig();
  const current = typeof currentPassword === 'string' ? currentPassword : '';
  if (current.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({ error: 'current password is too long' });
  }
  if (!await bcrypt.compare(current, cfg.passwordHash)) {
    return res.status(401).json({ error: 'current password wrong' });
  }
  const passwordError = validatePassword(newPassword, 'new password');
  if (passwordError) return res.status(400).json({ error: passwordError });
  cfg.passwordHash = await bcrypt.hash(newPassword, 12);
  saveConfig(cfg);
  res.json({ ok: true });
});

// Trust proxy + cookie secure live in config.json but env vars override them.
// Both require a server restart to take effect (cookie.secure is captured by
// the session middleware at construction; trust proxy is set once on app).
app.post('/api/config/security', requireAuth, mutationLimiter, requireCsrf, (req, res) => {
  const { trustProxy, cookieSecure } = req.body || {};
  const tpEnv = envIsSet('TRUST_PROXY');
  const csEnv = envIsSet('SESSION_COOKIE_SECURE');
  let tpVal;
  let csVal;

  if (trustProxy !== undefined && !tpEnv) {
    if (trustProxy === true || trustProxy === false) {
      tpVal = trustProxy;
    } else if (Number.isInteger(trustProxy) && trustProxy >= 0 && trustProxy <= 9) {
      tpVal = trustProxy;
    } else {
      return res.status(400).json({ error: 'trustProxy must be true, false, or an integer 0–9' });
    }
  }

  if (cookieSecure !== undefined && !csEnv) {
    if (cookieSecure === true || cookieSecure === false || cookieSecure === 'auto') {
      csVal = cookieSecure;
    } else {
      return res.status(400).json({ error: 'cookieSecure must be true, false, or "auto"' });
    }
  }

  const cfg = loadConfig() || {};
  if (tpVal !== undefined) cfg.trustProxy = tpVal;
  if (csVal !== undefined) cfg.cookieSecure = csVal;
  saveConfig(cfg);
  res.json({ ok: true, restartRequired: true });
});

app.get('/api/favorites', requireAuth, (req, res) => {
  const files = loadFavorites();
  res.json(req.query.view === 'gallery' ? { files, groups: groupFavorites() } : files);
});

app.post('/api/favorites/toggle', requireAuth, mutationLimiter, requireCsrf, (req, res) => {
  const { filePath } = req.body;
  if (!filePath || typeof filePath !== 'string') return res.status(400).json({ error: 'bad request' });
  const fullPath = resolveCaptureFile(filePath);
  if (!fullPath) return res.status(400).json({ error: 'invalid path' });
  const cfg = loadConfig();
  const canonical = canonicalCaptureRelPath(fullPath, cfg);
  if (!canonical) return res.status(400).json({ error: 'invalid path' });
  const favs = loadFavorites();
  if (req.body.groupId !== undefined) {
    const pair = cfg.groupCaptures !== false && currentCompanion(cfg, canonical);
    if (!pair || req.body.groupId !== pair.id) return res.status(409).json({ error: 'Capture grouping changed' });
    const groups = groupFavorites();
    const starred = !(groups[pair.id] ?? (favs.includes(pair.png.path) || favs.includes(pair.jxr.path)));
    groups[pair.id] = starred;
    const keys = Object.keys(groups);
    if (keys.length > 10000) return res.status(507).json({ error: 'Grouped favorites storage limit reached' });
    writeJsonFileSync(groupFavoritesPath, groups);
    return res.json({ starred });
  }
  const idx = favs.indexOf(canonical);
  const starred = idx === -1;
  if (starred) favs.push(canonical);
  else favs.splice(idx, 1);
  saveFavorites(favs);
  res.json({ starred });
});

app.get('/api/file-meta', requireAuth, fileMetaLimiter, async (req, res) => {
  const relative = req.query.path;
  res.set('Cache-Control', 'private, no-store');
  if (typeof relative !== 'string' || !relative) return res.status(400).json({ error: 'no path' });
  try {
    const cfg = loadConfig();
    if (!resolveCaptureFile(relative, cfg)) return res.status(404).json({ error: 'not found' });
    const library = libraryIdentity(cfg.capturesPath);
    const source = describeSource(library, relative);
    if (!source) return res.status(404).json({ error: 'not found' });
    const key = digest([source.namespace, source.relative, source.signature]);
    const video = VIDEO_EXT.has(path.extname(source.relative).toLowerCase());
    const measured = await fileMetaCache.read(key,
      () => withPinnedSource(library, source, file => readMetadata(file, source.relative, video)));
    const active = loadConfig();
    const activeLibrary = libraryIdentity(active.capturesPath);
    const live = describeSource(activeLibrary, relative);
    if (!live || digest([live.namespace, live.relative, live.signature]) !== key) {
      return res.status(404).json({ error: 'not found' });
    }
    const bytes = Number(source.signature[2]);
    const size = bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';
    const details = dateDetails(dateSourceFor(relative));
    const pair = currentCompanion(active, source.relative);
    const meta = {
      ...measured, size, bytes, filename: path.basename(source.relative), type: video ? 'video' : 'image',
      sourceRevision: key, metadataAvailable: Boolean(measured),
      capturedAt: details.capturedAt, dateSource: details.dateSource, dateZone: details.dateZone,
      ...(pair && { variants: [pair.png, pair.jxr].map(file => ({ name: file.name, path: file.path })) }),
    };
    if (!video && measured?.width && measured?.height) meta.dimensions = measured.width + 'x' + measured.height;
    if (measured?.durationSeconds) {
      const seconds = Math.floor(measured.durationSeconds);
      meta.duration = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    }
    res.json(meta);
  } catch { res.status(404).json({ error: 'not found' }); }
});

app.get('/files/*', requireAuth, fileLimiter, (req, res) => {
  const fullPath = resolveCaptureFile(req.params[0]);
  if (!fullPath) return res.status(404).send('not found');
  res.set('Cache-Control', 'private, max-age=3600');
  if (path.extname(fullPath).toLowerCase() === '.jxr') {
    res.set('Content-Type', 'image/vnd.ms-photo');
  }
  res.sendFile(fullPath);
});

function sendDerivative(res, next, file, category, privateView) {
  if (privateView) {
    res.set('Cache-Control', 'private, no-cache');
    res.set('ETag', file.etag);
  }
  res.type(FORMATS[category]);
  res.sendFile(file.path, { cacheControl: false, lastModified: false, etag: false }, err => {
    file.close();
    if (err && !res.headersSent) res.status(404).end();
    else if (err) next(err);
  });
}

async function sendJpegXrRendition(res, next, root, relative, privateView) {
  try {
    const file = lookup(root, relative, 'rendition', { exact: !privateView });
    if (file) return sendDerivative(res, next, file, 'rendition', privateView);
    const cfg = loadConfig();
    const pair = cfg?.capturesPath === root && currentCompanion(cfg, relative);
    if (pair?.jxr.path === relative) {
      if (privateView) {
        const library = libraryIdentity(root);
        const source = { relative: pair.png.path, signature: pair.png.signature };
        res.type('png');
        return await withPinnedSource(library, source, png => new Promise(resolve => {
          res.sendFile(png, { cacheControl: false, lastModified: false, etag: false }, err => {
            if (err && !res.headersSent) res.status(404).end();
            else if (err) next(err);
            resolve();
          });
        }));
      }
      const shared = lookupCompanionRendition(root, pair);
      if (shared) return sendDerivative(res, next, shared, 'rendition', false);
    }
    const state = jpegXrStatus(root, relative);
    return res.status(state === 'pending' ? 202 : state === 'missing' ? 404 : 422).json({ state });
  } catch { return res.status(404).type('json').json({ state: 'missing' }); }
}

app.get('/rendition/*', requireAuth, thumbLimiter, (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const relative = req.params[0];
  const fullPath = resolveCaptureFile(relative);
  if (!fullPath || path.extname(fullPath).toLowerCase() !== '.jxr') return res.status(404).json({ state: 'missing' });
  return sendJpegXrRendition(res, next, loadConfig().capturesPath, relative, true);
});

// Source authorization and revision checks run even for conditional requests.
for (const [route, category] of [['/thumb/*', 'thumbnail'], ['/preview/*', 'preview']]) {
  app.get(route, requireAuth, thumbLimiter, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const cfg = loadConfig();
    const relative = req.params[0]; // Express already decoded the wildcard once.
    let file;
    try {
      if (!resolveCaptureFile(relative, cfg)) return res.status(404).end();
      file = lookup(cfg.capturesPath, relative, category);
    } catch { return res.status(404).end(); }
    if (!file) return res.status(404).end();
    sendDerivative(res, next, file, category, true);
  });
}

app.post('/api/share', requireAuth, shareLimiter, requireCsrf, (req, res) => {
  const { filePath } = req.body;
  if (!filePath || typeof filePath !== 'string') return res.status(400).json({ error: 'bad request' });
  const fullPath = resolveCaptureFile(filePath);
  if (!fullPath) return res.status(404).json({ error: 'file not found' });
  const cfg = loadConfig();
  const canonical = canonicalCaptureRelPath(fullPath, cfg);
  if (!canonical) return res.status(400).json({ error: 'invalid path' });
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  addShare(token, canonical, fullPath, expiresAt, cfg);
  const relUrl = `/s/${token}`;
  res.json({ token, url: cfg.siteUrl ? `${cfg.siteUrl}${relUrl}` : relUrl, expiresAt });
});

app.get('/s/:token', publicShareLimiter, (req, res) => {
  const row = getShare(req.params.token);
  res.set('Cache-Control', 'no-store');
  if (!row) return res.status(404).sendFile(path.join(__dirname, 'public', 'expired.html'));
  res.sendFile(path.join(__dirname, 'public', 'share.html'));
});

app.get('/s/:token/file', publicShareLimiter, (req, res) => {
  const row = getShare(req.params.token);
  if (!row) return res.status(404).send('expired');
  const fullPath = resolveSharedFile(row);
  if (!fullPath) return res.status(404).send('not found');
  res.set('Cache-Control', 'private, no-store');
  if (path.extname(fullPath).toLowerCase() === '.jxr') {
    res.set('Content-Type', 'image/vnd.ms-photo');
  }
  res.sendFile(fullPath);
});

app.get('/s/:token/rendition', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
}, publicShareLimiter, (req, res, next) => {
  const row = getShare(req.params.token);
  const fullPath = row && resolveSharedFile(row);
  if (!fullPath || path.extname(fullPath).toLowerCase() !== '.jxr' ||
      (row.abs_path && row.abs_path !== fullPath)) return res.status(404).json({ state: 'missing' });
  const activeRoot = loadConfig()?.capturesPath;
  for (const root of new Set([activeRoot, row.root_real_path])) {
    if (!root || !path.isAbsolute(root)) continue;
    let real;
    try { real = fs.realpathSync.native(root); }
    catch { continue; }
    if (!isPathInside(real, fullPath)) continue;
    const relative = path.relative(real, fullPath);
    // Legacy rows only store a relative name. Keep the preview scoped to
    // that name even if it has since become an in-library symlink.
    if (!row.abs_path && path.normalize(row.file_path) !== relative) continue;
    return sendJpegXrRendition(res, next, root, relative, false);
  }
  return res.status(404).json({ state: 'missing' });
});

app.get('/s/:token/meta', publicShareLimiter, (req, res) => {
  const row = getShare(req.params.token);
  if (!row) return res.status(404).json({ error: 'expired' });
  res.set('Cache-Control', 'no-store');
  const ext = path.extname(row.file_path).toLowerCase();
  res.json({
    name: path.basename(row.file_path),
    type: VIDEO_EXT.has(ext) ? 'video' : 'image',
    expiresAt: row.expires_at,
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const message = err && err.message ? err.message : 'unknown error';
  term.logError('http', `${req.method} ${req.originalUrl}: ${message}`);
  const status = err && Number.isInteger(err.status) && err.status >= 400 ? err.status : 500;
  if (req.accepts('json')) return res.status(status).json({ error: 'internal server error' });
  return res.status(status).type('text/plain').send('internal server error');
});

function startServer() {
  const server = app.listen(PORT, () => {
    printStartupBanner();
    if (isConfigured()) {
      const cfg = loadConfig();
      setRenderMode(normalizeRenderMode(cfg.renderMode), normalizeHardwareDevice(cfg.hardwareDevice));
      setRenderConcurrency(cfg.renderConcurrency);
    }
    queueMaintenance();
    const refreshCapabilities = () => refreshDashboardCapabilities().catch(err => term.logWarn('runtime', err.message));
    refreshCapabilities();
    const timer = setInterval(() => {
      queueMaintenance();
      refreshCapabilities();
    }, 5 * 60 * 1000);
    timer.unref();
    server.once('close', () => { clearInterval(timer); inventory.close(); });
    if (PREGENERATE_THUMBS) {
      let sharePass;
      const shareTimer = setInterval(() => {
        if (sharePass) return;
        sharePass = renderSharedJpegXrs().catch(err => term.logWarn('render', err.message))
          .finally(() => { sharePass = null; });
      }, 5000);
      shareTimer.unref();
      server.once('close', () => clearInterval(shareTimer));
    }

  });
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = {
  app,
  startServer,
};
