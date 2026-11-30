// Encoder probes expire after five minutes or a render-mode change.

const path = require('path');
const fs = require('fs');
const { BackgroundJobs } = require('./lib/background-jobs');
const { MediaCache } = require('./lib/media-cache');
const { libraryIdentity, describeSource, withPinnedSource, cacheEntry } = require('./lib/cache-identity');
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

const THUMB_SIZE = 480;
const PREV_W = THUMB_SIZE;

function readPositiveIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const MAX_RENDER_WORKERS = 8;
const PREGENERATE_CONCURRENCY = Math.max(1, Math.min(MAX_RENDER_WORKERS, readPositiveIntEnv('PREGENERATE_CONCURRENCY', 3)));
const RENDER_FAILURE_BACKOFF_MS = readPositiveIntEnv('RENDER_FAILURE_BACKOFF_MS', 30 * 60 * 1000);

const DEFAULT_PREVIEW_FILTER = `scale=${PREV_W}:-2:flags=bicubic`;
// mjpeg requires even dims for yuvj420p output.
const THUMB_SCALE_FILTER =
  `scale='min(iw,${THUMB_SIZE})':'min(ih,${THUMB_SIZE})':` +
  `force_original_aspect_ratio=decrease:force_divisible_by=2`;
const SOFTWARE_ENCODE_ARGS = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '26'];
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
let renderMode = 'software';
let hardwareDevice = AUTO_HARDWARE_DEVICE;
const ENCODER_PROBE_TTL_MS = 5 * 60 * 1000;

function invalidateEncoderProbe() {
  encoderProbeGeneration++;
  encoderProbe = null;
  encoderProbeAt = 0;
  encoderProbeInFlight = null;
}

async function runEncoderProbe() {
  const mediaTools = await probeMediaTools();
  let listStdout = '';
  if (mediaTools.ffmpeg.available) {
    listStdout = await new Promise((resolve) => {
      execFile('ffmpeg', ['-hide_banner', '-encoders'], { timeout: 5000 },
        (err, out) => resolve(err ? '' : out));
    });
  }
  const candidates = getGpuEncoders().filter((e) =>
    new RegExp('\\s' + e.name + '\\s', 'i').test(listStdout));

  // Serial - concurrent hardware initializations can interfere with each other.
  const available = [];
  for (const enc of candidates) {
    const result = await testEncoder(enc);
    if (result.ok) {
      available.push(enc);
      term.logInfo('render', `${term.badge('HW', 'success')} ${enc.label} (${enc.name}) available`);
    } else {
      term.logInfo('render', `${term.badge('SKIP', 'muted')} ${enc.label} (${enc.name}) ${result.reason}`);
    }
  }

  const best = available[0] || null;
  const result = {
    platform: getPlatformInfo(),
    mediaTools,
    available,
    best,
    recommendedMode: best ? 'hardware' : 'software',
  };
  if (best) term.logSuccess('render', `${term.badge('HW', 'success')} selected ${best.label} (${best.name})`);
  else term.logInfo('render', `${term.badge('SW', 'muted')} no hardware encoder available - software only`);
  return result;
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
        encoderProbeAt = now;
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
  renderMode = (mode === 'hardware' || mode === 'gpu') ? 'hardware' : 'software';
  if (device !== undefined) {
    const trimmed = typeof device === 'string' ? device.trim() : '';
    hardwareDevice = trimmed || AUTO_HARDWARE_DEVICE;
  }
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

async function makeImageThumb(src, dest) {
  await runFfmpeg([
    '-hide_banner', '-loglevel', 'error',
    ...mediaInputArgs(imageInputFormats, src),
    '-vf', THUMB_SCALE_FILTER,
    '-frames:v', '1',
    '-q:v', '4',
    '-f', 'image2',
    '-y', dest,
  ], 30000);
  return 'FFmpeg';
}

// ── Video thumb + preview ──────────────────────────────────────────────

function runVideoThumbFfmpeg(src, dest, seekSeconds) {
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (seekSeconds > 0) args.push('-ss', String(seekSeconds));
  args.push(
    ...mediaInputArgs(videoInputFormats, src),
    '-frames:v', '1',
    '-vf', THUMB_SCALE_FILTER,
    '-q:v', '4',
    '-y', dest,
  );
  return runFfmpeg(args, 30000);
}

async function makeVideoThumb(src, dest, options = {}) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const runThumb = options.runVideoThumb || runVideoThumbFfmpeg;
  // Frames near t=0 can be black or a title card; try t=1s first.
  // Some ffmpeg builds exit successfully without writing a frame when a short
  // video ends exactly at the seek position, so verify the output as well.
  try {
    await runThumb(src, dest, 1);
    if (await hasRenderedOutput(dest)) return;
  } catch {}
  await fs.promises.unlink(dest).catch(() => {});
  await runThumb(src, dest, 0);
}

