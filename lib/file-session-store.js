const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Store } = require('express-session');
const { ensurePrivateDirectory } = require('./runtime');
const { writeJsonFileSync } = require('./state-files');

function liveSession(raw) {
  try {
    const row = JSON.parse(raw);
    if (row?.sess && Number.isFinite(row.expires) && row.expires >= Date.now()) return row;
  } catch {}
  return null;
}

class FileSessionStore extends Store {
  constructor({ dir, ttlMs }) {
    super();
    this.dir = dir;
    this.ttlMs = ttlMs;
    this.savedSessions = new WeakSet();
    ensurePrivateDirectory(dir);
    setInterval(() => this.pruneExpired(), 60 * 60 * 1000).unref();
  }

  sessionFile(sid) {
    const digest = crypto.createHash('sha256').update(String(sid)).digest('hex');
    return path.join(this.dir, `${digest}.json`);
  }

  getExpires(sess) {
    const expires = new Date(sess.cookie?.expires ?? NaN).getTime();
    return Number.isFinite(expires) ? expires : Date.now() + this.ttlMs;
  }

  get(sid, cb) {
    fs.readFile(this.sessionFile(sid), 'utf8', (err, raw) => {
      if (err?.code === 'ENOENT') return cb(null, null);
      if (err) return cb(err);
      cb(null, liveSession(raw)?.sess ?? null);
    });
  }

  createSession(req, sess) {
    super.createSession(req, sess);
    this.savedSessions.add(req.session);
    return req.session;
  }

  readCurrent(filePath) {
    try {
      return liveSession(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  set(sid, sess, cb) {
    try {
      const filePath = this.sessionFile(sid);
      // A resumed request can save changes only while its session still exists.
      if (!this.savedSessions.has(sess) || this.readCurrent(filePath)) {
        writeJsonFileSync(filePath, { expires: this.getExpires(sess), sess });
        this.savedSessions.add(sess);
      }
    } catch (err) {
      return cb?.(err);
    }
    cb?.();
  }

  destroy(sid, cb) {
    try {
      fs.unlinkSync(this.sessionFile(sid));
    } catch (err) {
      if (err.code !== 'ENOENT') return cb?.(err);
    }
    cb?.();
  }

  touch(sid, sess, cb) {
    try {
      const filePath = this.sessionFile(sid);
      // Keep the check and update in one turn under Stash's state-directory lock.
      // Renew the stored row so a late response cannot restore older session data.
      const row = this.readCurrent(filePath);
      const expires = this.getExpires(sess);
      if (row && expires > row.expires) {
        row.expires = expires;
        if (row.sess.cookie) row.sess.cookie.expires = sess.cookie?.expires ?? new Date(expires).toISOString();
        writeJsonFileSync(filePath, row);
      }
    } catch (err) {
      return cb?.(err);
    }
    cb?.();
  }

  pruneExpired() {
    fs.readdir(this.dir, (err, files) => {
      if (err) return;
      for (const name of files) {
        if (!name.endsWith('.json')) continue;
        const filePath = path.join(this.dir, name);
        fs.readFile(filePath, 'utf8', (readErr, raw) => {
          if (readErr || liveSession(raw)) return;
          try {
            // Recheck in the same turn as deletion in case a save replaced the file.
            if (!this.readCurrent(filePath)) fs.unlinkSync(filePath);
          } catch {}
        });
      }
    });
  }
}

module.exports = { FileSessionStore };
