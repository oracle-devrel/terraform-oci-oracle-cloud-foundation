import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ROUTE_SQL = new URL('./023_arcgis_route_metrics.sql', import.meta.url);

function configured(value) {
  const text = String(value ?? '').trim();
  return text && !/^<?(?:your_|replace_|<)/i.test(text) ? text : '';
}

function oracleConfiguration(env = process.env) {
  const user = configured(env.FLEETFLOW_ORACLE_DB_USER) || configured(env.FLEETFLOW_CRM_DB_USER);
  const password = configured(env.FLEETFLOW_ORACLE_DB_PASSWORD) || configured(env.FLEETFLOW_CRM_DB_PASSWORD);
  const connect = configured(env.FLEETFLOW_ORACLE_DB_CONNECT) || configured(env.FLEETFLOW_CRM_DB_CONNECT);
  const tnsAdmin = configured(env.FLEETFLOW_ORACLE_TNS_ADMIN) || configured(env.FLEETFLOW_CRM_TNS_ADMIN);
  if (user.toUpperCase() !== 'FLEETFLOWUSER' || !password || !connect || !tnsAdmin) {
    throw new Error('Deployment requires the configured FLEETFLOWUSER Oracle connection.');
  }
  return { user, password, connect, tnsAdmin };
}

function oracleLiteral(value) { return `'${String(value).replaceAll("'", "''")}'`; }

function deploy(sql, config) {
  return new Promise((resolveDeployment, rejectDeployment) => {
    const child = spawn('sql', ['-S', '-L', '/nolog'], {
      env: { ...process.env, TNS_ADMIN: config.tnsAdmin },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', () => rejectDeployment(new Error('SQLcl could not be started for ArcGIS route-metrics deployment.')));
    child.on('close', (exitCode) => {
      if (exitCode !== 0 || /(?:ORA-|SP2-|Connection failed)/i.test(`${stdout}\n${stderr}`)) {
        const diagnostic = `${stdout}\n${stderr}`.match(/(?:ORA-|SP2-|Connection failed)[^\r\n]*/i)?.[0]?.slice(0, 400) ?? 'an unreadable SQLcl error';
        rejectDeployment(new Error(`ArcGIS route-metrics deployment failed: ${diagnostic}`));
        return;
      }
      resolveDeployment();
    });
    child.stdin.end(sql);
  });
}

const config = oracleConfiguration();
const token = configured(process.env.FLEETFLOW_ARCGIS_AGENT_TOKEN);
if (!token) throw new Error('FLEETFLOW_ARCGIS_AGENT_TOKEN is required to create the server-side ArcGIS credential.');

const password = config.password.replaceAll('"', '""');
const routeSql = readFileSync(ROUTE_SQL, 'utf8');
const sql = `set echo off termout off feedback off verify off define off
whenever sqlerror exit sql.sqlcode rollback
connect ${config.user}/"${password}"@${config.connect}
declare
  l_credential_count number;
begin
  select count(*) into l_credential_count
    from user_credentials
   where credential_name = 'FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED';
  if l_credential_count <> 0 then
    raise_application_error(-20126, 'FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED already exists; deployment refuses to overwrite credentials.');
  end if;
  dbms_cloud.create_credential(
    credential_name => 'FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED',
    username => 'TOKEN',
    password => ${oracleLiteral(token)},
    comments => 'FleetFlow ArcGIS Route /solve metrics bearer credential'
  );
end;
/
commit;
${routeSql}
declare
  l_package_count number;
  l_credential_count number;
begin
  select count(*) into l_package_count from user_objects where object_name = 'FLEETFLOW_ARCGIS_ROUTE' and object_type in ('PACKAGE', 'PACKAGE BODY') and status = 'VALID';
  select count(*) into l_credential_count from user_credentials where credential_name = 'FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED';
  if l_package_count <> 2 or l_credential_count <> 1 then
    raise_application_error(-20126, 'ArcGIS route-metrics deployment verification failed.');
  end if;
end;
/
commit;
exit
`;

await deploy(sql, config);
console.log(JSON.stringify({ status: 'deployed', schema: 'FLEETFLOWUSER', package: 'FLEETFLOW_ARCGIS_ROUTE', credential: 'FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED' }));
