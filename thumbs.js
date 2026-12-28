// Encoder probes expire after five minutes or a render-mode change.

const path = require('path');
const fs = require('fs');
const { BackgroundJobs } = require('./lib/background-jobs');
const { MediaCache } = require('./lib/media-cache');
const { validateArtifact } = require('./lib/cache-files');
const {
  THUMB_WIDTHS,
  DEFAULT_THUMB_WIDTH,
  normalizeThumbWidth,
  needsColorProbe,
  libraryIdentity,
  describeSource,
  withPinnedSource,
  cacheEntry,
  legacyEntriesFor,
} = require('./lib/cache-identity');
const { selectVideoMoment } = require('./lib/video-moment');
const { execFile } = require('child_process');
const { probeMedia } = require('./lib/media-probe');
const { compareCaptures } = require('./lib/capture-dates');
const term = require('./term');
const { renderJpegXr, probeJpegXr } = require('./lib/jpeg-xr');
const {
  DATA_DIR,
  formatProcessError,
  getPlatformInfo,
  probeMediaTools,
} = require('./lib/runtime');

const PREV_W = 480;
const PREV_MAX_FPS = 24;
const WEBP_QUALITY = 85;

function readPositiveIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const MAX_RENDER_WORKERS = 8;
const PREGENERATE_CONCURRENCY = Math.max(1, Math.min(MAX_RENDER_WORKERS, readPositiveIntEnv('PREGENERATE_CONCURRENCY', 3)));
const RENDER_FAILURE_BACKOFF_MS = readPositiveIntEnv('RENDER_FAILURE_BACKOFF_MS', 30 * 60 * 1000);

const DEFAULT_PREVIEW_FILTER = `scale='min(iw,${PREV_W})':-2:flags=lanczos`;
function thumbScaleFilter(width = DEFAULT_THUMB_WIDTH) {
  const w = normalizeThumbWidth(width);
  return `scale='min(iw,${w})':-2:flags=lanczos`;
}
const WEBP_OUTPUT_ARGS = ['-c:v', 'libwebp', '-quality', String(WEBP_QUALITY), '-compression_level', '4', '-pix_fmt', 'yuv420p', '-f', 'webp'];
const SOFTWARE_ENCODE_ARGS = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '26', '-maxrate', '850k', '-bufsize', '1700k', '-g', '48'];
const YUV420_OUTPUT_ARGS = ['-pix_fmt', 'yuv420p'];
const AUTO_HARDWARE_DEVICE = 'auto';

async function hasRenderedOutput(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

// ── ffmpeg runner ──────────────────────────────────────────────────────

function runFfmpeg(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', args, {
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 256 * 1024,
    }, (err, _stdout, stderr) => {
      if (!err) return resolve();
      reject(new Error(formatProcessError('ffmpeg', err, stderr), { cause: err }));
    });
  });
}

// ── Hardware encoders ──────────────────────────────────────────────────
// Build-time encoder listings do not show installed Linux drivers or working
// device permissions. These candidates must also pass a synthetic encode.

function findVaapiDevices(options = {}) {
  const env = options.env || process.env;
  const fsImpl = options.fsImpl || fs;

  const envDevice = typeof env.VAAPI_DEVICE === 'string' ? env.VAAPI_DEVICE.trim() : '';
  if (envDevice) return [envDevice];
  try {
    return fsImpl.readdirSync('/dev/dri')
      .filter((name) => /^renderD\d+$/.test(name))
      .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)))
      .map((name) => path.posix.join('/dev/dri', name));
  } catch {
    return [];
  }
}

function nvencEncoder() {
  return {
    id: 'h264_nvenc:auto',
    name: 'h264_nvenc',
    label: 'NVIDIA NVENC',
    encodeArgs: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '26', '-b:v', '0'],
    outputArgs: YUV420_OUTPUT_ARGS,
  };
}

function amfEncoder() {
  return {
    id: 'h264_amf:auto',
    name: 'h264_amf',
    label: 'AMD AMF',
    encodeArgs: ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '26', '-qp_p', '26'],
    outputArgs: YUV420_OUTPUT_ARGS,
  };
}

