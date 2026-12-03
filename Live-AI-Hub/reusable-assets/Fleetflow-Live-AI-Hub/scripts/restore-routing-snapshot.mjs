import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readRoutingSnapshot, snapshotRestoreDecision } from './routing-snapshot.mjs';

function required(name) { const value = process.env[name]; if (!value) throw new Error(`Set ${name} before restoring the routing snapshot.`); return value; }
async function downloadWallet(folder) {
  // Use the application's pinned OCI SDK; never store the wallet in Terraform state.
  const require = createRequire(new URL('../FleetFlow_AI_DDS_TF/package.json', import.meta.url));
  const common = require('oci-common');
  const { DatabaseClient } = require('oci-database');
  const auth = required('FLEETFLOW_OCI_AUTH');
  let authenticationDetailsProvider;
  if (auth === 'APIKey') {
    authenticationDetailsProvider = new common.ConfigFileAuthenticationDetailsProvider(undefined, process.env.FLEETFLOW_OCI_CONFIG_PROFILE || 'DEFAULT');
  } else if (auth === 'InstancePrincipal') {
    authenticationDetailsProvider = await new common.InstancePrincipalsAuthenticationDetailsProviderBuilder().build();
  } else {
    throw new Error('Wallet download supports APIKey and InstancePrincipal authentication.');
  }
  const client = new DatabaseClient({ authenticationDetailsProvider });
  client.regionId = required('FLEETFLOW_OCI_REGION');
  const walletPassword = `Aa1${randomBytes(24).toString('hex')}`;
  const response = await client.generateAutonomousDatabaseWallet({
    autonomousDatabaseId: required('FLEETFLOW_ORACLE_DB_OCID'),
    generateAutonomousDatabaseWalletDetails: { generateType: 'SINGLE', password: walletPassword },
  });
  const chunks = [];
  for await (const chunk of response.value) chunks.push(Buffer.from(chunk));
  const archive = join(folder, 'wallet.zip');
  writeFileSync(archive, Buffer.concat(chunks), { mode: 0o600 });
  const unzip = spawnSync('unzip', ['-qq', '-o', archive, '-d', folder], { encoding: 'utf8' });
  if (unzip.status !== 0) throw new Error('Could not extract the downloaded database wallet.');
  rmSync(archive, { force: true });
  return walletPassword;
}



const require = createRequire(new URL('../FleetFlow_AI_DDS_TF/package.json', import.meta.url));
const oracle = require('oracledb');
const options = { outFormat: oracle.OUT_FORMAT_OBJECT, autoCommit: false };
const timeFormat = `YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM`;
const time = name => `to_timestamp_tz(:${name}, '${timeFormat}')`;
const clob = value => ({ val: value ?? null, type: oracle.DB_TYPE_CLOB });
const assert = (ok, message) => { if (!ok) throw new Error(message); };

