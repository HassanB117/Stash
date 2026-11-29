const fs = require('node:fs');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { decodeJpegXr } = require('./jpeg-xr');
const { promisify } = require('node:util');
const { validateArtifact } = require('./cache-files');

const run = promisify(execFile);
const formats = 'mov,matroska,image2,image2pipe,jpeg_pipe,png_pipe,webp_pipe,gif,heif,jpegxl_pipe,tiff_pipe,mjpeg';
const inputArgs = ['-protocol_whitelist', 'file', '-max_alloc', '134217728', '-max_pixels', '67108864', '-format_whitelist', formats];
const limits = { timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024 };

async function probe(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', ...inputArgs, '-select_streams', 'v:0',
    '-show_entries', 'format=duration:stream=width,height,avg_frame_rate:stream_tags=encoder:stream_side_data=rotation',
    '-of', 'json', file], limits);
  const { streams, format } = JSON.parse(stdout);
  return { ...streams?.[0], duration: Number(format?.duration) };
}

// Only inspect top-level MP4 boxes, under the migration input size limit.
function fastStart(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const header = Buffer.alloc(8);
    let offset = 0;
    for (let boxes = 0; boxes < 256 && offset + 8 <= size; boxes++) {
      if (fs.readSync(fd, header, 0, 8, offset) !== 8) return false;
      const length = header.readUInt32BE();
      if (length < 8 || offset + length > size) return false;
      const kind = header.toString('ascii', 4, 8);
      if (kind === 'moov') return true;
      if (kind === 'mdat') return false;
      offset += length;
    }
    return false;
  } finally { fs.closeSync(fd); }
}

async function pixels(file, preview, seek) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', ...inputArgs, ...(seek ? ['-ss', '1'] : []),
    '-threads', '1', '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn', '-t', '2',
    '-vf', 'scale=48:48:flags=area', '-fps_mode', 'passthrough', '-frames:v', preview ? '241' : '1',
    '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { ...limits, encoding: 'buffer' });
  return stdout;
}

function similarFrames(a, b) {
  const frame = 48 * 48 * 3;
  if (!a.length || a.length !== b.length || a.length % frame || a.length > 240 * frame) return false;
  let informative = false;
  for (let start = 0; start < a.length; start += frame) {
    let error = 0;
    let edges = 0;
    for (let i = start; i < start + frame; i++) {
      const delta = Math.abs(a[i] - b[i]);
      if (delta > 36) return false;
      error += delta;
      if (i % (48 * 3) >= 3 && Math.abs(a[i] - a[i - 3]) > 16) edges++;
    }
    if (error / frame > 3) return false;
    if (edges >= 48) informative = true;
  }
  return informative;
}

async function qualifyLegacy(output, original, entry) {
  try { await validateArtifact(entry.category, output); }
  catch (err) {
    if (err.code === 'ENOENT' || err.killed) throw err;
    return 'invalid';
  }
  try { return await compare(output, original, entry); }
  catch (err) {
    if (err.code === 'ENOENT' || err.killed) throw err;
    if (!entry.source.relative.toLowerCase().endsWith('.jxr')) return 'incompatible';
    const input = path.join(path.dirname(output), 'input.jxr');
    const tiff = path.join(path.dirname(output), 'jxr-' + randomUUID() + '.tif');
    fs.symlinkSync(original, input);
    try {
      await decodeJpegXr(input, tiff);
      return await compare(output, tiff, entry);
    } finally {
      fs.unlinkSync(input);
      await fs.promises.unlink(tiff).catch(err => { if (err.code !== 'ENOENT') throw err; });
    }
  }
}

async function compare(output, original, entry) {
  const preview = entry.category === 'preview';
  const src = await probe(original);
  const out = await probe(output);
  if (!src.width || !src.height) throw new Error('Source dimensions unavailable');
  if (src.side_data_list?.some(data => data.rotation)) return 'incompatible';
  const scale = preview ? 480 / src.width : Math.min(1, 480 / Math.max(src.width, src.height));
  if (Math.abs(src.width * scale - out.width) >= 2 || Math.abs(src.height * scale - out.height) >= 2) return 'incompatible';
  if (preview) {
    // v1.5 did not record the hardware selection. The software output is
    // compatible with the v2 software recipe and its approved hardware fallback.
    if (!/libx264$/i.test(out.tags?.encoder || '') || !fastStart(output) ||
        !(src.duration > 0) || Math.abs(Math.min(2, src.duration) - out.duration) > 0.08 ||
        src.avg_frame_rate !== out.avg_frame_rate) return 'incompatible';
  }
  const videoThumb = !preview && /\.(mp4|mov|webm)$/i.test(entry.source.relative);
  let reference = await pixels(original, preview, videoThumb);
  if (videoThumb && !reference.length) reference = await pixels(original, false, false);
  const actual = await pixels(output, preview, false);
  return similarFrames(reference, actual) ? 'migrated' : 'incompatible';
}

module.exports = { qualifyLegacy };
