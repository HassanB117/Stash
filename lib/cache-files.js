const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { FORMATS } = require('./cache-identity');

const run = promisify(execFile);
const DIRECTORY = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
const READ_FILE = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

function openDir(name, parent) {
  const fd = fs.openSync(name, DIRECTORY);
  try {
    const info = fs.readFileSync('/proc/self/fdinfo/' + fd, 'utf8');
    const mountId = info.match(/^mnt_id:\s*(\d+)$/m)?.[1];
    if (!mountId || (parent && mountId !== parent.mountId)) throw new Error('Unexpected mount inside managed storage');
    return { fd, mountId, path: '/proc/' + process.pid + '/fd/' + fd, close: () => fs.closeSync(fd) };
  } catch (err) { fs.closeSync(fd); throw err; }
}

// flock inherits the same open file description. Keeping the descriptor in Node
// retains the kernel lock across children and releases it even after SIGKILL.
function lockState(directory) {
  const handle = openDir(directory);
  const lock = spawnSync('/usr/bin/flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', handle.fd] });
  if (lock.status === 0) return handle;
  handle.close();
  throw new Error(lock.status === 1 ? 'Another Stash process owns this state directory' :
    'Stash requires util-linux flock and a local state filesystem supporting file locks');
}

function openRegular(name) {
  const fd = fs.openSync(name, READ_FILE);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw new Error('Unexpected cache file type');
    return { fd, stat, path: '/proc/' + process.pid + '/fd/' + fd, close: () => fs.closeSync(fd) };
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
}

function readJson(name, limit = 16384) {
  const file = openRegular(name);
  try {
    if (file.stat.size > BigInt(limit)) throw new Error('Invalid cache metadata size');
    return JSON.parse(fs.readFileSync(file.fd, 'utf8'));
  } finally { file.close(); }
}

function stamp(stat) {
  return [stat.size, stat.ino, stat.mtimeNs, stat.ctimeNs].map(String).join('/');
}

async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const VALID_PREVIEW_PIX_FMTS = new Set(['yuv420p', 'yuvj420p']);

function parseFrameRate(rate) {
  if (typeof rate !== 'string' || !rate.includes('/')) return null;
  const [num, den] = rate.split('/').map(Number);
  return Number.isFinite(num) && Number.isFinite(den) && den > 0 ? num / den : null;
}

function previewValidationError(failed, format, streams, stderr) {
  const stream = streams?.[0];
  const actual = {
    fps: parseFrameRate(stream?.avg_frame_rate),
    frameRate: stream?.avg_frame_rate ?? null,
    duration: format?.duration == null ? null : Number(format.duration),
    width: stream?.width ?? null,
    height: stream?.height ?? null,
    codec: stream?.codec_name ?? null,
    pixelFormat: stream?.pix_fmt ?? null,
    container: format?.format_name ?? null,
    streams: streams?.length ?? 0,
    frames: stream?.nb_read_frames ?? null,
    probeErrors: stderr.trim().slice(0, 512),
  };
  return new Error(`Invalid generated video preview: failed ${failed.join('; ')}; actual=${JSON.stringify(actual)}`);
}

