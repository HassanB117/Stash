const fs = require('node:fs');

// Both the JPEG XR container and the decoder's TIFF use little-endian IFDs.
function readAt(fd, length, offset) {
  const bytes = Buffer.alloc(length);
  if (fs.readSync(fd, bytes, 0, length, offset) !== length) throw new Error('Truncated image metadata');
  return bytes;
}

function readTags(fd, offset) {
  const count = readAt(fd, 2, offset).readUInt16LE();
  if (count > 256) throw new Error('Image metadata exceeds limits');
  const list = readAt(fd, count * 12, offset + 2);
  const tags = new Map();
  for (let i = 0; i < list.length; i += 12) {
    const tag = list.readUInt16LE(i);
    if (tags.has(tag)) throw new Error('Duplicate image metadata tag');
    tags.set(tag, list.subarray(i, i + 12));
  }
  return tags;
}

function single(tags, tag, fallback) {
  const item = tags.get(tag);
  if (!item) return fallback;
  if (item.readUInt32LE(4) !== 1) throw new Error('Unexpected image metadata count');
  switch (item.readUInt16LE(2)) {
    case 3: return item.readUInt16LE(8);
    case 4: return item.readUInt32LE(8);
    default: throw new Error('Unexpected image metadata type');
  }
}

function inspectJpegXr(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = readAt(fd, 8, 0);
    if (header.readUInt32LE() !== 0x01bc4949) throw new Error('Invalid JPEG XR header');
    const tags = readTags(fd, header.readUInt32LE(4));
    const pixel = tags.get(0xbc01);
    if (!pixel || pixel.readUInt16LE(2) !== 1 || pixel.readUInt32LE(4) !== 16) throw new Error('Missing JPEG XR pixel format');
    const guid = readAt(fd, 16, pixel.readUInt32LE(8)).toString('hex');
    if (!guid.startsWith('24c3dd6f034efe4bb1853d77768dc9') || tags.get(0x8773)?.readUInt32LE(4)) {
      throw new Error('Unsupported JPEG XR color profile or pixel format');
    }
    const format = parseInt(guid.slice(-2), 16);
    const width = single(tags, 0xbc80);
    const height = single(tags, 0xbc81);
    const orientation = single(tags, 0xbc02, 0);
    if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 32 * 1024 * 1024) ||
        orientation > 7) throw new Error('JPEG XR dimensions or orientation exceed limits');
    // WIC's RGB half/float formats use linear scRGB. A floating-point
    // container can still contain only SDR samples, so describe the encoding.
    if (format === 0x3a) return { width, height, orientation, linear: true, decoderFormat: 25, channels: 4, bits: 16 };
    if (format === 0x19) return { width, height, orientation, linear: true, decoderFormat: 28, channels: 4, bits: 32 };
    if ([0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x15, 0x16].includes(format)) {
      return { width, height, orientation, linear: false, decoderFormat: 9 };
    }
    throw new Error('Unsupported JPEG XR pixel format');
  } finally { fs.closeSync(fd); }
}

function shortValues(fd, tags, tag, channels, expected) {
  const item = tags.get(tag);
  if (!item || item.readUInt16LE(2) !== 3 || item.readUInt32LE(4) !== channels) return false;
  const values = channels <= 2 ? item.subarray(8) : readAt(fd, channels * 2, item.readUInt32LE(8));
  for (let i = 0; i < channels; i++) if (values.readUInt16LE(i * 2) !== expected) return false;
  return true;
}

function floatTiff(fd, expected) {
  const header = readAt(fd, 8, 0);
  if (header.readUInt32LE() !== 0x002a4949) throw new Error('Expected a little-endian float TIFF');
  const tags = readTags(fd, header.readUInt32LE(4));
  const width = single(tags, 256);
  const height = single(tags, 257);
  const channels = single(tags, 277);
  const offset = single(tags, 273);
  const unit = expected.bits / 8;
  const bytes = width * height * channels * unit;
  if (width !== expected.width || height !== expected.height ||
      channels !== expected.channels || single(tags, 259, 1) !== 1 || single(tags, 262) !== 2 ||
      single(tags, 284, 1) !== 1 || single(tags, 279) !== bytes || !(offset >= 8 && offset + bytes <= fs.fstatSync(fd).size) ||
      !shortValues(fd, tags, 258, channels, expected.bits) || !shortValues(fd, tags, 339, channels, 3)) {
    throw new Error('Decoder did not preserve the expected float RGB samples');
  }
  return { width, height, channels, offset, unit };
}

function readHalf(buffer, offset) {
  const bits = buffer.readUInt16LE(offset);
  const negative = bits & 0x8000;
  const exponent = (bits >> 10) & 31;
  const fraction = bits & 1023;
  if (exponent === 31) return NaN;
  const magnitude = exponent === 0 ? fraction * 2 ** -24 : (1 + fraction / 1024) * 2 ** (exponent - 15);
  return negative ? -magnitude : magnitude;
}

function srgb(linear) {
  const value = Math.min(1, Math.max(0, linear));
  return Math.round(255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
}

// Start a smooth shoulder at 60 nits (0.75 scRGB). Neutral luminance
// approaches SDR display white as source luminance increases. Scale the
// channels together before clipping values outside the SDR gamut.
function mapPixel(r, g, b) {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) throw new Error('Non-finite JPEG XR color sample');
  const peak = Math.max(r, g, b, 0);
  if (peak <= 0.75) return [srgb(r), srgb(g), srgb(b)];
  const mapped = 0.75 + 0.25 * (1 - 1 / (1 + (peak - 0.75) / 0.25));
  const scale = mapped / peak;
  return [srgb(r * scale), srgb(g * scale), srgb(b * scale)];
}

async function toneMapTiff(input, output, expected) {
  const fd = fs.openSync(input, 'r');
  try {
    const { width, height, channels, offset, unit } = floatTiff(fd, expected);
    const channel = unit === 2 ? readHalf : (buffer, offset) => buffer.readFloatLE(offset);
    const dest = await fs.promises.open(output, 'wx', 0o600);
    try {
      await dest.writeFile('P6\n' + width + ' ' + height + '\n255\n');
      const rows = 16;
      const rgb = Buffer.alloc(width * rows * 3);
      const pixelBytes = channels * unit;
      const stride = width * pixelBytes;
      for (let row = 0; row < height; row += rows) {
        const count = Math.min(rows, height - row);
        const input = readAt(fd, stride * count, offset + stride * row);
        for (let i = 0, j = 0; i < input.length; i += pixelBytes, j += 3) {
          // An SDR JPEG is opaque. Use RGB directly since some screen captures
          // use the fourth channel for padding regardless of its tag.
          const pixel = mapPixel(channel(input, i), channel(input, i + unit), channel(input, i + 2 * unit));
          rgb[j] = pixel[0];
          rgb[j + 1] = pixel[1];
          rgb[j + 2] = pixel[2];
        }
        await dest.writeFile(rgb.subarray(0, count * width * 3));
      }
    } finally { await dest.close(); }
  } finally { fs.closeSync(fd); }
}

module.exports = { inspectJpegXr, toneMapTiff, mapPixel };
