const { execFile } = require('node:child_process');
const path = require('node:path');
const { formatProcessError } = require('./runtime');

const JPEG_XR_TEST_IMAGE = path.join(__dirname, 'fixtures', 'jpeg-xr-sdr.jxr');

function decodeJpegXr(source, destination) {
  return new Promise((resolve, reject) => {
    // Bound the external decoder's address space and output file size. The
    // fixed script passes the executable and every path as separate arguments.
    const args = [
      '-c', 'ulimit -v 524288 && ulimit -f 524288 && exec "$@"', 'stash-jxr',
      'JxrDecApp', '-i', path.resolve(source), '-o', path.resolve(destination), '-c', '9',
    ];
    execFile('/bin/sh', args, { timeout: 20000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve();
      if (err.code === 127) return reject(new Error('JxrDecApp was not found on PATH'));
      reject(new Error(formatProcessError('JxrDecApp', err, stderr || stdout)));
    });
  });
}

module.exports = { decodeJpegXr, JPEG_XR_TEST_IMAGE };
