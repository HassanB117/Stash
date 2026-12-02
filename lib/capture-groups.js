const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { describeSource, digest, withPinnedSource } = require('./cache-identity');
const { inspectJpegXr } = require('./jpeg-xr-color');
const { readJson } = require('./cache-files');
const { writeJsonFileSync } = require('./state-files');

const run = promisify(execFile);
const VERSION = 2;
const MAX_RECORDS = 10000;
const SIDE = 64;
const STATE_LIMIT = 4 * 1024 * 1024;
const CHECKPOINT_SIZE = 16;

function candidates(files, namespace) {
  if (files.pairable === false) return [];
  const stems = new Map();
  for (const file of files) {
    const extension = path.extname(file.path);
    const format = extension.toLowerCase();
    if (format !== '.png' && format !== '.jxr') continue;
    const stem = file.path.slice(0, -extension.length);
    if (!stems.has(stem)) stems.set(stem, []);
    stems.get(stem).push(file);
  }
  const pairs = [];
  for (const files of stems.values()) {
    if (files.length !== 2) continue;
    const png = files.find(file => /\.png$/i.test(file.path));
    const jxr = files.find(file => /\.jxr$/i.test(file.path));
    // These captures were written as one operation. A close modification
    // time is only a candidate filter and still needs pixel corroboration.
    if (!png || !jxr || Math.abs(png.mtime - jxr.mtime) > 2000) continue;
    const id = digest([namespace, png.path, jxr.path]);
    const key = digest([VERSION, png.signature, jxr.signature]);
    pairs.push({ id, key, png, jxr });
  }
  return pairs;
}

function pngDimensions(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(33);
    if (fs.readSync(fd, header) !== header.length || header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR' || header[24] !== 8) return null;
    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);
    if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 33554432)) return null;
    const chunk = Buffer.alloc(8);
    const data = Buffer.alloc(4);
    const size = fs.fstatSync(fd).size;
    // PNG color and animation chunks precede IDAT. Unknown HDR/ICC profiles
    // and animated images cannot qualify as the SDR companion.
    for (let offset = 33, count = 0; count < 128 && offset + 12 <= size; count++) {
      if (fs.readSync(fd, chunk, 0, 8, offset) !== 8) return null;
      const length = chunk.readUInt32BE(0);
      if (offset + 12 + length > size) return null;
      const tag = chunk.toString('ascii', 4);
      if (tag === 'IDAT') return { width, height };
      if (tag === 'iCCP' || tag === 'acTL' || tag === 'mDCV' || tag === 'cLLI') return null;
      if (tag === 'cICP' && (length !== 4 || fs.readSync(fd, data, 0, 4, offset + 8) !== 4 ||
          data[0] !== 1 || ![1, 13].includes(data[1]) || data[2] !== 0 || data[3] !== 1)) return null;
      offset += length + 12;
    }
    return null;
  } finally { fs.closeSync(fd); }
}

async function rgbSample(file, format) {
  const { stdout, stderr } = await run('ffmpeg', [
    '-v', 'error', '-xerror', '-f', format, '-protocol_whitelist', 'file',
    '-max_pixels', '33554432', '-max_alloc', '134217728', '-threads', '1',
    '-i', file, '-filter_threads', '1', '-vf', 'scale=64:64:flags=area,format=rgb24',
    '-frames:v', '1', '-threads:v', '1', '-f', 'rawvideo', 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: 32768, timeout: 10000, killSignal: 'SIGKILL' });
  if (stderr.length || stdout.length !== SIDE * SIDE * 3) throw new Error('Companion sample unavailable');
  return stdout;
}