function qsvEncoder() {
  return {
    id: 'h264_qsv:auto',
    name: 'h264_qsv',
    label: 'Intel QSV',
    encodeArgs: ['-c:v', 'h264_qsv', '-preset', 'fast', '-global_quality', '26'],
    outputArgs: YUV420_OUTPUT_ARGS,
  };
}

function vaapiEncoder(device) {
  return {
    id: `h264_vaapi:${device}`,
    name: 'h264_vaapi',
    label: `VAAPI ${device}`,
    inputArgs: ['-vaapi_device', device],
    previewFilter: `${DEFAULT_PREVIEW_FILTER},format=nv12,hwupload`,
    encodeArgs: ['-c:v', 'h264_vaapi', '-qp', '26'],
    outputArgs: [],
  };
}

function getGpuEncoders(options = {}) {
  const vaapiDevices = options.vaapiDevices || findVaapiDevices(options);
  return [nvencEncoder(), ...vaapiDevices.map(vaapiEncoder), qsvEncoder(), amfEncoder()];
}

function testEncoder(encoder) {
  return new Promise((resolve) => {
    // 320x240 stays above AMF's minimum frame size; smaller dims false-negative.
    const args = [
      '-hide_banner', '-loglevel', 'error',
      ...(encoder.inputArgs || []),
      '-f', 'lavfi', '-i', 'color=black:s=320x240:r=25',
      '-frames:v', '1',
    ];
    if (encoder.previewFilter) args.push('-vf', encoder.previewFilter);
    args.push(...encoder.encodeArgs, ...(encoder.outputArgs || []), '-f', 'null', '-');
    execFile('ffmpeg', args, { timeout: 10000, maxBuffer: 10 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (!err) return resolve({ ok: true });
      const firstLine = formatProcessError('ffmpeg', err, stderr)
        .split('\n').map((l) => l.trim()).filter(Boolean)[0] || 'failed';
      resolve({ ok: false, reason: firstLine.replace(/^\[[^\]]+\]\s*/, '').slice(0, 140) });
    });
  });
}

let encoderProbe = null;
let encoderProbeAt = 0;
let encoderProbeInFlight = null;
let encoderProbeGeneration = 0;
let lastEncoderProbeLogKey = null;
let renderMode = 'software';
let hardwareDevice = AUTO_HARDWARE_DEVICE;
const ENCODER_PROBE_TTL_MS = 5 * 60 * 1000;

function invalidateEncoderProbe() {
  encoderProbeGeneration++;
  encoderProbe = null;
  encoderProbeAt = 0;
  encoderProbeInFlight = null;
  lastEncoderProbeLogKey = null;
}

async function runEncoderProbe(options = {}) {
  const probeTools = typeof options.probeMediaTools === 'function' ? options.probeMediaTools : probeMediaTools;
  const listEncoders = typeof options.listEncoders === 'function' ? options.listEncoders : () => new Promise((resolve) => {
    execFile('ffmpeg', ['-hide_banner', '-encoders'], { timeout: 5000 },
      (err, out) => resolve(err ? '' : out));
  });
  const testCandidate = typeof options.testEncoder === 'function' ? options.testEncoder : testEncoder;
  const getCandidates = typeof options.getGpuEncoders === 'function' ? options.getGpuEncoders : getGpuEncoders;

  const mediaTools = await probeTools();
  let listStdout = '';
  if (mediaTools.ffmpeg.available) {
    listStdout = await listEncoders();
  }
  const candidates = getCandidates().filter((e) =>
    new RegExp('\\s' + e.name + '\\s', 'i').test(listStdout));

  // Serial - concurrent hardware initializations can interfere with each other.
  const available = [];
  const outcomes = [];
  for (const enc of candidates) {
    const result = await testCandidate(enc);
    if (result.ok) available.push(enc);
    outcomes.push({ enc, result });
  }

  const best = available[0] || null;
  const logKey = JSON.stringify({
    ffmpeg: Boolean(mediaTools.ffmpeg?.available),
    outcomes: outcomes.map(({ enc, result }) => [enc.id, Boolean(result.ok)]),
    best: best ? best.id : null,
  });
  if (logKey !== lastEncoderProbeLogKey) {
    lastEncoderProbeLogKey = logKey;
    for (const { enc, result } of outcomes) {
      if (result.ok) {
        term.logInfo('render', `${term.badge('HW', 'success')} ${enc.label} (${enc.name}) available`);
      } else {
        term.logInfo('render', `${term.badge('SKIP', 'muted')} ${enc.label} (${enc.name}) ${result.reason}`);
      }
    }
    if (best) term.logSuccess('render', `${term.badge('HW', 'success')} selected ${best.label} (${best.name})`);
    else term.logInfo('render', `${term.badge('SW', 'muted')} no hardware encoder available - software only`);
  }

  return {
    platform: getPlatformInfo(),
    mediaTools,
    available,
    best,
    recommendedMode: best ? 'hardware' : 'software',
  };
}

