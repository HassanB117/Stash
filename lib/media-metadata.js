const fs = require('node:fs');
const { inspectJpegXr } = require('./jpeg-xr-color');
const { probeMedia, readCaptureTags } = require('./media-probe');

const FAILURE_TTL = 30000;
const MAX_PENDING = 64;
const fields = [
  'index,codec_type,codec_name,profile,width,height,pix_fmt,bits_per_raw_sample,color_space,color_primaries,color_transfer',
  'avg_frame_rate,r_frame_rate,duration,bit_rate,channels,sample_rate',
].join(',');

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function frameRate(value) {
  if (!/^\d+\/\d+$/.test(value || '')) return undefined;
  const [numerator, denominator] = value.split('/').map(Number);
  return positive(numerator / denominator);
}

function known(value) {
  return typeof value === 'string' && /^[a-z0-9_. -]{1,96}$/i.test(value) &&
    !/^(unknown|unspecified|reserved|n\/a)$/i.test(value) ? value : undefined;
}

function depth(stream) {
  const pixel = stream.pix_fmt || '';
  const extended = /^(?:yuv(?:a)?\d{3}p|gbrap?|gray)(9|10|12|14|16)(?:le|be)$/.exec(pixel);
  return positive(stream.bits_per_raw_sample) || positive(extended?.[1]) ||
    (/^(?:rgb24|bgr24|rgba|bgra|argb|abgr|gray|ya8|yuvj?\d{3}p|gbrap?)$/.test(pixel) ? 8 : undefined);
}

function dynamicRange(transfer, bitDepth) {
  if (transfer === 'smpte2084') return 'HDR (PQ)';
  if (transfer === 'arib-std-b67') return 'HDR (HLG)';
  if (['bt709', 'smpte170m', 'iec61966-2-1', 'bt470bg'].includes(transfer) && bitDepth) return 'SDR';
}

function containerName(format) {
  const names = format.format_name?.split(',') || [];
  if (names.includes('mov')) {
    const brand = format.tags?.major_brand?.trim();
    if (brand === 'qt') return 'QuickTime';
    if (/^(?:isom|iso[2-9]|mp4[12]|avc1|M4V)$/i.test(brand || '')) return 'MP4';
    return 'ISO Base Media/QuickTime';
  }
  if (names.includes('matroska') && names.includes('webm')) return 'Matroska/WebM';
  return known(names[0]);
}

function normalizeProbe(data, video) {
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const stream = streams.find(row => row.codec_type === 'video' && row.disposition?.attached_pic !== 1);
  if (!stream) return null;
  const format = data.format || {};
  const transfer = known(stream.color_transfer);
  const bitDepth = depth(stream);
  const result = {
    width: positive(stream.width), height: positive(stream.height), codec: known(stream.codec_name),
    pixelFormat: known(stream.pix_fmt), bitDepth, colorSpace: known(stream.color_space),
    colorPrimaries: known(stream.color_primaries), colorTransfer: transfer,
    dynamicRange: dynamicRange(transfer, bitDepth),
  };
  if (!video) return { ...result, format: result.codec === 'mjpeg' ? 'JPEG' : result.codec };
  const audio = streams.find(row => row.codec_type === 'audio');
  return {
    ...result, container: containerName(format),
    durationSeconds: positive(format.duration) || positive(stream.duration),
    containerBitrate: positive(format.bit_rate), streamBitrate: positive(stream.bit_rate),
    averageFrameRate: frameRate(stream.avg_frame_rate), nominalFrameRate: frameRate(stream.r_frame_rate),
    ...(audio && { audio: { codec: known(audio.codec_name), channels: positive(audio.channels), sampleRate: positive(audio.sample_rate) } }),
  };
}

