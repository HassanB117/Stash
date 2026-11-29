const crypto = require('node:crypto');
const fs = require('node:fs');

function writePrivateFileSync(filePath, contents, options = {}) {
  fs.writeFileSync(filePath, contents, { mode: 0o600, ...options });
  try { fs.chmodSync(filePath, 0o600); } catch {}
}

function writeJsonFileSync(filePath, value, pretty = false) {
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const json = JSON.stringify(value, null, pretty ? 2 : 0);
  let fileCreated = false;
  try {
    const descriptor = fs.openSync(temporary, 'wx', 0o600);
    fileCreated = true;
    try { fs.writeFileSync(descriptor, json); } finally { fs.closeSync(descriptor); }
    fs.renameSync(temporary, filePath);
    fileCreated = false;
  } finally {
    if (fileCreated) {
      try { fs.unlinkSync(temporary); } catch {}
    }
  }
}

module.exports = { writePrivateFileSync, writeJsonFileSync };