async function probeEncoders(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  if (!options.force && encoderProbe && (now - encoderProbeAt) < ENCODER_PROBE_TTL_MS) {
    return encoderProbe;
  }
  if (encoderProbeInFlight) return encoderProbeInFlight;

  const runner = typeof options.runProbe === 'function' ? options.runProbe : runEncoderProbe;
  const generation = encoderProbeGeneration;
  let pending;
  pending = Promise.resolve().then(runner)
    .then((result) => {
      if (generation === encoderProbeGeneration) {
        encoderProbe = result;
        encoderProbeAt = Number.isFinite(options.now) ? options.now : Date.now();
      }
      return result;
    })
    .finally(() => {
      if (encoderProbeInFlight === pending) encoderProbeInFlight = null;
    });
  encoderProbeInFlight = pending;
  return pending;
}

function setRenderMode(mode, device) {
  const nextMode = (mode === 'hardware' || mode === 'gpu') ? 'hardware' : 'software';
  const trimmed = typeof device === 'string' ? device.trim() : '';
  const nextDevice = device === undefined ? hardwareDevice : (trimmed || AUTO_HARDWARE_DEVICE);
  if (nextMode === renderMode && nextDevice === hardwareDevice) return;
  renderMode = nextMode;
  hardwareDevice = nextDevice;
  invalidateEncoderProbe();
  hardwareFallbackWarned = false;
  hardwareDeviceFallbackWarned = false;
}

let hardwareFallbackWarned = false;
let hardwareDeviceFallbackWarned = false;

function getHardwareDevice() { return hardwareDevice; }
function getRenderCapabilities(options) { return probeEncoders(options); }

function selectHardwareEncoder(probe) {
  const explicit = hardwareDevice === AUTO_HARDWARE_DEVICE ? null : probe.available.find(enc => enc.id === hardwareDevice);
  return { explicit, chosen: explicit || probe.best };
}

function renderEngineStatus() {
  const selected = renderMode === 'software' ? 'libx264' :
    encoderProbe ? selectHardwareEncoder(encoderProbe).chosen?.name || 'libx264' : null;
  return { mode: renderMode, selected, actual: { ...actualEngines },
    softwareFallback: renderMode === 'hardware' && (selected === 'libx264' || actualEngines.preview?.fallback === true) };
}

async function pickVideoEncodeArgs() {
  const softwareChoice = {
    inputArgs: [],
    filter: DEFAULT_PREVIEW_FILTER,
    args: SOFTWARE_ENCODE_ARGS,
    outputArgs: YUV420_OUTPUT_ARGS,
    encoder: 'libx264',
    hardware: false,
  };
  if (renderMode !== 'hardware') return softwareChoice;

  const probe = await probeEncoders();
  const { explicit, chosen } = selectHardwareEncoder(probe);
  if (hardwareDevice !== AUTO_HARDWARE_DEVICE && !explicit && !hardwareDeviceFallbackWarned) {
    term.logWarn('render', `selected hardware device unavailable (${hardwareDevice}) - using auto`);
    hardwareDeviceFallbackWarned = true;
  }
  if (!chosen) {
    if (!hardwareFallbackWarned) {
      term.logWarn('render', 'hardware mode selected but no hardware encoder available - using software');
      hardwareFallbackWarned = true;
    }
    return softwareChoice;
  }
  return {
    inputArgs: chosen.inputArgs || [],
    filter: chosen.previewFilter || DEFAULT_PREVIEW_FILTER,
    args: chosen.encodeArgs,
    outputArgs: chosen.outputArgs || [],
    encoder: chosen.name,
    hardware: true,
  };
}

