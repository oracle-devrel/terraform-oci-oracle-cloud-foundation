import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { summarizeCspReports } from '../server/browser-policy.mjs';
import { getCatalogPage } from '../server/catalog.mjs';
import { createApp } from '../server/dds-gateway.mjs';
import { configureLocalOracle, runWithIdentity } from '../server/end-user-oracle.mjs';
import { createIndexingCoordinator } from '../server/indexing-coordinator.mjs';
import { sharedDatasetAccess } from '../server/shared-dataset-access.mjs';
import { linkedEvidenceIds, scopedCustomerSubscription, scopedDriverStatus, tripEvidenceLookups } from '../server/trip-evidence.mjs';

test('OCI rotates the session cookie and rejects an expired provider session', async t => {
  let providerExpired = false;
  const app = createApp({
    appOrigin: 'http://localhost', usesOciAuthentication: true, cspMode: 'enforce',
    sessionSecret: 'fixture session signing secret',
  }, undefined, {
    authorize: async (_config, session) => {
      session.oauth = { state: 'fixture-state', nonce: 'fixture-nonce', createdAt: Date.now() };
      return 'https://identity.example/login';
    },
    exchange: async (_config, code) => {
      assert.equal(code, 'fixture-code');
      return { access_token: 'fixture-access', id_token: 'fixture-id', expires_in: 3600 };
    },
    validate: async (_config, token, nonce) => {
      assert.equal(token, 'fixture-id');
      assert.equal(nonce, 'fixture-nonce');
      return { sub: 'fixture-operator', exp: Math.floor(Date.now() / 1000) + (providerExpired ? -1 : 300) };
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  const startLogin = async () => {
    const response = await request('/auth/login');
    assert.equal(response.status, 302);
    assert.match(response.headers.get('content-security-policy'), /script-src-attr 'none'/);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const oldCookie = await startLogin();
  assert.equal((await request('/auth/callback?code=fixture-code&state=wrong', oldCookie)).status, 400);
  const finish = '/auth/callback?code=fixture-code&state=fixture-state';
  const callback = await request(finish, oldCookie);
  assert.equal(callback.status, 302);
  const newCookie = callback.headers.get('set-cookie').split(';')[0];
  assert.notEqual(newCookie, oldCookie);
  assert.equal((await request('/api/me', oldCookie)).status, 401);
  assert.equal((await request('/api/me', newCookie)).status, 200);
  assert.equal((await request(finish, oldCookie)).status, 400);
  providerExpired = true;
  assert.equal((await request(finish, await startLogin())).status, 401);
});

test('indexing coordinates batches, deduplicates overlapping trips and delays failed retries', async () => {
  let clock = 0;
  const coordinator = createIndexingCoordinator({ now: () => clock, retryMs: 10 });
  const release = Promise.withResolvers();
  const started = coordinator.startBatch(() => coordinator.enqueue('trip-one', () => release.promise));
  await Promise.resolve();
  assert.equal(coordinator.startBatch(() => assert.fail('Overlapping batch')), undefined);
  assert.equal(await coordinator.enqueue('trip-one', () => assert.fail('Duplicate enqueue')), 'in_progress');
  release.resolve();
  assert.equal(await started, 'queued');
  assert.equal(await coordinator.enqueue('trip-one', () => assert.fail('Duplicate queued trip')), 'already_queued');
  await assert.rejects(coordinator.enqueue('trip-two', () => { throw new Error('fixture outage'); }), /fixture outage/);
  assert.equal(await coordinator.enqueue('trip-two', () => assert.fail('Early retry')), 'retry_delayed');
  clock = 10;
  assert.equal(await coordinator.enqueue('trip-two', () => {}), 'queued');
  await coordinator.stop();
  assert.equal(await coordinator.enqueue('trip-three', () => assert.fail('Stopped coordinator')), 'deferred');
  assert.equal(sharedDatasetAccess(undefined, { allowLocalOperators: true })({ localDirect: true }, 'fleet-knowledge:reindex'), false);
  assert.equal(sharedDatasetAccess('{"fixture-operator":["fleet-knowledge:reindex"]}')({ profile: { username: 'fixture-operator' } }, 'fleet-knowledge:reindex'), true);
});

test('catalog pages retain stable ordering and counts across unsorted cursor results', async () => {
  const rows = [3, 1, 4, 2].map(id => ({ fact_id: `fact-${id}`, value: id, currency_code: 'USD', cost_component: id === 4 ? 'Toll' : 'Fuel', metric_code: 'cost' }));
  const scan = async (_statement, visit) => rows.forEach(visit);
  const query = 'https://fleetflow.example?kpi=cost&pageSize=2';
  const load = url => getCatalogPage('/kpis/cost-kpi', new URL(url), { env: {}, scan });
  const first = await load(query);
  const next = await load(`${query}&cursor=${first.nextCursor}`);
  assert.deepEqual(first.records.map(row => row.fact_id), ['fact-1', 'fact-2']);
  assert.deepEqual(next.records.map(row => row.fact_id), ['fact-3', 'fact-4']);
  assert.equal(next.nextCursor, undefined);
  const filtered = await load(`${query}&search=fuel`);
  assert.equal(filtered.totalCount, 3);
  assert.equal(filtered.rowCount, 4);
  assert.equal(filtered.analytics.total, 10);
  await assert.rejects(load(`${query}&cursor=invalid`), { code: 'CATALOG_PAGE_INVALID' });
});

test('linked evidence rejects ambiguous names and selects a configured stable identity', async () => {
  const accounts = [1, 2].map(id => ({ CUSTOMER_ID: `acct-${id}`, NAME: 'Fixture Company', STATUS: 'ACTIVE' }));
  const driverName = 'John Wells'; // First driver in the application's fixture roster.
  const drivers = [1, 2].map(id => ({ PAYLOAD_DRIVER_ID: `driver-${id}`, PAYLOAD_DRIVER_NAME: driverName, PAYLOAD_DUTY_STATUS: id === 2 ? 'AVAILABLE' : 'BREAK' }));
  let cursorCloses = 0;
  configureLocalOracle(async () => ({
    async getConnection() {
      return {
        async execute(sql, binds) {
          if (binds.customerId) assert.equal(binds.customerId, 'acct-2');
          let rows = sql.includes('azure_view') ? accounts : drivers;
          return { implicitResults: [{
            async getRows() { const batch = rows; rows = []; return batch; },
            async close() { cursorCloses++; },
          }] };
        },
        async close() {},
      };
    },
  }));
  assert.throws(() => linkedEvidenceIds('{"drivers":{"1":"duplicated","2":"duplicated"}}'), /unique linked IDs/);
  const trip = { route_customer_id: 17, customer_name: 'Fixture Company', route_driver_id: 18, driver_name: driverName };
  const settings = { FLEETFLOW_CRM_DB_LINK_OWNER: 'ADMIN' };
  await runWithIdentity({ endUserName: 'fixture-operator', expiresAt: Date.now() + 30_000 }, async () => {
    const unmatched = await scopedCustomerSubscription(trip, settings);
    assert.equal(unmatched.resolution, 'AMBIGUOUS');
    assert.deepEqual(unmatched.accounts, []);
    assert.equal((await scopedDriverStatus(trip, settings)).resolution, 'AMBIGUOUS');
    const ids = linkedEvidenceIds('{"customers":{"17":"acct-2"},"drivers":{"18":"driver-2"}}');
    assert.equal((await scopedCustomerSubscription(trip, settings, ids)).accounts[0].customerId, 'acct-2');
    const driver = await scopedDriverStatus(trip, settings, ids);
    assert.equal(driver.resolution, 'MATCHED');
    assert.equal(driver.availability, 'AVAILABLE');
    const protectedLookups = tripEvidenceLookups(true, settings);
    assert.equal((await protectedLookups.subscription(trip)).resolution, 'UNAVAILABLE');
    assert.equal((await protectedLookups.driverStatus(trip)).resolution, 'UNAVAILABLE');
  });
  assert.equal(cursorCloses, 4);
});

test('CSP reports retain only the directive, disposition and blocked resource type', () => {
  const report = { effectiveDirective: 'connect-src', blockedURL: 'https://maps.example/path?key=fixture-secret', disposition: 'enforce', documentURL: 'https://fleetflow.example/private' };
  assert.deepEqual(summarizeCspReports([{ type: 'csp-violation', body: report }]), [
    { directive: 'connect-src', kind: 'network', disposition: 'enforce' },
  ]);
});
