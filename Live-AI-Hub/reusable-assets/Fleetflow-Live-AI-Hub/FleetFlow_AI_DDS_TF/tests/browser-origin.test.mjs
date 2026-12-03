import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server/dds-gateway.mjs';
import { configureLocalOracle } from '../server/end-user-oracle.mjs';
import { sharedDatasetAccess } from '../server/shared-dataset-access.mjs';

const publicOrigin = 'http://localhost:5173';
const foreignOrigin = 'https://unrelated.example';

async function startFixture(t, openPool = async () => 'fixture-pool', settings = {}) {
  const app = createApp({
    appOrigin: publicOrigin,
    authMode: 'local-direct',
    usesLocalDirectAuthentication: true,
    localEndUsers: ['operator-a'],
    sessionSecret: 'fixture-only session signing secret',
    demoFixtures: true,
    ...settings,
  }, openPool);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const send = (path, init) => fetch(origin + path, { redirect: 'manual', ...init });
  const login = (headers = {}, username = 'operator-a') => send('/auth/local/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ username, password: 'fixture' }),
  });
  return { origin, send, login };
}

async function assertOriginDenied(response) {
  assert.equal(response.status, 403);
  assert.match(response.headers.get('content-type'), /application\/problem\+json/);
  const problem = await response.json();
  assert.equal(problem.code, 'CROSS_ORIGIN_REQUEST');
  assert.equal(problem.correlationId, response.headers.get('x-correlation-id'));
}

test('local sign-in accepts the app origin and blocks foreign browser origins before pool creation', async t => {
  let opened = 0;
  const { origin, login } = await startFixture(t, async () => {
    opened++;
    return 'fixture-pool';
  });
  await assertOriginDenied(await login({ origin: foreignOrigin }));
  await assertOriginDenied(await login({ origin: 'null' }));
  assert.equal(opened, 0);
  assert.equal((await login({ origin, 'sec-fetch-site': 'same-origin' })).status, 200);
  assert.equal((await login({ origin: publicOrigin })).status, 200);
  assert.equal(opened, 2);
});

test('the API applies the same origin policy to both write routes and retains originless clients', async t => {
  const { origin, send, login } = await startFixture(t);
  const response = await login();
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  for (const prefix of ['/api', '/ords/fleetflow/api/v1']) {
    const query = extra => send(`${prefix}/copilot/query`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json', ...extra },
      body: JSON.stringify({ question: 'cost' }),
    });
    await assertOriginDenied(await query({ origin: foreignOrigin }));
    await assertOriginDenied(await query({ 'sec-fetch-site': 'cross-site' }));
    assert.equal((await query({ origin })).status, 200);
    assert.equal((await query()).status, 200);
  }
});

test('legacy browser sign-out retains the session on a foreign navigation and accepts a same-origin one', async t => {
  const { send, login } = await startFixture(t);
  const response = await login();
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  await assertOriginDenied(await send('/auth/logout', { headers: { cookie, 'sec-fetch-site': 'cross-site' } }));
  const head = await send('/AUTH/LOGOUT/', { method: 'HEAD', headers: { cookie, 'sec-fetch-site': 'same-site' } });
  assert.equal(head.status, 403);
  assert.equal((await send('/api/me', { headers: { cookie } })).status, 200);
  const logout = await send('/auth/logout', { headers: { cookie, 'sec-fetch-site': 'same-origin' } });
  assert.equal(logout.status, 302);
  assert.equal(logout.headers.get('location'), '/');
  assert.equal((await send('/api/me', { headers: { cookie } })).status, 401);
});

test('shared catalog permissions apply to both API aliases before Oracle access', async t => {
  const calls = [];
  configureLocalOracle(async identity => ({
    async getConnection() {
      return {
        async execute(sql) {
          calls.push({ actor: identity.endUserName, sql });
          return { rows: [{ customer_id: 'fixture-customer' }] };
        },
        async close() {},
      };
    },
  }));
  const { send, login } = await startFixture(t, undefined, {
    localEndUsers: ['operator-a', 'operator-b'],
    canAccessSharedDataset: sharedDatasetAccess('{"operator-a":["crm-accounts"]}'),
  });
  const loginA = await login();
  const loginB = await login({}, 'operator-b');
  const headersA = { cookie: loginA.headers.get('set-cookie').split(';')[0] };
  const headersB = { cookie: loginB.headers.get('set-cookie').split(';')[0] };
  for (const prefix of ['/api', '/ords/fleetflow/api/v1']) {
    const path = `${prefix}/crm/customer-accounts`;
    const read = await send(path, { headers: headersA });
    assert.equal(read.status, 200);
    assert.deepEqual((await read.json()).records, [{ customer_id: 'fixture-customer' }]);
    for (const denied of [await send(path, { headers: headersB }), await send(path, { method: 'DELETE', headers: headersA })]) {
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).code, 'SHARED_DATASET_DENIED');
    }
  }
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.actor === 'operator-a' && /ff_dds_read_azure_view/.test(call.sql)));
});