// ── Image thumbs ──────────────────────────────────────────────────────

const videoInputFormats = 'mov,matroska,webm';
const imageInputFormats = 'jpeg_pipe,mjpeg,png_pipe,webp_pipe,gif,image2,mov,avif,heif';

function mediaInputArgs(formats, src) {
  return ['-filter_threads', '1', '-protocol_whitelist', 'file', '-format_whitelist', formats,
    '-max_pixels', '67108864', '-max_alloc', '134217728', '-threads', '2', '-i', src];
}

async function imageThumbFilter(src, original, width) {
  const scale = thumbScaleFilter(width);
  if (!needsColorProbe(original)) return scale;
  const data = await probeMedia(src, ['-select_streams', 'v:0', '-show_entries',
    'stream=color_transfer,color_primaries,color_space,pix_fmt']);
  const stream = data.streams?.[0];
  if (!['smpte2084', 'arib-std-b67'].includes(stream?.color_transfer)) return scale;

  // Honor declared colorimetry. Only fill missing HDR tags for BT.2100 inputs.
  const rgb = /^(gbr|rgb|bgr|argb|abgr)/.test(stream.pix_fmt);
  const primaries = !stream.color_primaries || stream.color_primaries === 'unknown' ? ':pin=2020' : '';
  const matrix = !rgb && (!stream.color_space || stream.color_space === 'unknown') ? ':min=2020_ncl' : '';
  // Resize before allocating float planes. Map a 1000-nit peak to SDR, then
  // encode sRGB with the limited-range BT.601 matrix expected by WebP readers.
  return [
    `zscale=w='min(iw,${normalizeThumbWidth(width)})':h=-2:f=lanczos:t=linear:npl=100${primaries}${matrix}`,
    'format=gbrpf32le', 'zscale=p=709', 'tonemap=mobius:param=0.3:peak=10:desat=0',
    'zscale=t=iec61966-2-1:m=470bg:r=limited:d=error_diffusion', 'format=yuv420p',
  ].join(',');
}

async function makeImageThumb(src, dest, width = DEFAULT_THUMB_WIDTH, original = src) {
  const filter = await imageThumbFilter(src, original, width);
  await runFfmpeg([
    '-hide_banner', '-loglevel', 'error',
    ...mediaInputArgs(imageInputFormats, src),
    '-vf', filter,
    '-frames:v', '1',
    ...WEBP_OUTPUT_ARGS,
    '-y', dest,
  ], 30000);
  return 'FFmpeg';
}

// ── Video thumb + preview ──────────────────────────────────────────────

function runVideoThumbFfmpeg(src, dest, seekSeconds, width = DEFAULT_THUMB_WIDTH) {
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (seekSeconds > 0) args.push('-ss', String(seekSeconds));
  args.push(
    ...mediaInputArgs(videoInputFormats, src),
    '-frames:v', '1',
    '-vf', thumbScaleFilter(width),
    ...WEBP_OUTPUT_ARGS,
    '-y', dest,
  );
  return runFfmpeg(args, 30000);
}

async function makeVideoThumb(src, dest, options = {}) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const runThumb = options.runVideoThumb || runVideoThumbFfmpeg;
  const width = normalizeThumbWidth(options.width);
  const seekSeconds = Number.isFinite(options.seekSeconds) ? Math.max(0, options.seekSeconds) : 1;
  // Frames near t=0 can be black or a title card; try the chosen moment first.
  // Some ffmpeg builds exit successfully without writing a frame when a short
  // video ends exactly at the seek position, so verify the output as well.
  if (seekSeconds > 0) {
    try {
      await runThumb(src, dest, seekSeconds, width);
      if (await hasRenderedOutput(dest)) return;
    } catch {}
    await fs.promises.unlink(dest).catch(() => {});
  }
  await runThumb(src, dest, 0, width);
}

function buildPreviewArgs(src, dest, choice, seekSeconds = 0) {
  const args = [
    '-hide_banner', '-loglevel', 'error',
    ...choice.inputArgs,
  ];
  if (seekSeconds > 0) args.push('-ss', String(seekSeconds));
  args.push(
    ...mediaInputArgs(videoInputFormats, src),
    '-t', '2',
    '-fpsmax', String(PREV_MAX_FPS),
    '-vf', choice.filter,
    ...choice.args,
    ...choice.outputArgs,
    '-an',
    '-movflags', '+faststart',
    '-y', dest,
  );
  return args;
}

