const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { BackgroundJobs } = require('./background-jobs');

const execute = promisify(execFile);
const jobs = new BackgroundJobs(3, 0);
const formats = 'mov,matroska,avi,mpeg,mpegts,ogg,image2,jpeg_pipe,png_pipe,webp_pipe,gif,avif,heif,tiff_pipe,mjpeg';
const MAX_PENDING_PROBES = 64;

function probeMedia(file, options) {
  const key = JSON.stringify([file, options]);
  if (jobs.pending.size >= MAX_PENDING_PROBES && !jobs.pending.has(key) && !jobs.running.has(key)) {
    return Promise.reject(new Error('Metadata probe queue is full'));
  }
  return jobs.schedule(key, async () => {
    const { stdout, stderr } = await execute('ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', formats,
      '-max_alloc', '134217728', '-max_pixels', '67108864', '-threads', '1',
      ...options, '-of', 'json', file,
    ], { timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
    if (stderr.trim()) throw new Error('Metadata probe failed');
    return JSON.parse(stdout);
  }, { kind: 'metadata' });
}

const quickTimeTag = 'com.apple.quicktime.creationdate';

function hasCaptureTags(relative) { return /\.(?:jpe?g|png|mov|mp4)$/i.test(relative); }

async function readCaptureTags(file, relative) {
  if (/\.(?:mov|mp4)$/i.test(relative)) {
    const result = await probeMedia(file, ['-show_entries', 'format_tags=' + quickTimeTag]);
    const tag = result?.format?.tags?.[quickTimeTag];
    return typeof tag === 'string' && tag.length <= 80 ? { quickTime: [tag] } : null;
  }
  if (!/\.(?:jpe?g|png)$/i.test(relative)) return null;
  const result = await probeMedia(file, [
    '-select_streams', 'v:0', '-read_intervals', '%+#1',
    '-show_entries', 'frame_tags=DateTimeOriginal,OffsetTimeOriginal,0x9011',
  ]);
  // Older and current FFmpeg builds can expose OffsetTimeOriginal by hex ID.
  const tags = result?.frames?.[0]?.tags;
  if (typeof tags?.DateTimeOriginal !== 'string' || tags.DateTimeOriginal.length > 30) return null;
  const offsets = [tags.OffsetTimeOriginal, tags['0x9011']].filter(value => value !== undefined);
  if (offsets.length && (!offsets.every(value => typeof value === 'string' && /^[+-]\d{2}:\d{2}$/.test(value)) ||
      offsets.some(value => value !== offsets[0]))) return null;
  return { original: [{ date: tags.DateTimeOriginal, offset: offsets[0] }] };
}

module.exports = { probeMedia, hasCaptureTags, readCaptureTags, getMetadataTaskStatus: () => jobs.report() };
