const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const APP_ROOT = path.resolve(__dirname, '..');
const MIN_NODE_MAJOR = 22;

function nodeMajor(version = process.versions.node) {
  const major = Number.parseInt(String(version || '').split('.')[0], 10);
  return Number.isFinite(major) ? major : 0;
}

function assertSupportedNodeVersion(version = process.versions.node) {
  const major = nodeMajor(version);
  if (major < MIN_NODE_MAJOR) {
    throw new Error(
      `Stash requires Node.js ${MIN_NODE_MAJOR} or newer; detected ${version || 'an unknown version'}`
    );
  }
  return major;
}

function platformLabel(platform = process.platform) {
  if (platform === 'win32') return 'Windows';
  if (platform === 'linux') return 'Linux';
  if (platform === 'darwin') return 'macOS';
  return platform || 'Unknown';
}

function getPlatformInfo() {
  return {
    id: process.platform,
    label: platformLabel(),
    arch: process.arch,
    release: os.release(),
  };
}

function resolveDataDir(env = process.env, appRoot = APP_ROOT) {
  const configured = typeof env.STASH_DATA_DIR === 'string'
    ? env.STASH_DATA_DIR.trim()
    : '';
  if (!configured) return path.join(appRoot, 'data');
  if (!path.isAbsolute(configured)) {
    throw new Error(
      `STASH_DATA_DIR must be an absolute path; received "${configured}"`
    );
  }
  return path.normalize(configured);
}

const DATA_DIR = resolveDataDir();
const THUMB_DIR = path.join(DATA_DIR, 'thumbs');

function ensurePrivateDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(dirPath, 0o700);
}

function assertDirectoryWritable(dirPath = DATA_DIR) {
  try {
    ensurePrivateDirectory(dirPath);
    const probe = path.join(
      dirPath,
      `.stash-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    const handle = fs.openSync(probe, 'wx', 0o600);
    fs.closeSync(handle);
    fs.unlinkSync(probe);
    return dirPath;
  } catch (err) {
    const detail = err && err.message ? ` (${err.message})` : '';
    const wrapped = new Error(
      `Stash cannot write to its data directory: ${dirPath}${detail}. ` +
      'Fix the directory ownership/permissions or set STASH_DATA_DIR to a writable absolute path.'
    );
    wrapped.code = 'STASH_DATA_DIR_UNWRITABLE';
    wrapped.cause = err;
    throw wrapped;
  }
}

function formatProcessError(tool, err, stderr = '') {
  const name = String(tool || 'command');
  if (err && err.code === 'ENOENT') {
    return `${name} was not found on PATH; install ${name} and restart Stash`;
  }
  if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
    return `${name} could not be executed due to permissions; verify the binary and PATH permissions`;
  }
  if (err && (err.killed || err.code === 'ETIMEDOUT')) {
    return `${name} timed out`;
  }
  const output = String(stderr || (err && err.message) || `${name} failed`)
    .trim().split(/\r?\n/).filter(Boolean);
  return (output.slice(-3).join(' | ') || `${name} failed`).slice(0, 300);
}

function probeMediaTool(name, timeoutMs = 5000) {
  return new Promise((resolve) => {
    execFile(name, ['-version'], { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          return resolve({
            available: false,
            version: '',
            error: formatProcessError(name, err, stderr),
          });
        }
        const version = String(stdout || '').split(/\r?\n/).find(Boolean) || '';
        return resolve({ available: true, version: version.slice(0, 240), error: '' });
      });
  });
}

async function probeMediaTools() {
  const [ffmpeg, ffprobe] = await Promise.all([
    probeMediaTool('ffmpeg'),
    probeMediaTool('ffprobe'),
  ]);
  return { ffmpeg, ffprobe };
}

module.exports = {
  APP_ROOT,
  DATA_DIR,
  THUMB_DIR,
  MIN_NODE_MAJOR,
  assertSupportedNodeVersion,
  assertDirectoryWritable,
  ensurePrivateDirectory,
  formatProcessError,
  getPlatformInfo,
  nodeMajor,
  platformLabel,
  probeMediaTool,
  probeMediaTools,
  resolveDataDir,
};
