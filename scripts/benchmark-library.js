// Run inside a Linux app image from /app: node /path/to/benchmark-library.js 10000
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const { once } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');

const count = Number(process.argv[2]);
const flags = new Set(process.argv.slice(3));
const serve = flags.has('--serve');
const measureRendering = flags.has('--render');
const measureMigration = flags.has('--migration');
const largerMedia = flags.has('--large-media');
const mediaSize = largerMedia ? '960x540' : '320x180';
const seedPath = [...flags].find(flag => flag.startsWith('--sources='))?.slice('--sources='.length);
assert.equal(process.platform, 'linux');
assert.ok(Number.isInteger(count) && count >= 100 && count <= 10000,
  'Provide a capture count between 100 and 10000');
const appRequire = createRequire(path.join(process.cwd(), 'package.json'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'stash-library-benchmark-'));
const root = path.join(work, 'captures');
const state = path.join(work, 'state');
const epoch = Date.UTC(2025, 0, 1);
const frame = path.join(seedPath || work, 'frame.jpg');
const clip = path.join(seedPath || work, 'clip.mp4');

function ffmpeg(...args) {
  childProcess.execFileSync('ffmpeg', ['-v', 'error', ...args], { timeout: 30000, maxBuffer: 256 * 1024 });
}

function populate() {
  fs.mkdirSync(state);
  fs.mkdirSync(root);
  for (let i = 0; i < 8; i++) fs.mkdirSync(path.join(root, 'Game ' + i + ' - PC'));
  if (!seedPath) {
    const source = ['-f', 'lavfi', '-i', `testsrc2=size=${mediaSize}:rate=12`];
    ffmpeg(...source, '-frames:v', '1', '-threads', '1', frame);
    ffmpeg(...source, '-t', largerMedia ? '2' : '1', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', clip);
  }
  const sources = { jpg: fs.readFileSync(frame), mp4: fs.readFileSync(clip) };

  function addCapture(index) {
    const game = index < Math.floor(count * 0.6) ? 0 : 1 + index % 7;
    const instant = new Date(epoch + index * 360000);
    const stamp = instant.toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-');
    const extension = index % 10 === 0 ? 'mp4' : 'jpg';
    const relative = `Game ${game} - PC/Capture ${stamp}Z.${extension}`;
    const file = path.join(root, relative);
    fs.writeFileSync(file, sources[extension]);
    fs.utimesSync(file, instant, instant);
    return relative;
  }

  for (let index = 0; index < count; index++) addCapture(index);
  const bcrypt = appRequire('bcryptjs');
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({
    username: 'benchmark', passwordHash: bcrypt.hashSync('benchmark-fixture', 4),
    capturesPath: root, renderMode: 'software', captureTimezone: 'UTC',
  }));
  return addCapture;
}

function treeBytes(directory) {
  return fs.readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile())
    .reduce((sum, entry) => sum + fs.statSync(path.join(entry.parentPath, entry.name)).size, 0);
}

function measureStatConcurrency() {
  const lstat = fs.promises.lstat;
  let active = 0;
  let peak = 0;
  fs.promises.lstat = async (file, ...args) => {
    if (typeof file !== 'string' || !file.startsWith(root + path.sep)) return lstat(file, ...args);
    peak = Math.max(peak, ++active);
    try { return await lstat(file, ...args); }
    finally { active--; }
  };
  return () => peak;
}

function countMediaProcesses() {
  const programs = { ffmpeg: 0, ffprobe: 0 };
  const execFile = childProcess.execFile;
  const firstStartedAt = {};
  const track = program => {
    if (!Object.hasOwn(programs, program)) return;
    programs[program]++;
    firstStartedAt[program] ??= performance.now();
  };
  childProcess.execFile = (program, ...args) => {
    track(program);
    return execFile(program, ...args);
  };
  childProcess.execFile[promisify.custom] = (program, ...args) => {
    track(program);
    return promisify(execFile)(program, ...args);
  };
  return { programs, firstStartedAt };
}

function round(value) { return Number(value.toFixed(2)); }

