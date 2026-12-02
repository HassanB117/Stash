const { execFile } = require('node:child_process');
const { probeMedia } = require('./media-probe');

const SAMPLE_W = 64;
const SAMPLE_H = 36;
const SAMPLE_BYTES = SAMPLE_W * SAMPLE_H * 3;
const VIDEO_INPUT_FORMATS = 'mov,matroska,webm';

function round2(n) {
  return Math.max(0, Math.round(n * 100) / 100);
}

// Choose up to 4 inexpensive candidate timestamps. When a clip is long enough,
// keep candidates at least 2 seconds before the end so the 2 s hover preview
// starts on the exact same frame as the poster without cutting short.
function candidateTimestamps(duration) {
  if (!Number.isFinite(duration) || duration <= 0.6) return [0];
  let raw;
  if (duration <= 2.2) {
    raw = [0, duration * 0.25, duration * 0.5];
  } else if (duration < 4.5) {
    const maxStart = Math.max(0, duration - 2);
    raw = [Math.min(0.25, maxStart), Math.min(1.0, maxStart), maxStart];
  } else {
    const maxStart = Math.max(0, duration - 2);
    raw = [0.25, 1.5, 3.0, Math.min(5.0, maxStart)];
  }
  const seen = new Set();
  const out = [];
  for (const t of raw) {
    const v = round2(Math.min(t, Math.max(0, duration - 0.1)));
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out.length ? out : [0];
}

// Evaluate a 64x36 RGB24 frame for brightness, contrast, local detail, and
// color richness. Distinguishes black/blank fade frames from dark gameplay
// (which preserves edge detail and highlight/HUD luma in p95Luma).
function scoreRgbFrame(buf, width = SAMPLE_W, height = SAMPLE_H) {
  const pixels = width * height;
  if (!buf || buf.length < pixels * 3) return null;
  const luma = new Uint8Array(pixels);
  const hist = new Uint32Array(256);
  let sumLuma = 0;
  let sumSpread = 0;

  for (let i = 0, p = 0; i < pixels; i++, p += 3) {
    const r = buf[p];
    const g = buf[p + 1];
    const b = buf[p + 2];
    const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    luma[i] = y;
    hist[y]++;
    sumLuma += y;
    sumSpread += Math.max(r, g, b) - Math.min(r, g, b);
  }

  const meanLuma = sumLuma / pixels;
  let sqDiff = 0;
  let edgeSum = 0;
  let edgeCount = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const d = luma[idx] - meanLuma;
      sqDiff += d * d;
      if (x + 1 < width) {
        edgeSum += Math.abs(luma[idx] - luma[idx + 1]);
        edgeCount++;
      }
      if (y + 1 < height) {
        edgeSum += Math.abs(luma[idx] - luma[idx + width]);
        edgeCount++;
      }
    }
  }

  const lumaStd = Math.sqrt(sqDiff / pixels);
  const edgeEnergy = edgeCount ? edgeSum / edgeCount : 0;
  const colorSpread = sumSpread / pixels;

  // 95th-percentile luma catches HUD text, torches, and bright detail inside
  // dark gameplay scenes while still flagging solid-black/near-black fades.
  const target = Math.floor(pixels * 0.95);
  let acc = 0;
  let p95Luma = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) {
      p95Luma = v;
      break;
    }
  }

  const nearBlack = p95Luma < 24 && lumaStd < 10;
  const nearBlank = lumaStd < 8 && edgeEnergy < 3.5;
  const blank = nearBlack || nearBlank;
  const usableEarly = !blank && p95Luma >= 45 && lumaStd >= 20 && edgeEnergy >= 7;

  let score =
    Math.min(lumaStd, 70) * 1.4 +
    Math.min(edgeEnergy, 40) * 1.8 +
    Math.min(p95Luma, 220) * 0.25 +
    Math.min(colorSpread, 60) * 0.3;
  if (nearBlack) score -= 80;
  else if (nearBlank) score -= 50;

  return { meanLuma, p95Luma, lumaStd, edgeEnergy, colorSpread, blank, usableEarly, score };
}

function sampleVideoFrame(src, seekSeconds) {
  return new Promise((resolve) => {
    const args = ['-hide_banner', '-loglevel', 'error'];
    if (seekSeconds > 0) args.push('-ss', String(seekSeconds));
    args.push(
      '-filter_threads', '1',
      '-protocol_whitelist', 'file',
      '-format_whitelist', VIDEO_INPUT_FORMATS,
      '-max_pixels', '67108864',
      '-max_alloc', '134217728',
      '-threads', '1',
      '-i', src,
      '-frames:v', '1',
      '-vf', `scale=${SAMPLE_W}:${SAMPLE_H}:flags=fast_bilinear`,
      '-pix_fmt', 'rgb24',
      '-f', 'rawvideo',
      'pipe:1',
    );
    execFile('ffmpeg', args, {
      encoding: 'buffer',
      timeout: 8000,
      killSignal: 'SIGKILL',
      maxBuffer: SAMPLE_BYTES * 4,
    }, (err, stdout) => {
      if (err || !stdout || stdout.length < SAMPLE_BYTES) return resolve(null);
      resolve(stdout.subarray(0, SAMPLE_BYTES));
    });
  });
}

async function probeDuration(src) {
  try {
    const data = await probeMedia(src, ['-show_entries', 'format=duration']);
    const d = Number(data?.format?.duration);
    return Number.isFinite(d) && d > 0 ? d : null;
  } catch {
    return null;
  }
}

async function selectVideoMoment(src, options = {}) {
  const getDuration = options.getDuration || probeDuration;
  const sample = options.sampleFrame || sampleVideoFrame;
  const duration = options.duration !== undefined ? options.duration : await getDuration(src);
  const candidates = candidateTimestamps(duration);
  if (candidates.length === 1) return candidates[0];

  let bestTime = candidates[0];
  let bestScore = -Infinity;

  for (let i = 0; i < candidates.length; i++) {
    const t = candidates[i];
    const buf = await sample(src, t);
    const metrics = scoreRgbFrame(buf);
    if (!metrics) continue;
    // Fast path: when the first candidate is clearly rich and non-blank, skip
    // remaining seeks to keep large-library generation inexpensive.
    if (i === 0 && metrics.usableEarly) return t;
    if (metrics.score > bestScore) {
      bestScore = metrics.score;
      bestTime = t;
    }
  }

  return bestTime;
}

module.exports = {
  SAMPLE_W,
  SAMPLE_H,
  candidateTimestamps,
  scoreRgbFrame,
  selectVideoMoment,
};
