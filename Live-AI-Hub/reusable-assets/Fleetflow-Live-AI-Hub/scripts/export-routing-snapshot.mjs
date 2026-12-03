import { createRequire } from 'node:module';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// Read credentials from an existing FleetFlow app environment, not Terraform state.
const envFile = process.env.FLEETFLOW_SNAPSHOT_ENV_FILE;
if (!envFile || !existsSync(envFile)) throw new Error('Set FLEETFLOW_SNAPSHOT_ENV_FILE to the protected application .env file.');
process.loadEnvFile(envFile);
const require = createRequire(new URL('../FleetFlow_AI_DDS_TF/package.json', import.meta.url));
const oracle = require('oracledb');
const output = resolve(process.env.FLEETFLOW_SNAPSHOT_FILE || 'private-data/routing-snapshot.local.json');
const wallet = process.env.FLEETFLOW_ORACLE_TNS_ADMIN || process.env.DB_CONFIG_DIR;
const config = {
  user: process.env.FLEETFLOW_ORACLE_DB_USER,
  password: process.env.FLEETFLOW_ORACLE_DB_PASSWORD,
  connectString: process.env.FLEETFLOW_ORACLE_DB_CONNECT || process.env.DB_CONNECT_STRING,
  configDir: wallet,
  walletLocation: process.env.FLEETFLOW_ORACLE_WALLET_LOCATION || wallet,
};
const walletPassword = process.env.FLEETFLOW_ORACLE_WALLET_PASSWORD || process.env.DB_WALLET_PASSWORD;
if (walletPassword) config.walletPassword = walletPassword;
const expectedDb = process.env.FLEETFLOW_EXPECTED_DB_NAME?.toLowerCase();
if (!expectedDb || !/^[a-z][a-z0-9]{0,13}$/.test(expectedDb)) throw new Error('Set FLEETFLOW_EXPECTED_DB_NAME to the target database name.');
if (config.user?.toUpperCase() !== 'FLEETFLOWUSER' || !config.password || !config.connectString || !wallet) throw new Error('The application environment must contain FLEETFLOWUSER credentials and wallet settings.');
const options = { outFormat: oracle.OUT_FORMAT_OBJECT, fetchTypeHandler: ({ dbType }) => dbType === oracle.DB_TYPE_CLOB ? { type: oracle.STRING } : undefined };
const sql = {
  customers: 'select route_customer_id, customer_name, operator_name from ff_route_customers order by route_customer_id',
  drivers: 'select route_driver_id, driver_name from ff_route_drivers order by route_driver_id',
  equipment: 'select equipment_id, equipment_name, time_sensitive from ff_equipments order by equipment_id',
  routes: `select trip_routing_id,trip_id,source_location,destination,route_customer_id,customer_name,operator_name,route_driver_id,driver_name,equipment_id,equipment_name,equipment_time_sensitive,equipment_quantity,to_char(shipment_at,'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM') shipment_at,ai_recommendation_md,selected_route,approver_comments,approver_comment,trip_status,approved_by,to_char(approved_at,'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM') approved_at,dds_agent_id,dds_agent_name,dds_agent_username,to_char(dds_agent_selected_at,'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM') dds_agent_selected_at,status,to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM') created_at,to_char(recommendation_updated_at,'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM') recommendation_updated_at from ff_trip_routing order by trip_routing_id`,
  summaries: `select trip_id,trip_summary_markdown,trip_summary_llm,to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM') created_at,to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM') updated_at from ff_trip_summary order by trip_id`,
};
let connection;
try {
  if (existsSync(output)) throw new Error('Snapshot file already exists. Choose a new path; do not overwrite an existing snapshot.');
  connection = await oracle.getConnection(config);
  await connection.execute('SET TRANSACTION READ ONLY');
  const identity = (await connection.execute("select sys_context('USERENV','SESSION_USER') owner,sys_context('USERENV','SERVICE_NAME') service from dual", {}, options)).rows[0];
  if (identity.OWNER !== 'FLEETFLOWUSER' || !identity.SERVICE?.toLowerCase().split('.')[0].split('_').includes(expectedDb)) throw new Error('Connected to an unexpected schema or database.');
  const snapshot = { format: 'fleetflow-routing-snapshot-v1', exportedAt: new Date().toISOString() };
  for (const [name, statement] of Object.entries(sql)) snapshot[name] = (await connection.execute(statement, {}, options)).rows;
  if (!snapshot.routes.length) throw new Error('The target contains no routing records to snapshot.');
  const ids = new Set(snapshot.routes.map(row => row.TRIP_ID));
  if (ids.size !== snapshot.routes.length || snapshot.summaries.some(row => !ids.has(row.TRIP_ID))) throw new Error('Routing records and summaries are inconsistent.');
  const folder = dirname(output);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if ((statSync(folder).mode & 0o077) !== 0) throw new Error('The snapshot directory must be accessible only to its owner.');
  writeFileSync(output, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
  console.log(`Created protected routing snapshot: ${snapshot.routes.length} routes, ${snapshot.summaries.length} summaries, without vectors.`);
} catch (error) {
  console.error(`Snapshot export failed: ${error.code || error.message}`);
  process.exitCode = 1;
} finally {
  if (connection) await connection.close();
}
