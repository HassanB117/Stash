const fs = require('fs');
const path = require('path');

function line(status, label, detail) {
  const suffix = detail ? `: ${detail}` : '';
  process.stdout.write(`[${status}] ${label}${suffix}\n`);
}

async function main() {
  let runtime;
  try {
    runtime = require('../lib/runtime');
    runtime.assertSupportedHost();
  } catch (err) {
    line('FAIL', 'runtime configuration', err.message);
    process.exitCode = 1;
    return;
  }

  let failed = false;
  const platform = runtime.getPlatformInfo();
  line('INFO', 'platform', `${platform.label} ${platform.arch} (${platform.release})`);
  line('INFO', 'Node.js', process.versions.node);
  if (runtime.nodeMajor() < runtime.MIN_NODE_MAJOR) {
    line('FAIL', 'Node.js support', `version ${runtime.MIN_NODE_MAJOR} or newer is required`);
    failed = true;
  } else {
    line('OK', 'Node.js support', `major version ${runtime.nodeMajor()}`);
  }

  try {
    runtime.assertDirectoryWritable(runtime.DATA_DIR);
    line('OK', 'data directory', runtime.DATA_DIR);
  } catch (err) {
    line('FAIL', 'data directory', err.message);
    failed = true;
  }

  const configFile = path.join(runtime.DATA_DIR, 'config.json');
  if (!fs.existsSync(configFile)) {
    line('INFO', 'configuration', 'setup has not been completed');
  } else {
    try {
      const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      if (!config || typeof config !== 'object') throw new Error('config root must be an object');
      line('OK', 'configuration', configFile);
      if (typeof config.capturesPath !== 'string' || !config.capturesPath) {
        line('FAIL', 'captures directory', 'capturesPath is missing from config.json');
        failed = true;
      } else {
        try {
          const stat = fs.statSync(config.capturesPath);
          if (!stat.isDirectory()) throw new Error('configured path is not a directory');
          fs.accessSync(config.capturesPath, fs.constants.R_OK);
          fs.readdirSync(config.capturesPath);
          line('OK', 'captures directory', path.resolve(config.capturesPath));
        } catch (err) {
          line('FAIL', 'captures directory', `${config.capturesPath} (${err.message})`);
          failed = true;
        }
      }
    } catch (err) {
      line('FAIL', 'configuration', `${configFile} (${err.message})`);
      failed = true;
    }
  }

  const mediaTools = await runtime.probeMediaTools();
  for (const [name, result] of Object.entries(mediaTools)) {
    if (result.available) line('OK', name, result.version);
    else {
      line('FAIL', name, result.error);
      failed = true;
    }
  }

  if (mediaTools.ffmpeg.available) {
    try {
      const { getRenderCapabilities, probeJpegXr } = require('../thumbs');
      const caps = await getRenderCapabilities({ force: true });
      if (caps.available.length > 0) {
        line('OK', 'hardware encoders', caps.available.map((item) => item.label).join(', '));
      } else {
        line('WARN', 'hardware encoders', 'none detected; software rendering remains available');
      }
      for (const hdr of [false, true]) {
        const label = hdr ? 'JPEG XR scRGB' : 'JPEG XR SDR';
        try { line('OK', label, `fixture decoded using ${await probeJpegXr({ hdr })}`); }
        catch (err) { line('WARN', label, err.message); }
      }
    } catch (err) {
      line('WARN', 'hardware encoders', `probe failed (${err.message})`);
    }
  }

  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  line('FAIL', 'doctor', err && err.message ? err.message : String(err));
  process.exitCode = 1;
});