async function benchmark(server, addCapture, peakStats, media) {
  const base = `http://127.0.0.1:${server.address().port}`;
  const csrf = await fetch(base + '/api/csrf');
  const login = await fetch(base + '/login', {
    method: 'POST', headers: {
      Cookie: csrf.headers.get('set-cookie').split(';')[0],
      'Content-Type': 'application/json', 'X-CSRF-Token': (await csrf.json()).csrfToken,
    }, body: JSON.stringify({ username: 'benchmark', password: 'benchmark-fixture' }),
  });
  assert.equal(login.status, 200, await login.text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const captures = '/api/captures';
  const recent = captures + '/recent?view=gallery&limit=120';

  async function get(endpoint) {
    const started = performance.now();
    const response = await fetch(base + endpoint, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200, endpoint);
    const body = await response.text();
    const parsed = JSON.parse(body);
    return { ms: round(performance.now() - started), bytes: Buffer.byteLength(body), parsed };
  }

  async function median(endpoint) {
    const samples = [];
    for (let i = 0; i < 9; i++) samples.push((await get(endpoint)).ms);
    return samples.sort((a, b) => a - b)[4];
  }

  const idleRss = process.memoryUsage().rss;
  const first = await get(recent);
  assert.equal(first.parsed.total, count);
  const warmRecent = await median(recent);
  const deepRecent = await median(recent + '&offset=' + (count - 100));
  const map = await get(captures + '?view=gallery');
  assert.equal(Object.values(map.parsed).reduce((sum, items) => sum + items.length, 0), count);
  assert.equal(map.parsed['Game 0 - PC'].length, Math.floor(count * 0.6));
  const warmVersion = await median(captures + '/version?view=gallery');
  const original = first.parsed.items[0];
  const metadata = '/api/file-meta?path=' + encodeURIComponent(original.path);
  const before = { ...media.programs };
  await Promise.all(Array.from({ length: 4 }, () => get(metadata)));
  const warmMetadata = await median(metadata);
  const repeatedMetadataProcesses = Object.fromEntries(Object.entries(media.programs)
    .map(([program, value]) => [program, value - before[program]]));
  const added = addCapture(count);
  const change = await get(recent + '&refresh=1');
  assert.equal(change.parsed.total, count + 1);
  assert.equal(change.parsed.items[0].path, added);
  console.log(JSON.stringify({ count, mediaSize, firstMs: first.ms, addAndRescanMs: change.ms,
    warmRecentMs: warmRecent, deepRecentMs: deepRecent, warmVersionMs: warmVersion,
    recentBytes: first.bytes, fullListingMs: map.ms, fullListingBytes: map.bytes,
    idleRssMiB: round(idleRss / 1048576), loadedRssMiB: round(process.memoryUsage().rss / 1048576),
    peakScanStats: peakStats(), warmMetadataMs: warmMetadata, repeatedMetadataProcesses,
  }));
  if (measureRendering) await benchmarkRendering(map.parsed, media);
}

async function benchmarkRendering(captures, { programs, firstStartedAt }) {
  const renderer = appRequire('./thumbs');
  const selected = 24;
  const legacy = typeof renderer.pregenerateOnce === 'function';
  const render = legacy
    ? games => renderer.pregenerateOnce(games, relative => path.join(root, relative), selected)
    : games => renderer.pregenerate(games, root, { limit: selected });
  const outputCount = () => legacy
    ? fs.readdirSync(path.join(state, 'thumbs'), { recursive: true }).filter(file => /\.(?:jpg|mp4)$/.test(file)).length
    : ['thumbnail', 'preview'].reduce((total, category) => total +
      fs.readdirSync(path.join(state, 'media-cache-v2', category)).filter(file => /^[a-f0-9]{64}$/.test(file)).length, 0);

  const initial = { ...programs };
  delete firstStartedAt.ffmpeg;
  const startedAt = performance.now();
  let peakWorkers = 0;
  const timer = setInterval(() => {
    peakWorkers = Math.max(peakWorkers, renderer.getMediaWorkerStatus?.().active || 0);
  }, 1);
  try { await render(captures); } finally { clearInterval(timer); }
  const elapsed = performance.now() - startedAt;
  const outputs = outputCount();
  assert.equal(outputs, 26);
  const firstEncodeAt = firstStartedAt.ffmpeg;
  assert.ok(firstEncodeAt !== undefined);
  const newest = Object.values(captures).flat().sort((a, b) => b.mtime - a.mtime).slice(0, selected);
  const paths = new Set(newest.map(file => file.path));
  const warmBatch = Object.fromEntries(Object.entries(captures).map(([game, files]) =>
    [game, files.filter(file => paths.has(file.path))]));
  const rendered = { ...programs };
  const warmStartedAt = performance.now();
  await render(warmBatch);
  const warmMs = performance.now() - warmStartedAt;
  console.log(JSON.stringify({ count, selected, outputs, firstEncodeMs: round(firstEncodeAt - startedAt),
    renderMs: round(elapsed), outputsPerSecond: round(outputs * 1000 / elapsed),
    ffmpeg: rendered.ffmpeg - initial.ffmpeg, ffprobe: rendered.ffprobe - initial.ffprobe,
    peakWorkers: legacy ? null : peakWorkers, warmPassMs: round(warmMs),
    warmFFmpeg: programs.ffmpeg - rendered.ffmpeg, warmFFprobe: programs.ffprobe - rendered.ffprobe,
    cacheBytes: treeBytes(path.join(state, legacy ? 'thumbs' : 'media-cache-v2')),
  }));
}

async function benchmarkMigration() {
  const { namesFor } = appRequire('./lib/cache-migration');
  const { migrateLegacy, migration, pregenerate, getCache } = appRequire('./thumbs');
  const imageThumb = path.join(work, 'image-thumb.jpg');
  const clipThumb = path.join(work, 'clip-thumb.jpg');
  const preview = path.join(work, 'clip-preview.mp4');
  const scale = "scale='min(iw,480)':-2";
  ffmpeg('-i', frame, '-vf', scale, '-frames:v', '1', '-q:v', '4', imageThumb);
  ffmpeg('-ss', largerMedia ? '1' : '0', '-i', clip, '-vf', scale, '-frames:v', '1', '-q:v', '4', clipThumb);
  ffmpeg('-i', clip, '-t', '2', '-vf', 'scale=480:-2:flags=bicubic', '-c:v', 'libx264',
    '-preset', 'fast', '-crf', '26', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', preview);

  const newest = fs.readdirSync(root).flatMap(game => fs.readdirSync(path.join(root, game)).map(name => ({
    game, path: game + '/' + name, type: name.endsWith('.mp4') ? 'video' : 'image',
    mtime: fs.statSync(path.join(root, game, name)).mtimeMs,
  }))).sort((a, b) => b.mtime - a.mtime).slice(0, 24);
  const legacyRoot = path.join(state, 'thumbs');
  const batch = Object.create(null);
  const artifacts = [];
  let damaged = 0;
  for (const file of newest) {
    (batch[file.game] ??= []).push(file);
    for (const [name, category] of namesFor(file.path)) {
      const destination = path.join(legacyRoot, name);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      if (artifacts.length % 5 === 0) {
        fs.writeFileSync(destination, 'damaged legacy fixture');
        damaged++;
      } else {
        const source = category === 'preview' ? preview : file.type === 'video' ? clipThumb : imageThumb;
        fs.copyFileSync(source, destination);
      }
      artifacts.push(destination);
    }
  }
  const originals = () => artifacts.map(file => createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  const legacyDigests = originals();
  const legacyBytes = treeBytes(legacyRoot);
  const startedAt = performance.now();
  const report = await migrateLegacy(root, () => true);
  const migrationMs = round(performance.now() - startedAt);
  assert.equal(report.migrated, artifacts.length - damaged, JSON.stringify(report));
  assert.equal(report.regenerationRequired, damaged);
  const cache = path.join(state, 'media-cache-v2');
  const importedBytes = treeBytes(cache);
  const renderStart = performance.now();
  await pregenerate(batch, root);
  await migration.refresh(getCache());
  const regenerationMs = round(performance.now() - renderStart);
  assert.equal(report.replacementsReady, damaged);
  assert.deepEqual(originals(), legacyDigests);
  console.log(JSON.stringify({ count, mediaSize, migrationMs, regenerationMs, migrated: report.migrated,
    regenerationRequired: damaged, legacyBytes, importedBytes, completedBytes: treeBytes(cache) }));
}

async function main() {
  const addCapture = populate();
  Object.assign(process.env, { STASH_DATA_DIR: state, PREGENERATE_THUMBS: 'false',
    PREGENERATE_CONCURRENCY: '2', SESSION_COOKIE_SECURE: 'false', NODE_ENV: 'production' });
  if (measureMigration) return benchmarkMigration();
  const peakStats = measureStatConcurrency();
  const mediaProcesses = countMediaProcesses();
  const server = appRequire('./server').app.listen(serve ? 7117 : 0, serve ? '0.0.0.0' : '127.0.0.1');
  await once(server, 'listening');
  if (serve) {
    console.log('Benchmark gallery listening on port 7117');
    process.once('SIGTERM', () => server.close());
    await once(server, 'close');
  } else {
    try { await benchmark(server, addCapture, peakStats, mediaProcesses); }
    finally { await new Promise(resolve => server.close(resolve)); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(work, { recursive: true, force: true }));
