import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';
import { createLocalSessionPool, openOracleRuntime } from '../server/dds-gateway.mjs';
import { mountFrontend } from '../server/frontend.mjs';
import { shutdownServer, ShutdownTimeoutError } from '../server/shutdown.mjs';

async function startHttp(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

test('built HTML revalidates while versioned assets are immutable and missing assets return 404', async t => {
  const dist = await mkdtemp(join(tmpdir(), 'fleetflow-http-assets-'));
  t.after(() => rm(dist, { recursive: true, force: true }));
  await mkdir(join(dist, 'assets'));
  await Promise.all([
    writeFile(join(dist, 'index.html'), '<!doctype html><title>FleetFlow fixture</title>'),
    writeFile(join(dist, 'assets', 'index-aB1_Cd-2.js'), 'export {};'),
    writeFile(join(dist, 'assets', 'reference.txt'), 'unversioned fixture'),
  ]);
  const app = express();
  mountFrontend(app, dist);
  const { origin } = await startHttp(t, app);

  for (const path of ['/', '/index.html', '/dispatch/route']) {
    const html = await fetch(origin + path);
    assert.equal(html.status, 200);
    assert.equal(html.headers.get('cache-control'), 'no-cache');
    assert.match(await html.text(), /FleetFlow fixture/);
  }
  const asset = await fetch(origin + '/assets/index-aB1_Cd-2.js');
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(await asset.text(), 'export {};');
  const plain = await fetch(origin + '/assets/reference.txt');
  assert.doesNotMatch(plain.headers.get('cache-control'), /immutable/);
  const missing = await fetch(origin + '/assets/removed-0BcD1ef2.js');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  assert.equal(await missing.text(), 'Not Found');
});

test('shutdown stops background work, lets active HTTP requests finish and then closes Oracle', async t => {
  const { promise: started, resolve: start } = Promise.withResolvers();
  const { server, origin } = await startHttp(t, (_req, res) => start(res));
  const response = fetch(origin);
  const inFlight = await started;
  const events = [];
  const stopped = shutdownServer(server, {
    stopScheduler: () => events.push('scheduler stopped'),
    closeOracle: () => events.push('Oracle closed'),
  });
  assert.equal(server.listening, false);
  assert.deepEqual(events, ['scheduler stopped']);
  inFlight.end('finished');
  assert.equal(await (await response).text(), 'finished');
  assert.deepEqual(await stopped, { forced: false });
  assert.deepEqual(events, ['scheduler stopped', 'Oracle closed']);
});

test('shutdown closes stalled HTTP connections after the drain window', async t => {
  const { promise: started, resolve: start } = Promise.withResolvers();
  const { server, origin } = await startHttp(t, () => start());
  const responseEnded = assert.rejects(fetch(origin));
  await started;
  let oracleClosed = false;
  assert.deepEqual(await shutdownServer(server, {
    drainMs: 30,
    closeOracle: () => { oracleClosed = true; },
  }), { forced: true });
  await responseEnded;
  assert.equal(oracleClosed, true);
});

test('a stalled Oracle cleanup reaches the overall shutdown deadline', async t => {
  const { server } = await startHttp(t, () => {});
  let cleanupStarted = false;
  await assert.rejects(shutdownServer(server, {
    drainMs: 25,
    shutdownMs: 50,
    closeOracle: () => {
      cleanupStarted = true;
      return new Promise(() => {});
    },
  }), ShutdownTimeoutError);
  assert.equal(cleanupStarted, true);
});

test('local Oracle shutdown waits for logins already opening a pool', async () => {
  const config = { usesLocalDirectAuthentication: true };
  const runtime = await openOracleRuntime(config);
  const opening = Promise.withResolvers();
  const login = assert.rejects(createLocalSessionPool(config, 'late-operator', 'fixture', () => opening.promise), /capacity/);
  let closed = false;
  const shutdown = runtime.close();
  opening.resolve({ async close() { closed = true; } });
  await Promise.all([shutdown, login]);
  assert.equal(closed, true);
});

test('local Oracle shutdown attempts every pool close and reports a cleanup failure', async () => {
  const config = { usesLocalDirectAuthentication: true };
  const runtime = await openOracleRuntime(config);
  const closed = [];
  await createLocalSessionPool(config, 'operator-a', 'fixture', async () => ({
    async close() {
      closed.push('operator-a');
      throw new Error('fixture close failure');
    },
  }));
  await createLocalSessionPool(config, 'operator-b', 'fixture', async () => ({
    async close() { closed.push('operator-b'); },
  }));
  await assert.rejects(runtime.close(), /One or more Oracle pools did not close/);
  assert.deepEqual(closed.sort(), ['operator-a', 'operator-b']);
});
