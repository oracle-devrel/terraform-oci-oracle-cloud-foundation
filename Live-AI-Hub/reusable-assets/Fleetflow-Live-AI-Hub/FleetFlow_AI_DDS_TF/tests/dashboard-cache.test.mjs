import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { configureLocalOracle } from '../server/end-user-oracle.mjs';

test('dashboard cache preserves the last complete snapshot through a failed replacement', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'fleetflow-cache-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const previousCache = process.env.FLEETFLOW_EXECUTIVE_DASHBOARD_CACHE_FILE;
  process.env.FLEETFLOW_EXECUTIVE_DASHBOARD_CACHE_FILE = join(directory, 'dashboard.json');
  t.after(() => {
    if (previousCache === undefined) delete process.env.FLEETFLOW_EXECUTIVE_DASHBOARD_CACHE_FILE;
    else process.env.FLEETFLOW_EXECUTIVE_DASHBOARD_CACHE_FILE = previousCache;
  });
  const { createApp } = await import('../server/dds-gateway.mjs');
  let visibleIds = [1, 2];
  configureLocalOracle(async () => ({
    async getConnection() {
      return {
        async execute() { return { rows: visibleIds.map(trip_routing_id => ({ trip_routing_id })) }; },
        async close() {},
      };
    },
  }));
  const app = createApp({
    appOrigin: 'http://localhost', authMode: 'local-direct', usesLocalDirectAuthentication: true,
    localEndUsers: ['fixture-a', 'fixture-b'], sessionSecret: 'fixture cache test session secret',
  }, async () => 'fixture-pool');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (path, payload, headers) => fetch(origin + path, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  async function login(username) {
    const response = await post('/auth/local/login', { username, password: 'fixture' });
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie').split(';')[0] };
  }
  const cachePath = '/api/dashboard/executive/cache';
  const legacyPath = '/ords/fleetflow/api/v1/dashboard/executive/cache';
  const currentUser = await login('fixture-a');
  const otherUser = await login('fixture-b');
  const read = (headers = currentUser, path = cachePath) => fetch(origin + path, { headers });
  const snapshot = {
    pendingShipmentOrders: 2, approvedShipmentOrders: 1, fetchedAt: '2026-11-25T00:00:00.000Z',
    priorityLanes: [], topEquipment: [], timeSensitiveRoutes: [],
  };
  assert.equal((await read()).status, 404);
  assert.equal((await post(cachePath, { bad: true }, currentUser)).status, 400);
  const initialWrite = await post(cachePath, snapshot, currentUser);
  assert.equal(initialWrite.status, 200);
  const initial = await initialWrite.json();
  assert.ok(initial.cacheSavedAt);
  assert.equal((await read(otherUser)).status, 404);

  const failure = t.mock.method(fs, 'rename', async (temporaryFile, activeFile) => {
    assert.notEqual(temporaryFile, activeFile);
    const staged = JSON.parse(await fs.readFile(temporaryFile, 'utf8'));
    assert.equal(staged.dashboard.pendingShipmentOrders, 3);
    const duringWrite = await read(currentUser, legacyPath);
    assert.equal(duringWrite.status, 200);
    assert.equal((await duringWrite.json()).pendingShipmentOrders, 2);
    throw Object.assign(new Error('Fixture interrupted replacement'), { code: 'EIO' });
  });
  const failedWrite = await post(legacyPath, { ...snapshot, pendingShipmentOrders: 3 }, currentUser);
  assert.equal(failedWrite.status, 500);
  assert.equal(failure.mock.callCount(), 1);
  failure.mock.restore();
  const afterFailure = await read();
  const preserved = await afterFailure.json();
  assert.equal(preserved.pendingShipmentOrders, 2);
  assert.equal(preserved.cacheSavedAt, initial.cacheSavedAt);

  const concurrent = [
    { ...snapshot, pendingShipmentOrders: 4, approvedShipmentOrders: 40 },
    { ...snapshot, pendingShipmentOrders: 5, approvedShipmentOrders: 50 },
  ];
  const writes = await Promise.all(concurrent.map(dashboard => post(cachePath, dashboard, currentUser)));
  assert.ok(writes.every(response => response.status === 200));
  const final = await (await read()).json();
  assert.ok(concurrent.some(dashboard => dashboard.pendingShipmentOrders === final.pendingShipmentOrders && dashboard.approvedShipmentOrders === final.approvedShipmentOrders));
  assert.equal((await fs.readdir(directory)).length, 1);
  visibleIds = [2];
  assert.equal((await read()).status, 404);
});
