const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { inspectJpegXr, toneMapTiff } = require('./jpeg-xr-color');
const { validateArtifact } = require('./cache-files');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { formatProcessError } = require('./runtime');

const JPEG_XR_TEST_IMAGE = path.join(__dirname, 'fixtures', 'jpeg-xr-sdr.jxr');
const JPEG_XR_HDR_TEST_IMAGE = path.join(__dirname, 'fixtures', 'jpeg-xr-scrgb.jxr');

function decodeJpegXr(source, destination, { decoderFormat = 9 } = {}) {
  return new Promise((resolve, reject) => {
    // Bound the external decoder's address space and output file size. The
    // fixed script passes the executable and every path as separate arguments.
    const args = [
      '-c', 'ulimit -v 524288 && ulimit -f 524288 && exec "$@"', 'stash-jxr',
      'JxrDecApp', '-i', path.resolve(source), '-o', path.resolve(destination), '-c', String(decoderFormat), '-O', '0',
    ];
    execFile('/bin/sh', args, { timeout: 20000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve();
      if (err.code === 127) return reject(new Error('JxrDecApp was not found on PATH'));
      reject(new Error(formatProcessError('JxrDecApp', err, stderr || stdout)));
    });
  });
}

// Apply the container transform after decoding, keeping the decoder on the
// native pixel layout. The entries follow JxrDecApp's orientation numbering.
const orient = ['', 'vflip', 'hflip', 'hflip,vflip', 'transpose=clock',
  'transpose=clock,vflip', 'transpose=clock,hflip', 'transpose=clock,hflip,vflip'];

function encodeJpegOrWebp(input, output, thumbnail, orientation, width = 640) {
  const filters = [orient[orientation]];
  if (thumbnail) filters.push(`scale='min(iw,${width})':-2:flags=lanczos`);
  filters.push('setsar=1');
  const formatArgs = thumbnail
    ? ['-c:v', 'libwebp', '-quality', '85', '-compression_level', '4', '-pix_fmt', 'yuv420p', '-f', 'webp']
    : ['-pix_fmt', 'yuvj444p', '-q:v', '2', '-f', 'image2', '-update', '1'];
  const args = ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist',
    'jpegxr,jpegxr_pipe,jxr,jxr_pipe,tiff_pipe,ppm_pipe,image2', '-max_pixels', '33554432',
    '-max_alloc', '134217728', '-filter_threads', '1', '-threads', '1', '-i', input, '-threads:v', '1', '-map_metadata', '-1', '-frames:v', '1',
    '-vf', filters.filter(Boolean).join(','),
    ...formatArgs, '-y', output];
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', args, { timeout: 20000, killSignal: 'SIGKILL', maxBuffer: 65536 }, (err, _, stderr) => {
      if (err || stderr.trim()) reject(new Error(formatProcessError('ffmpeg', err || {}, stderr)));
      else resolve();
    });
  });
}

async function renderJpegXr(input, output, category, tmpDir, tools = {}) {
  const inspect = tools.inspect || inspectJpegXr;
  const encode = tools.encode || encodeJpegOrWebp;
  const decode = tools.decode || decodeJpegXr;
  const info = inspect(input);
  const thumbnail = category === 'thumbnail';
  const targetWidth = thumbnail ? (tools.width === 320 ? 320 : 640) : null;
  async function encodeValidated(source) {
    await encode(source, output, thumbnail, info.orientation, targetWidth);
    const { width, height } = await (tools.validate || validateArtifact)(category, output, thumbnail ? { maxWidth: targetWidth } : {});
    const rotated = info.orientation >= 4;
    const expectedWidth = rotated ? info.height : info.width;
    const expectedHeight = rotated ? info.width : info.height;
    const scale = thumbnail ? Math.min(1, targetWidth / expectedWidth) : 1;
    const targetW = expectedWidth * scale;
    const targetH = expectedHeight * scale;
    const heightTol = thumbnail ? 2 : 0.5;
    if (Math.abs(width - targetW) > 1 || Math.abs(height - targetH) > heightTol) {
      throw new Error('Unexpected JPEG XR output dimensions');
    }
  }
  let directError;
  if (!info.linear && !info.orientation && tools.direct !== false) {
    try {
      await encodeValidated(input);
      return 'FFmpeg (SDR)';
    } catch (err) {
      directError = err;
      await fs.promises.unlink(output).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
  const name = path.join(tmpDir, 'jxr-' + randomUUID());
  const tiff = name + '.tif';
  const mapped = name + '.ppm';
  try {
    await decode(input, tiff, info);
    if (info.linear) await toneMapTiff(tiff, mapped, info);
    await encodeValidated(info.linear ? mapped : tiff);
    return info.linear ? 'JxrDecApp (scRGB to SDR)' : 'JxrDecApp (SDR)';
  } catch (err) {
    throw new Error('JPEG XR conversion failed: ' + err.message, { cause: directError || err });
  } finally {
    await Promise.all([tiff, mapped].map(file => fs.promises.unlink(file).catch(err => {
      if (err.code !== 'ENOENT') throw err;
    })));
  }
}

const probes = new Map();
function probeJpegXr({ hdr = false } = {}) {
  const previous = probes.get(hdr);
  if (previous && Date.now() < previous.expires) return previous.work;
  const probe = { expires: Infinity };
  probe.work = (async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stash-jxr-probe-'));
    try {
      const output = path.join(dir, 'probe.jpg');
      return await renderJpegXr(hdr ? JPEG_XR_HDR_TEST_IMAGE : JPEG_XR_TEST_IMAGE, output, 'rendition', dir);
    } finally { await fs.promises.rm(dir, { recursive: true, force: true }); }
  })().finally(() => { probe.expires = Date.now() + 5 * 60 * 1000; });
  probes.set(hdr, probe);
  return probe.work;
}

module.exports = { decodeJpegXr, renderJpegXr, probeJpegXr, JPEG_XR_TEST_IMAGE, JPEG_XR_HDR_TEST_IMAGE };
