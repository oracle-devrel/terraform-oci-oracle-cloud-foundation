export class ShutdownTimeoutError extends Error {}

export async function shutdownServer(server, { stopScheduler, closeOracle, drainMs = 8_000, shutdownMs = 18_000 } = {}) {
  let drainTimer;
  let deadlineTimer;
  let forced = false;

  async function drainAndClose() {
    let background;
    try { background = Promise.resolve(stopScheduler?.()); }
    catch (error) { background = Promise.reject(error); }
    const stopped = Promise.allSettled([background]);
    try {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        drainTimer = setTimeout(() => {
          forced = true;
          server.closeAllConnections();
        }, drainMs);
      });
    } finally {
      clearTimeout(drainTimer);
      try {
        const [result] = await stopped;
        if (result.status === 'rejected') throw result.reason;
      }
      finally { await closeOracle?.(); }
    }
    return { forced };
  }

  const deadline = new Promise((_, reject) => {
    deadlineTimer = setTimeout(() => reject(new ShutdownTimeoutError('FleetFlow shutdown exceeded its deadline.')), shutdownMs);
  });
  try {
    return await Promise.race([drainAndClose(), deadline]);
  } finally {
    clearTimeout(deadlineTimer);
  }
}