async function main() {
  const snapshot = readRoutingSnapshot(resolve(required('FLEETFLOW_SNAPSHOT_PATH')));
  const descriptor = required('FLEETFLOW_ORACLE_CONNECT');
  const dbName = required('FLEETFLOW_EXPECTED_DB_NAME').toLowerCase();
  const service = descriptor.match(/\(\s*service_name\s*=\s*([\w.-]+)\s*\)/i)?.[1]?.toLowerCase();
  if (/[^a-z0-9]/.test(dbName) || !/^\(\s*description\s*=/i.test(descriptor) || /[\r\n]/.test(descriptor) ||
      !/\(\s*protocol\s*=\s*tcps\s*\)/i.test(descriptor) || !service?.split('.')[0].split('_').includes(dbName)) throw new Error('Unexpected target descriptor.');
  const folder = mkdtempSync(join(tmpdir(), 'fleetflow-restore-'));
  let connection;
  try {
    const walletPassword = await downloadWallet(folder);
    connection = await oracle.getConnection({ user: 'FLEETFLOWUSER', password: required('FLEETFLOW_ORACLE_DB_PASSWORD'), connectString: descriptor, configDir: folder, walletLocation: folder, walletPassword });
    const identity = (await connection.execute("select sys_context('USERENV','SESSION_USER') owner,sys_context('USERENV','SERVICE_NAME') service from dual", {}, options)).rows[0];
    assert(identity.OWNER === 'FLEETFLOWUSER' && identity.SERVICE?.toLowerCase() === service, 'Connected to an unexpected target database.');
    await connection.execute('lock table ff_trip_routing in exclusive mode wait 10', {}, options);
    await connection.execute('lock table ff_route_customers in exclusive mode wait 10', {}, options);
    const existingRoutes = (await connection.execute('select trip_id from ff_trip_routing', {}, options)).rows;
    const existingSummaries = (await connection.execute('select trip_id from ff_trip_summary', {}, options)).rows;
    const decision = snapshotRestoreDecision(snapshot, existingRoutes.map(r => r.TRIP_ID), existingSummaries.map(r => r.TRIP_ID));
    if (decision === 'preserve') {
      await connection.rollback();
      console.log('Routing snapshot is already represented; preserved existing target records.');
      return;
    }
    async function refs(table, idField, nameField) {
      const result = await connection.execute(`select ${idField} id,${nameField} name from ${table}`, {}, options);
      return new Map(result.rows.map(x => [x.NAME, x.ID]));
    }
    let customers = await refs('ff_route_customers', 'route_customer_id', 'customer_name');
    let drivers = await refs('ff_route_drivers', 'route_driver_id', 'driver_name');
    let equipment = await refs('ff_equipments', 'equipment_id', 'equipment_name');
    const missingC = snapshot.customers.filter(r => !customers.has(r.CUSTOMER_NAME)).map(r => ({ name: r.CUSTOMER_NAME, op_name: r.OPERATOR_NAME }));
    const missingD = snapshot.drivers.filter(r => !drivers.has(r.DRIVER_NAME)).map(r => ({ name: r.DRIVER_NAME }));
    const missingE = snapshot.equipment.filter(r => !equipment.has(r.EQUIPMENT_NAME)).map(r => ({ name: r.EQUIPMENT_NAME, flag: r.TIME_SENSITIVE }));
    if (missingC.length) await connection.executeMany('insert into ff_route_customers(customer_name,operator_name) values (:name,:op_name)', missingC, { autoCommit: false });
    if (missingD.length) await connection.executeMany('insert into ff_route_drivers(driver_name) values (:name)', missingD, { autoCommit: false });
    if (missingE.length) await connection.executeMany('insert into ff_equipments(equipment_name,time_sensitive) values (:name,:flag)', missingE, { autoCommit: false });
    await connection.executeMany('update ff_route_customers set operator_name=:op_name where customer_name=:name and operator_name<>:op_name', snapshot.customers.map(r => ({ name: r.CUSTOMER_NAME, op_name: r.OPERATOR_NAME })), { autoCommit: false });
    await connection.executeMany('update ff_equipments set time_sensitive=:flag where equipment_name=:name and time_sensitive<>:flag', snapshot.equipment.map(r => ({ name: r.EQUIPMENT_NAME, flag: r.TIME_SENSITIVE })), { autoCommit: false });
    customers = await refs('ff_route_customers', 'route_customer_id', 'customer_name');
    drivers = await refs('ff_route_drivers', 'route_driver_id', 'driver_name');
    equipment = await refs('ff_equipments', 'equipment_id', 'equipment_name');
    const insertRoute = `insert into ff_trip_routing (trip_id,source_location,destination,route_customer_id,customer_name,operator_name,route_driver_id,driver_name,equipment_id,equipment_name,equipment_time_sensitive,equipment_quantity,shipment_at,ai_recommendation_md,selected_route,approver_comments,approver_comment,trip_status,approved_by,approved_at,dds_agent_id,dds_agent_name,dds_agent_username,dds_agent_selected_at,status,created_at,recommendation_updated_at) values (:trip,:origin,:destination,:customerId,:customerName,:op_name,:driverId,:driverName,:equipmentId,:equipmentName,:flag,:quantity,${time('shipment')},:recommendation,:selected,:comments,:comment_text,:tripStatus,:approvedBy,${time('approvedAt')},:agentId,:agentName,:agentUsername,${time('agentAt')},:status,${time('created')},${time('updated')})`;
    for (const r of snapshot.routes) await connection.execute(insertRoute, {
      trip:r.TRIP_ID, origin:r.SOURCE_LOCATION, destination:r.DESTINATION, customerId:customers.get(r.CUSTOMER_NAME), customerName:r.CUSTOMER_NAME, op_name:r.OPERATOR_NAME,
      driverId:drivers.get(r.DRIVER_NAME), driverName:r.DRIVER_NAME, equipmentId:equipment.get(r.EQUIPMENT_NAME), equipmentName:r.EQUIPMENT_NAME,
      flag:r.EQUIPMENT_TIME_SENSITIVE, quantity:r.EQUIPMENT_QUANTITY, shipment:r.SHIPMENT_AT, recommendation:clob(r.AI_RECOMMENDATION_MD), selected:r.SELECTED_ROUTE,
      comments:clob(r.APPROVER_COMMENTS), comment_text:clob(r.APPROVER_COMMENT), tripStatus:r.TRIP_STATUS, approvedBy:r.APPROVED_BY, approvedAt:r.APPROVED_AT,
      agentId:r.DDS_AGENT_ID, agentName:r.DDS_AGENT_NAME, agentUsername:r.DDS_AGENT_USERNAME, agentAt:r.DDS_AGENT_SELECTED_AT, status:r.STATUS, created:r.CREATED_AT, updated:r.RECOMMENDATION_UPDATED_AT,
    }, options);
    const insertSummary = `insert into ff_trip_summary(trip_id,trip_summary_markdown,trip_summary_llm,created_at,updated_at) values (:trip,:markdown,:llm,${time('created')},${time('updated')})`;
    for (const r of snapshot.summaries) await connection.execute(insertSummary, { trip:r.TRIP_ID, markdown:clob(r.TRIP_SUMMARY_MARKDOWN), llm:clob(r.TRIP_SUMMARY_LLM), created:r.CREATED_AT, updated:r.UPDATED_AT }, options);
    const counts = (await connection.execute('select (select count(*) from ff_trip_routing) routes,(select count(*) from ff_trip_summary) summaries,(select count(*) from ff_trip_summary where trip_summary_embedding is not null) vectors from dual', {}, options)).rows[0];
    assert(counts.ROUTES === snapshot.routes.length && counts.SUMMARIES === snapshot.summaries.length && counts.VECTORS === 0, 'Restored snapshot counts do not match.');
    const expected = new Map(); for (const r of snapshot.routes) { const k = `${r.OPERATOR_NAME}|${r.STATUS}`; expected.set(k, (expected.get(k) || 0) + 1); }
    const actual = (await connection.execute('select operator_name,status,count(*) n from ff_trip_routing group by operator_name,status', {}, options)).rows;
    assert(actual.length === expected.size && actual.every(r => expected.get(`${r.OPERATOR_NAME}|${r.STATUS}`) === r.N), 'Restored operator assignments do not match.');
    await connection.commit();
    console.log(`Restored ${counts.ROUTES} routing records and ${counts.SUMMARIES} summaries without vectors.`);
  } catch (error) {
    if (connection) try { await connection.rollback(); } catch {}
    throw error;
  } finally {
    if (connection) await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
main().catch(error => {
  let message = String(error.message || error.code || 'unknown');
  for (const [key, value] of Object.entries(process.env)) if (/PASSWORD|SECRET|TOKEN/i.test(key) && value) message = message.replaceAll(value, '[redacted]');
  console.error(`Routing restore failed: ${message}`); process.exitCode = 1;
});
