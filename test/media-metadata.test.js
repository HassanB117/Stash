const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MetadataCache, normalizeProbe, readMetadata } = require('../lib/media-metadata');

test('normalizeProbe distinguishes frame rates, rates by scope, color signaling and absent audio', () => {
  const streams = [{ codec_type: 'video', disposition: { attached_pic: 1 } }, {
    codec_type: 'video', codec_name: 'hevc', width: 3840, height: 2160, pix_fmt: 'yuv420p10le',
    avg_frame_rate: '24000/1001', r_frame_rate: '30/1', color_transfer: 'smpte2084', bit_rate: '3200000',
  }, { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 }];
  const format = { format_name: 'mov,mp4', bit_rate: '3650000', duration: '12.25' };
  const meta = normalizeProbe({ streams, format }, true);
  assert.equal(meta.averageFrameRate, 24000 / 1001);
  assert.equal(meta.nominalFrameRate, 30);
  assert.equal(meta.streamBitrate, 3200000);
  assert.equal(meta.containerBitrate, 3650000);
  assert.equal(meta.dynamicRange, 'HDR (PQ)');
  assert.equal(meta.bitDepth, 10);
  assert.deepEqual(meta.audio, { codec: 'aac', sampleRate: 48000, channels: 2 });
  assert.equal(normalizeProbe({ streams: [streams[1]] }, true).audio, undefined);
  assert.equal(normalizeProbe({ streams: [streams[0]] }, true), null);
});

test('real source probes describe a silent variable-rate clip, PNG and linear JPEG XR', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-metadata-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const video = path.join(temp, 'clip.mp4');
  const withAudio = path.join(temp, 'audio.mp4');
  const png = path.join(temp, 'photo.png');
  const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=30', ...args]);
  ff('-t', '0.8', '-vf', "select='not(mod(n,5))+not(mod(n,7))'", '-fps_mode', 'vfr', '-c:v', 'libx264', video);
  ff('-frames:v', '1', '-threads', '1', png);
  ff('-f', 'lavfi', '-i', 'sine=sample_rate=48000', '-t', '0.3', '-c:v', 'libx264', '-c:a', 'aac', withAudio);
  const clip = await readMetadata(video, 'clip.mp4', true);
  assert.equal(clip.codec, 'h264');
  assert.equal(clip.container, 'MP4');
  assert.equal(clip.width, 64);
  assert.ok(clip.durationSeconds);
  assert.notEqual(clip.averageFrameRate, clip.nominalFrameRate);
  assert.equal(clip.audio, undefined);
  assert.deepEqual((await readMetadata(withAudio, 'audio.mp4', true)).audio,
    { codec: 'aac', channels: 1, sampleRate: 48000 });
  const still = await readMetadata(png, 'photo.png', false);
  assert.equal(still.format, 'png');
  assert.equal(still.bitDepth, 8);
  assert.equal(still.embeddedCreation, undefined);
  const xr = await readMetadata(path.join(__dirname, '../lib/fixtures/jpeg-xr-scrgb.jxr'), 'original.jxr', false);
  assert.equal(xr.bitDepth, 16);
  assert.equal(xr.colorProfile, 'Linear scRGB');
  assert.equal(xr.dynamicRange, undefined);
  fs.writeFileSync(video, 'broken file');
  await assert.rejects(() => readMetadata(video, 'clip.mp4', true));
});

test('parallel callers share one probe per signature and failed probes retry after expiry', async () => {
  let now = 0;
  let runs = 0;
  const cache = new MetadataCache(2, () => now);
  const probe = async () => { runs++; return { width: 64 }; };
  await Promise.all(Array.from({ length: 32 }, () => cache.read('initial', probe)));
  await cache.read('initial', probe);
  assert.equal(runs, 1);
  await cache.read('changed', probe);
  assert.equal(runs, 2);
  assert.equal(await cache.read('failed', () => { throw Error('missing'); }), null);
  assert.equal(await cache.read('failed', probe), null);
  now += 30001;
  assert.deepEqual(await cache.read('failed', probe), { width: 64 });
  assert.equal(runs, 3);
  assert.equal(cache.records.size, 2);
});