const SOFTWARE_PREVIEW_CHOICE = {
  inputArgs: [],
  filter: DEFAULT_PREVIEW_FILTER,
  args: SOFTWARE_ENCODE_ARGS,
  outputArgs: YUV420_OUTPUT_ARGS,
  encoder: 'libx264',
  hardware: false,
};

async function makeVideoPreview(src, dest, options = {}) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const seekSeconds = Number.isFinite(options.seekSeconds) ? Math.max(0, options.seekSeconds) : 0;
  const chosen = await (options.pickVideoEncodeArgs || pickVideoEncodeArgs)();
  const run = options.runFfmpeg || runFfmpeg;
  const discardAttempt = () => fs.promises.unlink(dest).catch((err) => {
    if (err.code !== 'ENOENT') throw err;
  });
  const render = async (choice) => {
    let retriedAtZero = false;
    try {
      await run(buildPreviewArgs(src, dest, choice, seekSeconds), 60000);
    } catch (err) {
      if (choice.hardware || seekSeconds === 0) throw err;
      await discardAttempt();
      await run(buildPreviewArgs(src, dest, choice, 0), 60000);
      retriedAtZero = true;
    }
    // Short clip seek edge fallback to t=0
    if (!(await hasRenderedOutput(dest)) && seekSeconds > 0 && !retriedAtZero) {
      await discardAttempt();
      await run(buildPreviewArgs(src, dest, choice, 0), 60000);
    }
    if (!(await hasRenderedOutput(dest))) throw new Error('Empty preview output');
    // Validate hardware output inside the fallback boundary so a nonconforming
    // hardware encode falls back to software rather than entering backoff.
    if (choice.hardware) await validateArtifact('preview', dest, { skipChecksum: true });
    return choice;
  };
  try {
    return await render(chosen);
  } catch (err) {
    if (!chosen.hardware) throw err;
    // Transient or nonconforming hardware-encoder failure. Retry once in
    // software so we don't lock this file out via render-failure backoff.
    term.logWarn('render', `${chosen.encoder} failed (${err.message}) - retrying in software`);
    await discardAttempt();
    return await render(SOFTWARE_PREVIEW_CHOICE);
  }
}

// Bounded in-memory cache so 320w poster, 640w poster, and 2 s hover share
// one deterministic moment selection per source signature.
const videoMomentCache = new Map();
function getVideoMoment(source, pinnedPath) {
  const key = source.namespace + '/' + source.relative + '/' + source.signature.join('/');
  const cached = videoMomentCache.get(key);
  if (cached) return cached;
  const promise = selectVideoMoment(pinnedPath).catch(() => 0);
  videoMomentCache.set(key, promise);
  if (videoMomentCache.size > 2000) videoMomentCache.delete(videoMomentCache.keys().next().value);
  return promise;
}

// ── Background cache work ───────────────────────────────────────────────
const jobs = new BackgroundJobs(PREGENERATE_CONCURRENCY, RENDER_FAILURE_BACKOFF_MS, ['thumbnail', 'preview', 'rendition']);
const actualEngines = {};
let cache;

function isRenderConcurrency(value) { return Number.isInteger(value) && value >= 1 && value <= MAX_RENDER_WORKERS; }

function setRenderConcurrency(value) {
  jobs.setConcurrency(isRenderConcurrency(value) ? value : PREGENERATE_CONCURRENCY);
}

function getCache() {
  if (!cache) cache = new MediaCache(DATA_DIR);
  return cache;
}

function getCacheRevision() {
  return cache ? cache.revision : 0;
}

function entryFor(library, relative, category, options = {}) {
  const source = describeSource(library, relative);
  return source && cacheEntry(source, category, { mode: renderMode, device: hardwareDevice, width: options.width });
}

function activeEntriesFor(library, relative, category) {
  const source = describeSource(library, relative);
  if (!source) return null;
  if (category === 'thumbnail') {
    return THUMB_WIDTHS.map(width => cacheEntry(source, category, { width }));
  }
  return [cacheEntry(source, category, { mode: renderMode, device: hardwareDevice })];
}