function buildPreviewArgs(src, dest, choice) {
  return [
    '-hide_banner', '-loglevel', 'error',
    ...choice.inputArgs,
    ...mediaInputArgs(videoInputFormats, src),
    '-t', '2',
    '-vf', choice.filter,
    ...choice.args,
    ...choice.outputArgs,
    '-an',
    '-movflags', '+faststart',
    '-y', dest,
  ];
}

const SOFTWARE_PREVIEW_CHOICE = {
  inputArgs: [],
  filter: DEFAULT_PREVIEW_FILTER,
  args: SOFTWARE_ENCODE_ARGS,
  outputArgs: YUV420_OUTPUT_ARGS,
  encoder: 'libx264',
  hardware: false,
};

async function makeVideoPreview(src, dest) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const chosen = await pickVideoEncodeArgs();
  try {
    await runFfmpeg(buildPreviewArgs(src, dest, chosen), 60000);
    return chosen;
  } catch (err) {
    if (!chosen.hardware) throw err;
    // Transient hardware-encoder failure (e.g. NVENC session-limit while a game
    // is recording). Retry once in software so we don't lock this file out of
    // preview generation via the render-failure backoff.
    term.logWarn('render', `${chosen.encoder} failed (${err.message}) - retrying in software`);
    await runFfmpeg(buildPreviewArgs(src, dest, SOFTWARE_PREVIEW_CHOICE), 60000);
    return SOFTWARE_PREVIEW_CHOICE;
  }
}

// ── Background cache work ───────────────────────────────────────────────
const { Migration } = require('./lib/cache-migration');
const migration = new Migration();

function migrateLegacy(root, currentRoot, generations) {
  return migration.run({ store: getCache(), root, currentRoot, generations, entryFor,
    runJob: (key, work) => jobs.schedule(key, work, { kind: 'migration' }),
    log: status => term.logInfo('migration', JSON.stringify(status)) });
}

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

function entryFor(library, relative, category) {
  const source = describeSource(library, relative);
  return source && cacheEntry(source, category, { mode: renderMode, device: hardwareDevice });
}

async function maintainCache(root, canClean) {
  const library = libraryIdentity(root);
  const store = getCache();
  store.prepare(library);
  return store.survey({ cleanup: true, canClean, replacementFor: record => {
    if (record.source.namespace !== library.namespace) return null;
    return entryFor(library, record.source.relative, record.category);
  } });
}

function matchesAuthorizedSource(actual, expected) {
  return !expected || actual.relative === expected.relative && actual.signature.join('/') === expected.signature.join('/');
}

function lookup(root, relative, category, { exact = false, library = libraryIdentity(root), source } = {}) {
  getCache().prepare(library);
  const entry = entryFor(library, relative, category);
  if (!entry || (exact && entry.source.relative !== relative) || !matchesAuthorizedSource(entry.source, source)) return null;
  return getCache().open(entry);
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
      if (!source || cacheEntry(source, entry.category, { mode: renderMode, device: hardwareDevice, companion }).key !== entry.key) return false;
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
      if (entry.category === 'preview') return (await makeVideoPreview(source, output)).encoder;
      if (/\.(mp4|webm|mov)$/i.test(original)) {
        await makeVideoThumb(source, output);
        return 'FFmpeg';
      }
      if (path.extname(original).toLowerCase() === '.jxr') {
        const input = path.join(tmpDir, 'input.jxr');
        fs.symlinkSync(source, input);
        try { return await renderJpegXr(input, output, entry.category, tmpDir); }
        finally { fs.unlinkSync(input); }
      }
      return await makeImageThumb(source, output);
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
      const entry = cacheEntry(source, kind, { mode: renderMode, device: hardwareDevice, companion });
      const generation = generations.get(kind);
      const jobKey = entry.key + '/' + generation;
      if (generation !== store.generation(kind) || store.clearing.has(kind) || store.has(entry) || jobs.inBackoff(jobKey)) continue;
      scheduled = true;
      const run = renderJob(store, library, root, entry, generation, currentRoot, companion);
      pending.push(jobs.schedule(jobKey, run, { kind, retryable: true }).catch(() => {}));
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
  getMediaWorkerStatus: () => jobs.report(),
  setMediaWorkersPaused: paused => jobs.setPaused(paused),
  retryFailedRenders: () => jobs.retryFailed(),
  isRenderConcurrency,
  setRenderConcurrency,
  MAX_RENDER_WORKERS,
  renderEngineStatus,
  migration,
  migrateLegacy,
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
    makeImageThumb,
    makeVideoThumb,
  },
};
