const MAX_ERRORS = 12;
const MAX_RETRIES = 64;

function failureMessage(error) {
  const cause = error?.cause || error;
  if (cause?.killed || cause?.code === 'ETIMEDOUT') return 'Processing timed out.';
  if (cause?.code === 'ENOENT') return 'A required file or media tool was unavailable.';
  if (cause?.code === 'ENOSPC') return 'App storage ran out of space.';
  return 'Processing failed. See the Stash server log for details.';
}

function outcomes() { return { completed: 0, failed: 0, skipped: 0 }; }

class BackgroundJobs {
  constructor(concurrency, backoffMs, batchKinds = []) {
    this.concurrency = concurrency;
    this.backoffMs = Math.min(backoffMs, 24 * 60 * 60 * 1000);
    this.pending = new Map();
    this.running = new Map();
    this.failures = new Map();
    this.retries = new Map();
    this.recentErrors = [];
    this.totals = new Map();
    this.batchKinds = new Set(batchKinds);
    this.batch = null;
    this.paused = false;
  }

  status() {
    return { pending: this.pending.size, active: this.running.size, workerLimit: this.concurrency };
  }

  report() {
    const kinds = Object.fromEntries([...this.totals].map(([kind, total]) => [kind, { ...total, pending: 0, active: 0 }]));
    for (const job of this.pending.values()) kinds[job.kind].pending++;
    for (const job of this.running.values()) kinds[job.kind].active++;
    const batch = this.batch && { ...this.batch,
      kinds: Object.fromEntries(Object.entries(this.batch.kinds).map(([kind, count]) => [kind, { ...count }])) };
    return { ...this.status(), paused: this.paused, kinds, batch,
      retryable: this.retries.size, recentErrors: [...this.recentErrors] };
  }

  setPaused(paused) {
    this.paused = paused;
    this.dispatch();
  }

  setConcurrency(concurrency) {
    this.concurrency = concurrency;
    this.dispatch();
  }

  retryFailed() {
    const retry = [...this.retries];
    for (const [key, job] of retry) {
      this.failures.delete(key);
      this.schedule(key, job.run, job).catch(() => {});
    }
    return retry.length;
  }

  inBackoff(key) {
    const until = this.failures.get(key);
    if (until > Date.now()) return true;
    this.failures.delete(key);
    return false;
  }

  schedule(key, run, { kind = 'work', retryable = false } = {}) {
    const other = this.pending.get(key) || this.running.get(key);
    if (other) return other.promise;
    if (this.inBackoff(key)) return Promise.resolve(false);
    const { promise, resolve, reject } = Promise.withResolvers();
    this.retries.delete(key);
    if (!this.totals.has(kind)) this.totals.set(kind, outcomes());
    if (this.batchKinds.has(kind)) {
      if (!this.batch || !this.batch.remaining) this.batch = { ...outcomes(), total: 0, remaining: 0, kinds: {} };
      this.batch.kinds[kind] ??= { total: 0, remaining: 0 };
      this.batch.kinds[kind].total++;
      this.batch.kinds[kind].remaining++;
      this.batch.total++;
      this.batch.remaining++;
    }
    this.pending.set(key, { run, promise, resolve, reject, kind, retryable });
    this.dispatch();
    return promise;
  }

  finish(key, job, outcome) {
    this.running.delete(key);
    this.totals.get(job.kind)[outcome]++;
    if (this.batchKinds.has(job.kind)) {
      this.batch[outcome]++;
      this.batch.remaining--;
      this.batch.kinds[job.kind].remaining--;
    }
    this.dispatch();
  }

  dispatch() {
    while (!this.paused && this.running.size < this.concurrency && this.pending.size) {
      const [key, job] = this.pending.entries().next().value;
      this.pending.delete(key);
      this.running.set(key, job);
      Promise.resolve().then(job.run).then(result => {
        this.finish(key, job, result === false ? 'skipped' : 'completed');
        job.resolve(result);
      }, error => {
        if (this.failures.size >= 4096) this.failures.delete(this.failures.keys().next().value);
        this.failures.set(key, Date.now() + this.backoffMs);
        this.recentErrors.unshift({ kind: job.kind, at: Date.now(), message: failureMessage(error) });
        if (this.recentErrors.length > MAX_ERRORS) this.recentErrors.pop();
        if (job.retryable) {
          if (this.retries.size >= MAX_RETRIES) this.retries.delete(this.retries.keys().next().value);
          this.retries.set(key, { run: job.run, kind: job.kind, retryable: true });
        }
        this.finish(key, job, 'failed');
        job.reject(error);
      });
    }
  }
}

module.exports = { BackgroundJobs };