async function maintainCache(root, canClean) {
  const library = libraryIdentity(root);
  const store = getCache();
  store.prepare(library);
  return store.survey({ cleanup: true, canClean, replacementFor: record => {
    if (record.source.namespace !== library.namespace) return null;
    return activeEntriesFor(library, record.source.relative, record.category);
  } });
}

function matchesAuthorizedSource(actual, expected) {
  return !expected || actual.relative === expected.relative && actual.signature.join('/') === expected.signature.join('/');
}

function lookup(root, relative, category, { exact = false, library = libraryIdentity(root), source, width, allowFallback = true } = {}) {
  const store = getCache();
  store.prepare(library);
  const targetWidth = category === 'thumbnail' ? normalizeThumbWidth(width) : undefined;
  const entry = entryFor(library, relative, category, { width: targetWidth });
  if (!entry || (exact && entry.source.relative !== relative) || !matchesAuthorizedSource(entry.source, source)) return null;
  const primary = store.open(entry);
  if (primary || !allowFallback) return primary;

  if (category === 'thumbnail') {
    // Serve the sibling WebP width if ready before falling back to v2.0.0 JPEG.
    const altWidth = targetWidth === 320 ? 640 : 320;
    const sibling = store.open(cacheEntry(entry.source, 'thumbnail', { width: altWidth }));
    if (sibling) return sibling;
  }

  for (const legacy of legacyEntriesFor(entry.source, category, { mode: renderMode, device: hardwareDevice, width: targetWidth })) {
    const file = store.open(legacy, { ext: legacy.ext });
    if (file) return file;
  }
  return null;
}

function lookupCompanionRendition(root, pair, { library = libraryIdentity(root), source: authorized } = {}) {
  const source = describeSource(library, pair.jxr.path);
  if (!source || source.relative !== pair.jxr.path || source.signature.join('/') !== pair.jxr.signature.join('/') ||
      !matchesAuthorizedSource(source, authorized)) return null;
  return getCache().open(cacheEntry(source, 'rendition', { companion: pair.png }));
}

function jpegXrStatus(root, relative) {
  const entry = entryFor(libraryIdentity(root), relative, 'rendition');
  if (!entry) return 'missing';
  return jobs.inBackoff(entry.key + '/' + getCache().generation('rendition')) ? 'unavailable' : 'pending';
}

async function renderEntry(store, library, root, entry, generation, currentRoot, companion) {
  const current = () => {
    try {
      if (!currentRoot() || libraryIdentity(root).namespace !== library.namespace) return false;
      const source = describeSource(library, entry.source.relative);
      if (!source || cacheEntry(source, entry.category, { mode: renderMode, device: hardwareDevice, width: entry.width, companion }).key !== entry.key) return false;
      if (!companion) return true;
      const png = describeSource(library, companion.path);
      return png?.relative === companion.path && png.signature.join('/') === companion.signature.join('/');
    } catch { return false; }
  };
  if (!current()) return false;
  let engine;
  const published = await store.publish(entry, generation, async (output, tmpDir) => {
    engine = await withPinnedSource(library, entry.source, async source => {
      const original = entry.source.relative;
      if (companion) {
        return withPinnedSource(library, { relative: companion.path, signature: companion.signature }, async png => {
          await runFfmpeg(['-v', 'error', '-xerror', '-f', 'png_pipe', '-protocol_whitelist', 'file',
            '-max_pixels', '33554432', '-threads', '1', '-i', png, '-map_metadata', '-1', '-frames:v', '1',
            '-pix_fmt', 'yuvj444p', '-q:v', '2', '-y', output], 20000);
          return 'Verified SDR companion';
        });
      }
      if (entry.category === 'preview') {
        const seekSeconds = await getVideoMoment(entry.source, source);
        return (await makeVideoPreview(source, output, { seekSeconds })).encoder;
      }
      if (/\.(mp4|webm|mov)$/i.test(original)) {
        const seekSeconds = await getVideoMoment(entry.source, source);
        await makeVideoThumb(source, output, { seekSeconds, width: entry.width });
        return 'FFmpeg';
      }
      if (path.extname(original).toLowerCase() === '.jxr') {
        const input = path.join(tmpDir, 'input.jxr');
        fs.symlinkSync(source, input);
        try { return await renderJpegXr(input, output, entry.category, tmpDir, { width: entry.width }); }
        finally { fs.unlinkSync(input); }
      }
      return await makeImageThumb(source, output, entry.width, original);
    });
    return engine;
  }, current);
  if (published) actualEngines[entry.category] = { engine,
    fallback: entry.category === 'preview' && renderMode === 'hardware' && engine === 'libx264' };
  return published;
}