async function validateArtifact(category, name, options = {}) {
  const file = openRegular(name);
  try {
    if (!file.stat.size) throw new Error('Empty cache artifact');
    const formatWhitelist = category === 'preview'
      ? 'mov'
      : category === 'thumbnail'
        ? 'webp_pipe,image2'
        : 'jpeg_pipe,mjpeg,image2';
    const { stdout, stderr } = await run('ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'file', '-max_alloc', '134217728', '-max_pixels', '67108864', '-threads', '1',
      '-format_whitelist', formatWhitelist, '-count_frames',
      '-show_entries', 'format=format_name,duration:stream=codec_name,width,height,pix_fmt,avg_frame_rate,nb_read_frames',
      '-of', 'json', file.path,
    ], { timeout: 20000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    const { format, streams } = JSON.parse(stdout);
    const stream = streams?.[0];
    const streamFailures = [];
    if (stderr.trim()) streamFailures.push('ffprobe stderr is empty');
    if (streams?.length !== 1) streamFailures.push('stream count == 1');
    if (!(stream?.width > 0 && stream?.height > 0)) streamFailures.push('width > 0 && height > 0');
    if (!(Number(stream?.nb_read_frames) > 0)) streamFailures.push('decoded frames > 0');
    if (streamFailures.length) {
      if (category === 'preview') throw previewValidationError(streamFailures, format, streams, stderr);
      throw new Error('Invalid generated media stream');
    }
    if (category === 'preview') {
      const fps = parseFrameRate(stream.avg_frame_rate);
      const failed = [];
      if (stream.codec_name !== 'h264') failed.push('codec == h264');
      if (!(stream.width > 0 && stream.width <= 480)) failed.push('width > 0 && width <= 480');
      if (!VALID_PREVIEW_PIX_FMTS.has(stream.pix_fmt)) failed.push('pixel format in {yuv420p, yuvj420p}');
      if (!format?.format_name?.split(',').includes('mp4')) failed.push('container includes mp4');
      if (!(Number(format?.duration) > 0 && Number(format.duration) <= 2.35)) failed.push('duration > 0 && duration <= 2.35');
      if (fps !== null && fps > 25.5) failed.push('fps <= 25.5');
      if (failed.length) throw previewValidationError(failed, format, streams, stderr);
      return {
        bytes: Number(file.stat.size),
        width: stream.width,
        height: stream.height,
        ext: 'mp4',
        stamp: stamp(file.stat),
        sha256: options.skipChecksum ? null : await checksum(file.path),
      };
    }
    if (category === 'thumbnail') {
      const header = Buffer.alloc(12);
      fs.readSync(file.fd, header, 0, 12, 0);
      const maxWidth = options.maxWidth || 640;
      if (stream.codec_name !== 'webp' || Number(stream.nb_read_frames) !== 1 ||
          header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WEBP' ||
          stream.width > maxWidth) {
        throw new Error('Invalid generated WebP thumbnail');
      }
      return { bytes: Number(file.stat.size), width: stream.width, height: stream.height, ext: 'webp', stamp: stamp(file.stat), sha256: await checksum(file.path) };
    }
    const end = Buffer.alloc(2);
    fs.readSync(file.fd, end, 0, 2, Number(file.stat.size) - 2);
    if (stream.codec_name !== 'mjpeg' || Number(stream.nb_read_frames) !== 1 || end.readUInt16BE() !== 0xffd9) {
      throw new Error('Invalid generated JPEG');
    }
    return { bytes: Number(file.stat.size), width: stream.width, height: stream.height, ext: 'jpg', stamp: stamp(file.stat), sha256: await checksum(file.path) };
  } finally { file.close(); }
}

// No recursive deletion. Unknown names, links and nested directories stay in place.
function discardEntry(parent, name, category, temporary) {
  const dir = openDir(path.join(parent.path, name), parent);
  try {
    const files = fs.readdirSync(dir.path, { withFileTypes: true });
    const allowed = (entry) => {
      if (temporary && entry.name === 'input.jxr') return entry.isSymbolicLink();
      if (!entry.isFile()) return false;
      return entry.name === 'output.' + FORMATS[category] ||
        (category === 'thumbnail' && entry.name === 'output.jpg') ||
        entry.name === 'record.json' ||
        (temporary && /^jxr-[a-f0-9-]{36}\.(tif|ppm)$/.test(entry.name));
    };
    if (!files.every(allowed)) return false;
    for (const entry of files) fs.unlinkSync(path.join(dir.path, entry.name));
    fs.rmdirSync(path.join(parent.path, name));
    return true;
  } finally { dir.close(); }
}

module.exports = { openDir, openRegular, readJson, stamp, checksum, validateArtifact, discardEntry, lockState };