function pixelEvidence(a, b) {
  if (a.length !== SIDE * SIDE || b.length !== a.length) return null;
  let sumA = 0, sumB = 0, sqA = 0, sqB = 0, cross = 0;
  let edgeA = 0, edgeB = 0, edgeCross = 0;
  let comparable = 0, ordered = 0;
  const blocks = new Uint16Array(16);
  for (let i = 0; i < a.length; i++) {
    sumA += a[i];
    sumB += b[i];
    sqA += a[i] * a[i];
    sqB += b[i] * b[i];
    cross += a[i] * b[i];
    const column = i % SIDE;
    const row = Math.floor(i / SIDE);
    for (const offset of [column >= 1 ? 1 : 0, row >= 1 ? SIDE : 0,
      column >= 4 ? 4 : 0, row >= 4 ? 4 * SIDE : 0]) {
      if (!offset) continue;
      const da = a[i] - a[i - offset];
      const db = b[i] - b[i - offset];
      if (offset === 1 || offset === SIDE) {
        edgeA += da * da;
        edgeB += db * db;
        edgeCross += da * db;
      }
      if (Math.abs(da) >= 12 && Math.abs(db) >= 12) {
        comparable++;
        if (da * db > 0) {
          ordered++;
          blocks[(row >> 4) * 4 + (column >> 4)]++;
        }
      }
    }
  }
  const n = a.length;
  const varianceA = sqA - sumA * sumA / n;
  const varianceB = sqB - sumB * sumB / n;
  if (comparable < 80 || varianceA < 64 * n || varianceB < 64 * n) return null;
  const luminance = (cross - sumA * sumB / n) / Math.sqrt(varianceA * varianceB);
  const gradients = edgeCross / Math.sqrt(edgeA * edgeB);
  return { luminance, gradients, comparable, ordered: ordered / comparable, coverage: blocks.filter(n => n >= 20).length };
}

function correlation(a, b) {
  const evidence = pixelEvidence(a, b);
  if (!evidence) return false;
  return evidence.luminance >= 0.975 && evidence.gradients >= 0.96 ||
    evidence.luminance >= 0.90 && evidence.gradients >= 0.78 &&
    evidence.comparable >= 400 && evidence.ordered >= 0.98 && evidence.coverage >= 8;
}

function luminance(buffer) {
  const result = Buffer.alloc(SIDE * SIDE);
  for (let i = 0, j = 0; i < result.length; i++, j += 3) {
    result[i] = Math.round(0.2126 * buffer[j] + 0.7152 * buffer[j + 1] + 0.0722 * buffer[j + 2]);
  }
  return result;
}

function similarColors(first, second) {
  let compared = 0;
  let incompatible = 0;
  for (let i = 0; i < first.length; i += 3) {
    const r = first[i] - first[i + 1];
    const b = first[i + 2] - first[i + 1];
    const r2 = second[i] - second[i + 1];
    const b2 = second[i + 2] - second[i + 1];
    const mag = Math.hypot(r, b);
    const mag2 = Math.hypot(r2, b2);
    if (Math.min(mag, mag2) < 18) continue;
    compared++;
    if ((r * r2 + b * b2) / (mag * mag2) < 0.6) incompatible++;
  }
  return compared < 48 || incompatible / compared <= 0.10;
}

function unchanged(library, file) {
  const source = describeSource(library, file.path);
  return source?.relative === file.path && source.signature.join('/') === file.signature?.join('/');
}

async function verifyPixels(library, pair, getThumbnail) {
  const source = file => ({ relative: file.path, signature: file.signature });
  return withPinnedSource(library, source(pair.jxr), jxr =>
    withPinnedSource(library, source(pair.png), async png => {
      let info;
      try { info = inspectJpegXr(jxr); } catch { return false; }
      const dimensions = pngDimensions(png);
      const rotate = info.orientation >= 4;
      if (dimensions?.width !== (rotate ? info.height : info.width) ||
          dimensions?.height !== (rotate ? info.width : info.height)) return false;
      const thumbnail = await getThumbnail(pair.jxr);
      if (!thumbnail) throw new Error('Thumbnail unavailable');
      try {
        const thumbFormat = thumbnail.ext === 'webp' ? 'webp_pipe' : 'jpeg_pipe';
        const [reference, candidate] = await Promise.all([rgbSample(thumbnail.path, thumbFormat), rgbSample(png, 'png_pipe')]);
        return correlation(luminance(reference), luminance(candidate)) && similarColors(reference, candidate);
      } finally { thumbnail.close(); }
    }));
}