function renderJob(store, library, root, entry, generation, currentRoot, companion) {
  return async () => {
    try { return await renderEntry(store, library, root, entry, generation, currentRoot, companion); }
    catch (error) {
      term.logError('render', entry.category + ' ' + term.shortPath(entry.source.relative) + ': ' + error.message);
      throw error;
    }
  };
}

async function pregenerate(capturesMap, root, { limit = Infinity, category, skip = () => false, selectCompanion = () => null, currentRoot = () => true,
  generations = new Map(getCache().generations) } = {}) {
  const store = getCache();
  const library = libraryIdentity(root);
  store.prepare(library);
  const files = Object.values(capturesMap).flat().sort(compareCaptures);
  // A bounded batch also limits queued closures when a large library is cold.
  let pending = [];
  let selected = 0;
  let i = 0;
  for (; i < files.length && selected < limit; i++) {
    if (i % 64 === 0) await new Promise(resolve => setImmediate(resolve));
    if (!currentRoot()) break;
    const file = files[i];
    if (skip(file)) continue;
    const source = describeSource(library, file.path);
    if (!source) continue;
    if (file.signature && source.signature.join('/') !== file.signature.join('/')) continue;
    let scheduled = false;
    const kinds = ['thumbnail'];
    if (file.type === 'video') kinds.push('preview');
    if (/\.jxr$/i.test(source.relative)) kinds.push('rendition');
    for (const kind of kinds) {
      if (category && category !== kind) continue;
      const companion = kind === 'rendition' ? selectCompanion(file.path) : null;
      if (companion && store.has(cacheEntry(source, kind))) continue;
      const entries = kind === 'thumbnail'
        ? THUMB_WIDTHS.map(width => cacheEntry(source, kind, { width }))
        : [cacheEntry(source, kind, { mode: renderMode, device: hardwareDevice, companion })];
      const generation = generations.get(kind);
      for (const entry of entries) {
        const jobKey = entry.key + '/' + generation;
        if (generation !== store.generation(kind) || store.clearing.has(kind) || store.has(entry) || jobs.inBackoff(jobKey)) continue;
        scheduled = true;
        const run = renderJob(store, library, root, entry, generation, currentRoot, companion);
        pending.push(jobs.schedule(jobKey, run, { kind, retryable: true }).catch(() => {}));
      }
    }
    if (scheduled) selected++;
    if (pending.length >= 2 * jobs.concurrency) {
      await Promise.all(pending);
      pending = [];
    }
  }
  await Promise.all(pending);
  return currentRoot() && i < files.length;
}

async function getImageMeta(src) {
  try {
    const data = await probeMedia(src, ['-select_streams', 'v:0', '-show_entries', 'stream=width,height']);
    const stream = data?.streams?.[0];
    return stream?.width && stream.height ? { width: stream.width, height: stream.height } : null;
  } catch { return null; }
}

module.exports = {
  getCache,
  getCacheRevision,
  getMediaWorkerStatus: () => jobs.report(),
  setMediaWorkersPaused: paused => jobs.setPaused(paused),
  retryFailedRenders: () => jobs.retryFailed(),
  isRenderConcurrency,
  setRenderConcurrency,
  MAX_RENDER_WORKERS,
  renderEngineStatus,
  maintainCache,
  lookup,
  jpegXrStatus,
  lookupCompanionRendition,
  setRenderMode,
  getHardwareDevice,
  getRenderCapabilities,
  probeJpegXr,
  pregenerate,

  getImageMeta,
  _test: {
    findVaapiDevices,
    getGpuEncoders,
    invalidateEncoderProbe,
    runEncoderProbe,
    makeImageThumb,
    makeVideoThumb,
    makeVideoPreview,
  },
};
