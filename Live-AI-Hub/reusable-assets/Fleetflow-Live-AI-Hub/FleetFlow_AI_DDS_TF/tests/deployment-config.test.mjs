import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../server/dds-gateway.mjs';

test('local defaults keep discovery on loopback and network deployments fail closed', t => {
  const settings = {
    NODE_ENV: 'development',
    SESSION_SECRET: 'fixture deployment session secret only',
    FLEETFLOW_ORACLE_DB_CONNECT: 'fixture-service',
    FLEETFLOW_DDS_AUTH_MODE: 'local-direct',
  };
  const keys = [...Object.keys(settings), 'FLEETFLOW_BIND_HOST', 'APP_ORIGIN',
    'FLEETFLOW_SHARED_DATASET_ACCESS', 'FLEETFLOW_DURABLE_APPROVAL_RECEIPTS',
    'FLEETFLOW_DDS_AUTH_DISABLED', 'FLEETFLOW_DEMO_FIXTURES', 'FLEETFLOW_CSP_MODE', 'FLEETFLOW_INSTANCE_COUNT'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, settings);
  const local = loadConfig();
  assert.equal(local.listenHost, '127.0.0.1');
  assert.equal(local.protectedDeployment, false);
  assert.equal(local.cspMode, 'report-only');

  process.env.FLEETFLOW_BIND_HOST = '0.0.0.0';
  assert.throws(loadConfig, /HTTPS APP_ORIGIN/);
  process.env.APP_ORIGIN = 'https://fleetflow.example';
  assert.throws(loadConfig, /explicit FLEETFLOW_SHARED_DATASET_ACCESS/);
  process.env.FLEETFLOW_SHARED_DATASET_ACCESS = '{"fixture-operator":["crm-accounts"]}';
  assert.throws(loadConfig, /FLEETFLOW_DURABLE_APPROVAL_RECEIPTS=true/);
  process.env.FLEETFLOW_DURABLE_APPROVAL_RECEIPTS = 'true';
  const remote = loadConfig();
  assert.equal(remote.listenHost, '0.0.0.0');
  assert.equal(remote.protectedDeployment, true);
  assert.equal(remote.cspMode, 'enforce');
  const user = { localDirect: true, profile: { username: 'fixture-operator' } };
  assert.equal(remote.canAccessSharedDataset(user, 'crm-accounts'), true);
  assert.equal(remote.canAccessSharedDataset(user, 'crm-accounts:write'), false);
  process.env.FLEETFLOW_INSTANCE_COUNT = '2';
  assert.throws(loadConfig, /requires one application instance/);
  delete process.env.FLEETFLOW_INSTANCE_COUNT;
  process.env.FLEETFLOW_DEMO_FIXTURES = 'true';
  assert.throws(loadConfig, /loopback listener/);

  delete process.env.FLEETFLOW_DEMO_FIXTURES;
  delete process.env.FLEETFLOW_SHARED_DATASET_ACCESS;
  delete process.env.FLEETFLOW_BIND_HOST;
  process.env.NODE_ENV = 'production';
  assert.throws(loadConfig, /explicit FLEETFLOW_SHARED_DATASET_ACCESS/);
});
