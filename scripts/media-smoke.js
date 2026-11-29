const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-media-smoke-'));
const dataDir = path.join(tempRoot, 'state with spaces');
const capturesDir = path.join(tempRoot, 'captures');
const gameDir = path.join(capturesDir, 'Cross Platform Game');
const source = path.join(gameDir, 'sample clip.mp4');
const requireJpegXr = process.argv.includes('--require-jpeg-xr');
process.env.STASH_DATA_DIR = dataDir;
process.env.NO_COLOR = '1';

async function main() {
  fs.mkdirSync(gameDir, { recursive: true });
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25',
    '-t', '1',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-y', source,
  ], { stdio: 'inherit' });

  const runtime = require('../lib/runtime');
  runtime.assertDirectoryWritable(runtime.DATA_DIR);
  const thumbs = require('../thumbs');
  thumbs.setRenderMode('software', 'auto');

  const stat = fs.statSync(source);
  const relPath = 'Cross Platform Game/sample clip.mp4';
  const captures = {
    'Cross Platform Game': [{
      name: 'sample clip.mp4',
      path: relPath,
      type: 'video',
      mtime: stat.mtimeMs,
    }],
  };
  const sources = new Map([[relPath, source]]);
  if (requireJpegXr) {
    const { decodeJpegXr, JPEG_XR_TEST_IMAGE } = require('../lib/jpeg-xr');
    const testSource = path.join(gameDir, 'sample capture.jxr');
    const intermediate = path.join(dataDir, 'fallback output.tif');
    fs.copyFileSync(JPEG_XR_TEST_IMAGE, testSource);
    await decodeJpegXr(testSource, intermediate);
    assert.deepEqual(await thumbs.getImageMeta(intermediate), { width: 32, height: 24 });

    const jpegXrPath = 'Cross Platform Game/sample capture.jxr';
    sources.set(jpegXrPath, testSource);
    captures['Cross Platform Game'].push({
      name: 'sample capture.jxr', path: jpegXrPath, type: 'image', mtime: fs.statSync(testSource).mtimeMs,
    });
  }
  await thumbs.pregenerateOnce(captures, (value) => sources.get(value), sources.size);

  const thumb = thumbs.thumbAbsPath(relPath);
  const preview = thumbs.previewAbsPath(relPath);
  assert.ok(fs.statSync(thumb).size > 0, 'thumbnail should be generated');
  assert.ok(fs.statSync(preview).size > 0, 'preview should be generated');
  const meta = await thumbs.getImageMeta(source);
  assert.deepEqual(meta, { width: 320, height: 240 });
  if (requireJpegXr) {
    const { JPEG_XR_TEST_IMAGE } = require('../lib/jpeg-xr');
    const jxr = 'Cross Platform Game/sample capture.jxr';
    assert.deepEqual(await thumbs.getImageMeta(thumbs.thumbAbsPath(jxr)), { width: 32, height: 24 });
    assert.deepEqual(fs.readFileSync(sources.get(jxr)), fs.readFileSync(JPEG_XR_TEST_IMAGE));
    const corrupt = path.join(gameDir, 'invalid.jxr');
    fs.writeFileSync(corrupt, 'invalid JPEG XR');
    await assert.rejects(thumbs._test.makeImageThumb(corrupt, path.join(dataDir, 'invalid.jpg')), /JPEG XR thumbnail failed/);
  }
  process.stdout.write(`Media smoke test passed on ${runtime.getPlatformInfo().label}.\n`);
}

main().catch((err) => {
  process.stderr.write(`Media smoke test failed: ${err.message}\n`);
  process.exitCode = 1;
}).finally(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});