function pngColor(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(33);
    if (fs.readSync(fd, header, 0, 33, 0) !== 33 || header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR') return {};
    const bitDepth = [1, 2, 4, 8, 16].includes(header[24]) ? header[24] : undefined;
    const chunk = Buffer.alloc(8);
    for (let offset = 33, count = 0; offset < 1024 * 1024 && count < 100; count++) {
      if (fs.readSync(fd, chunk, 0, 8, offset) !== 8) break;
      const type = chunk.toString('ascii', 4);
      if (type === 'IDAT' || type === 'IEND') break;
      if (type === 'iCCP') return { bitDepth, colorProfile: 'Embedded ICC' };
      if (type === 'sRGB' && chunk.readUInt32BE(0) === 1) return { bitDepth, colorProfile: 'sRGB', dynamicRange: 'SDR' };
      offset += 12 + chunk.readUInt32BE(0);
    }
    return bitDepth ? { bitDepth } : {};
  } finally { fs.closeSync(fd); }
}

function jpegColor(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(16);
    if (fs.readSync(fd, header, 0, 2, 0) !== 2 || header.readUInt16BE() !== 0xffd8) return {};
    for (let offset = 2, count = 0; offset < 1024 * 1024 && count < 100; count++) {
      if (fs.readSync(fd, header, 0, 4, offset) !== 4 || header[0] !== 0xff) break;
      const marker = header[1];
      if (marker === 0xda || marker === 0xd9) break;
      const length = header.readUInt16BE(2);
      if (length < 2) break;
      if (marker === 0xe2 && length >= 16 && fs.readSync(fd, header, 0, 12, offset + 4) === 12 &&
          header.toString('ascii', 0, 12) === 'ICC_PROFILE\0') return { colorProfile: 'Embedded ICC' };
      offset += length + 2;
    }
    return {};
  } finally { fs.closeSync(fd); }
}

async function readMetadata(file, relative, video) {
  if (/\.jxr$/i.test(relative)) {
    const original = inspectJpegXr(file);
    return {
      format: 'JPEG XR', width: original.width, height: original.height, bitDepth: original.bits,
      ...(original.linear && { colorProfile: 'Linear scRGB' }),
    };
  }
  const data = await probeMedia(file, [
    '-show_entries', 'stream=' + fields + ':stream_disposition=attached_pic:format=format_name,duration,bit_rate:format_tags=major_brand,com.apple.quicktime.creationdate',
  ]);
  const metadata = normalizeProbe(data, video);
  if (!metadata) return null;
  if (metadata.format === 'png') Object.assign(metadata, pngColor(file));
  if (metadata.format === 'JPEG') Object.assign(metadata, jpegColor(file));
  if (!video && /^(?:avif|avis)$/.test(data.format?.tags?.major_brand)) metadata.format = 'AVIF';
  if (!video && /^(?:heic|heix|hevc|hevx)$/.test(data.format?.tags?.major_brand)) metadata.format = 'HEIF/HEIC';
  const creation = video ? data.format?.tags?.['com.apple.quicktime.creationdate'] : undefined;
  const tags = !video ? await readCaptureTags(file, relative).catch(() => null) : null;
  const original = tags?.original?.[0];
  if (original) metadata.embeddedCreation = { value: original.date, offset: original.offset, source: 'EXIF DateTimeOriginal' };
  if (typeof creation === 'string' && /^\d{4}-[0-9TtZz:. +\-]{7,75}$/.test(creation)) {
    metadata.embeddedCreation = { value: creation, source: 'QuickTime content creation date' };
  }
  return metadata;
}

class MetadataCache {
  constructor(limit, now = Date.now) {
    this.limit = limit;
    this.now = now;
    this.records = new Map();
    this.pending = new Map();
  }

  read(key, probe) {
    const hit = this.records.get(key);
    if (hit && hit.until > this.now()) {
      this.records.delete(key);
      this.records.set(key, hit);
      return Promise.resolve(hit.value);
    }
    if (this.pending.has(key)) return this.pending.get(key);
    if (this.pending.size >= MAX_PENDING) return Promise.resolve(null);
    const promise = Promise.resolve().then(probe).catch(() => null).then(value => {
      this.records.delete(key);
      this.records.set(key, { value, until: value ? Infinity : this.now() + FAILURE_TTL });
      if (this.records.size > this.limit) this.records.delete(this.records.keys().next().value);
      return value;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }
}

module.exports = { MetadataCache, normalizeProbe, readMetadata };