class CaptureGroups {
  constructor(statePath) {
    this.stateFile = path.join(statePath, 'capture-pairs.json');
    this.records = new Map();
    try {
      const saved = readJson(this.stateFile, STATE_LIMIT);
      if (saved.version === VERSION && Array.isArray(saved.records)) {
        for (const [id, evidence] of saved.records.slice(-MAX_RECORDS)) this.records.set(id, evidence);
      }
    } catch { /* Invalid evidence is rediscovered in the background. */ }
    this.revision = 0;
    this.retry = new Map();
    this.pass = null;
  }

  verified(pair) { return this.records.get(pair.id)?.key === pair.key && this.records.get(pair.id)?.accepted === true; }

  project(snapshot, library, grouping) {
    const games = Object.create(null);
    const relationships = new Map();
    const pending = new Set();
    for (const [game, files] of Object.entries(snapshot)) {
      for (const pair of candidates(files, library.namespace)) {
        if (this.verified(pair)) {
          relationships.set(pair.png.path, pair);
          relationships.set(pair.jxr.path, pair);
        } else if (this.records.get(pair.id)?.key !== pair.key) pending.add(pair.jxr.path);
      }
      games[game] = grouping ? files.flatMap(file => {
        const pair = relationships.get(file.path);
        if (!pair) return [file];
        if (file === pair.jxr) return [];
        return [{ ...file, groupId: pair.id, variants: { png: pair.png, jpegXr: pair.jxr },
          assets: { thumbnail: pair.png.path, rendition: pair.jxr.path } }];
      }) : files;
    }
    return { games, relationships, pending };
  }

  match(snapshot, library, relative) {
    const files = snapshot[path.posix.dirname(relative)] || [];
    const pair = candidates(files, library.namespace).find(item => item.png.path === relative || item.jxr.path === relative);
    try { return pair && this.verified(pair) && unchanged(library, pair.png) && unchanged(library, pair.jxr) ? pair : null; }
    catch { return null; }
  }

  verify(snapshot, library, getThumbnail, isCurrent) {
    if (this.pass && this.namespace !== library.namespace) {
      return this.pass.then(() => this.verify(snapshot, library, getThumbnail, isCurrent));
    }
    if (this.pass) return this.pass;
    this.namespace = library.namespace;
    this.pass = this.check(snapshot, library, getThumbnail, isCurrent).finally(() => { this.pass = null; });
    return this.pass;
  }

  async check(snapshot, library, getThumbnail, isCurrent) {
    const checkpoint = new Map();
    const commit = () => {
      if (!checkpoint.size) return;
      const records = new Map(this.records);
      for (const [id, record] of checkpoint) {
        records.delete(id);
        records.set(id, record);
      }
      while (records.size > MAX_RECORDS) records.delete(records.keys().next().value);
      writeJsonFileSync(this.stateFile, { version: VERSION, records: [...records] });
      this.records = records;
      this.revision++;
      checkpoint.clear();
    };
    try {
      for (const files of Object.values(snapshot)) {
        for (const pair of candidates(files, library.namespace)) {
          if (!isCurrent()) return;
          if (this.records.get(pair.id)?.key === pair.key || this.retry.get(pair.key) > Date.now()) continue;
          let accepted;
          try {
            if (!unchanged(library, pair.png) || !unchanged(library, pair.jxr)) continue;
            accepted = await verifyPixels(library, pair, getThumbnail);
            if (!isCurrent()) return;
            if (!unchanged(library, pair.png) || !unchanged(library, pair.jxr)) continue;
          } catch {
            if (this.retry.size >= MAX_RECORDS) this.retry.delete(this.retry.keys().next().value);
            this.retry.set(pair.key, Date.now() + 30 * 60 * 1000);
            continue;
          }
          checkpoint.set(pair.id, { key: pair.key, accepted });
          // Publish the first match promptly on a fresh library.
          if (checkpoint.size >= CHECKPOINT_SIZE || this.revision === 0) commit();
        }
      }
    } finally {
      commit();
    }
  }
}

module.exports = { CaptureGroups, candidates, correlation };
