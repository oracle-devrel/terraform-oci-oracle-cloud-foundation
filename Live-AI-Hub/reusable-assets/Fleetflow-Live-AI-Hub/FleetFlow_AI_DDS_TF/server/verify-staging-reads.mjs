import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { sharedDatasetPermission } from './shared-dataset-access.mjs';

const [settingsFile] = process.argv.slice(2);
if (!settingsFile) {
  console.error('Usage: npm run check:staging-reads -- <settings-file>');
  process.exit(2);
}

let runtime;
let server;
try {
  process.env.DDS_ENV_FILE = resolve(settingsFile);
  process.loadEnvFile(process.env.DDS_ENV_FILE);
  const { createApp, loadConfig, openOracleRuntime } = await import('./dds-gateway.mjs');
  const settings = loadConfig();
  assert.ok(settings.usesLocalDirectAuthentication && !settings.authDisabled, 'Read acceptance requires the staging DDS local-direct accounts.');
  const config = { ...settings, appOrigin: 'http://127.0.0.1', protectedDeployment: false, demoFixtures: false, cspMode: 'enforce' };
  const password = process.env.DDS_LOCAL_USER_PASSWORD;
  assert.ok(password && config.localEndUsers.length >= 2, 'Read acceptance requires two staging DDS test accounts.');
  runtime = await openOracleRuntime(config);
  server = createApp(config).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function call(path, status, init = {}) {
    const response = await fetch(origin + path, { ...init, signal: AbortSignal.timeout(90_000) });
    const body = await response.json();
    assert.equal(response.status, status, `${path.split('?')[0]} returned ${response.status} (${body.code ?? body.oracle ?? 'unexpected response'}).`);
    return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const shipments = '/api/shipping/shipment-orders';
  await call(shipments, 401);
  await call('/ready', 200);
  let verifiedCatalogs = 0;
  const checkedCursors = new Set();
  const operated = [];
  const catalogs = ['/crm/customer-accounts', '/crm/sales-orders', '/oms/sales-orders', '/oms/order-lines',
    '/oms/delivery-commitments', '/kpis/cost-kpi', '/kpis/risk-features', '/fleet/vehicle-positions',
    '/fleet/driver-statuses', '/fleet/iot-telemetry'];
  for (const username of config.localEndUsers.slice(0, 2)) {
    const { cookie } = await call('/auth/local/login', 200, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.ok(cookie, 'DDS login did not issue a session cookie.');
    const get = (path, status = 200) => call(path, status, { headers: { cookie } });
    const trips = [];
    for (const status of ['APPROVED', 'CONFIRMED', 'HOLD']) {
      const { body } = await get(`${shipments}?status=${status}&pageSize=2`);
      assert.ok(body.records.length <= 2 && body.totalCount >= body.records.length, 'Shipment Orders returned invalid bounds.');
      for (const row of body.records) {
        assert.equal(row.status, status);
        trips.push(row);
      }
      const { body: page } = await get(`${shipments}?status=${status}&page=${body.totalCount}&pageSize=2`);
      if (body.totalCount) assert.equal(page.records.length, 0);
      assert.equal(page.totalCount, body.totalCount);
    }
    operated.push({ cookie, trips });
    for (const catalog of catalogs) {
      const path = `/api${catalog}?catalogPage=1&pageSize=2`;
      const permission = sharedDatasetPermission('GET', catalog);
      if (!config.canAccessSharedDataset({ localDirect: true, profile: { username } }, permission)) {
        await get(path, 403);
        continue;
      }
      const { body } = await get(path);
      assert.ok(body.records.length <= 2 && body.totalCount >= body.records.length, `${catalog} returned invalid bounds.`);
      if (body.nextCursor && !checkedCursors.has(catalog)) {
        const { body: next } = await get(`${path}&cursor=${encodeURIComponent(body.nextCursor)}`);
        assert.ok(next.records.length > 0 && next.records.length <= 2, `${catalog} did not return the next page.`);
        checkedCursors.add(catalog);
      }
      verifiedCatalogs++;
    }
  }
  assert.ok(operated.some(account => account.trips.length), 'Staging has no shipment rows to exercise DDS partitioning.');
  for (const [index, { cookie, trips }] of operated.entries()) {
    for (const trip of operated[1 - index].trips) {
      const search = encodeURIComponent(trip.tripId);
      const { body } = await call(`${shipments}?status=${trip.status}&search=${search}`, 200, { headers: { cookie } });
      assert.ok(body.records.every(row => row.tripRoutingId !== trip.tripRoutingId), 'DDS search returned a different operator’s shipment.');
    }
    if (trips.length) {
      const search = encodeURIComponent(trips[0].tripId);
      const { body } = await call(`/api/crm/customer-accounts/subscription?tripId=${search}`, 200, { headers: { cookie } });
      assert.ok(['MATCHED', 'AMBIGUOUS', 'UNAVAILABLE'].includes(body.resolution), 'Scoped customer lookup returned an unknown resolution.');
    }
    const logout = await fetch(`${origin}/auth/logout`, {
      method: 'POST', redirect: 'manual', headers: { cookie, origin }, signal: AbortSignal.timeout(10_000),
    });
    assert.equal(logout.status, 302, 'Staging logout failed.');
  }
  console.log(`Staging read acceptance passed for two DDS accounts and ${verifiedCatalogs} catalog grants.`);
} catch (error) {
  const detail = error?.name === 'AssertionError' ? error.message : /^(ORA|NJS|DPI)-\d+$/.test(error?.code ?? '') ? error.code : 'settings or connection unavailable';
  console.error(`Staging read acceptance failed (${detail}).`);
  process.exitCode = 1;
} finally {
  try {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  } finally { await runtime?.close(); }
}
