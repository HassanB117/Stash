class BackgroundJobs {
  constructor(concurrency, backoffMs) {
    this.concurrency = concurrency;
    this.backoffMs = Math.min(backoffMs, 24 * 60 * 60 * 1000);
    this.pending = new Map();
    this.running = new Map();
    this.failures = new Map();
  }

  inBackoff(key) {
    const until = this.failures.get(key);
    if (until > Date.now()) return true;
    this.failures.delete(key);
    return false;
  }

  schedule(key, run) {
    const other = this.pending.get(key) || this.running.get(key);
    if (other) return other.promise;
    if (this.inBackoff(key)) return Promise.resolve(false);
    const { promise, resolve, reject } = Promise.withResolvers();
    this.pending.set(key, { run, promise, resolve, reject });
    this.dispatch();
    return promise;
  }

  dispatch() {
    while (this.running.size < this.concurrency && this.pending.size) {
      const [key, job] = this.pending.entries().next().value;
      this.pending.delete(key);
      this.running.set(key, job);
      Promise.resolve().then(job.run).then(job.resolve, error => {
        if (this.failures.size >= 4096) this.failures.delete(this.failures.keys().next().value);
        this.failures.set(key, Date.now() + this.backoffMs);
        job.reject(error);
      }).finally(() => {
        this.running.delete(key);
        this.dispatch();
      });
    }
  }
}

module.exports = { BackgroundJobs };