test('unconfigured catalog access is limited to local DDS development sessions', () => {
  const localUser = { localDirect: true, profile: { username: 'operator-a' } };
  assert.equal(sharedDatasetAccess(undefined)(localUser, 'crm-accounts'), false);
  const localPolicy = sharedDatasetAccess(undefined, { allowLocalOperators: true });
  assert.equal(localPolicy(localUser, 'crm-accounts'), true);
  assert.equal(localPolicy({ profile: localUser.profile }, 'crm-accounts'), false);
  assert.throws(() => sharedDatasetAccess('{"operator-a":["unknown"]}'), /FLEETFLOW_SHARED_DATASET_ACCESS/);
});

test('shipment confirmation and hold check status, ownership, and the submitted revision', async t => {
  const revision = '20261124200000000000000';
  let status = 'APPROVED';
  let writes = 0;
  configureLocalOracle(async () => ({
    async getConnection() {
      return {
        async execute(sql, binds) {
          if (/^SELECT/.test(sql)) return { rows: [{ trip_routing_id: 7, routing_revision: revision, status }] };
          writes++;
          assert.match(sql, /status = 'APPROVED' AND .+ = :expectedRevision/);
          assert.match(sql, /customer\.route_customer_id = routing\.route_customer_id/);
          if (status !== 'APPROVED' || binds.expectedRevision !== revision) {
            throw Object.assign(new Error('Fixture conflict.'), { code: 'ORA-20089' });
          }
          status = sql.includes("SET status = 'HOLD'") ? 'HOLD' : 'CONFIRMED';
          return {};
        },
        async close() {},
      };
    },
  }));
  const { login, send } = await startFixture(t);
  const session = await login();
  const headers = { cookie: session.headers.get('set-cookie').split(';')[0], 'content-type': 'application/json' };
  const write = (action, body, prefix = '/api') => send(`${prefix}/shipping/shipment-orders/7/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });

  for (const prefix of ['/api', '/ords/fleetflow/api/v1']) {
    for (const action of ['confirm', 'hold']) {
      const response = await write(action, {}, prefix);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'TRIP_ROUTING_INVALID_INPUT');
    }
  }
  assert.equal(writes, 0);
  assert.equal((await write('confirm', { expectedRevision: '0'.repeat(23) })).status, 409);
  const held = await write('hold', { expectedRevision: revision });
  assert.equal(held.status, 200);
  assert.equal((await held.json()).record.status, 'HOLD');
  assert.equal((await write('confirm', { expectedRevision: revision })).status, 409);
  assert.equal(status, 'HOLD');
});

test('protected reads distinguish an Oracle timeout from unavailable evidence on both API aliases', async t => {
  let timeout = true;
  configureLocalOracle(async () => ({
    async getConnection() {
      return {
        async execute() {
          if (timeout) throw Object.assign(new Error('Fixture Oracle timeout'), { code: 'NJS-123' });
          return { rows: [] };
        },
        async close() {},
      };
    },
  }));
  const { login, send } = await startFixture(t);
  const session = await login();
  const headers = { cookie: session.headers.get('set-cookie').split(';')[0] };
  for (const prefix of ['/api', '/ords/fleetflow/api/v1']) {
    timeout = true;
    for (const path of ['/shipping/shipment-orders', '/shipping/trip-summary/FF-RND-FIXTURE-1']) {
      const response = await send(prefix + path, { headers });
      assert.equal(response.status, 504);
      const details = await response.json();
      assert.equal(details.correlationId, response.headers.get('x-correlation-id'));
      assert.match(details.title, /try again/i);
      assert.doesNotMatch(JSON.stringify(details), /Fixture Oracle timeout/);
    }
    timeout = false;
    const missing = await send(prefix + '/shipping/trip-summary/FF-RND-FIXTURE-1', { headers });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'FLEET_KNOWLEDGE_NOT_FOUND');
  }
});
