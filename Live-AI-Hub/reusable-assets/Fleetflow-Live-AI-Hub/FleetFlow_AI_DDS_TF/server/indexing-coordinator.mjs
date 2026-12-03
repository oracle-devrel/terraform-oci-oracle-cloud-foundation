export function createIndexingCoordinator({ capacity = 256, queuedMs = 300_000, retryMs = 30_000, now = Date.now } = {}) {
  const entries = new Map();
  let batch;
  let closed = false;

  function enqueue(tripId, operation) {
    const time = now();
    for (const [id, entry] of entries) {
      if (!entry.pending && entry.until <= time) entries.delete(id);
    }
    const existing = entries.get(tripId);
    if (existing) return Promise.resolve(existing.pending ? 'in_progress' : existing.outcome);
    if (closed || entries.size >= capacity) return Promise.resolve('deferred');
    const entry = {};
    const pending = Promise.resolve().then(operation).then(() => {
      entry.outcome = 'already_queued';
      entry.until = now() + queuedMs;
      return 'queued';
    }, error => {
      entry.outcome = 'retry_delayed';
      entry.until = now() + retryMs;
      throw error;
    }).finally(() => { entry.pending = undefined; });
    entry.pending = pending;
    entries.set(tripId, entry);
    return pending;
  }

  function startBatch(operation) {
    if (batch || closed) return undefined;
    batch = Promise.resolve().then(() => operation(() => closed)).finally(() => { batch = undefined; });
    return batch;
  }

  function stop() {
    closed = true;
    return Promise.allSettled([batch, ...Array.from(entries.values(), entry => entry.pending)].filter(Boolean));
  }

  return { enqueue, startBatch, stop };
}
