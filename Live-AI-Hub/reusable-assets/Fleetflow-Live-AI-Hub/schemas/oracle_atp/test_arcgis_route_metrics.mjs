import { spawn } from 'node:child_process';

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
    throw new Error('Route-metrics test requires the configured FLEETFLOWUSER Oracle connection.');
  }
  return { user, password, connect, tnsAdmin };
}

function run(sql, config) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('sql', ['-S', '-L', '/nolog'], {
      env: { ...process.env, TNS_ADMIN: config.tnsAdmin },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', () => rejectRun(new Error('SQLcl could not be started for ArcGIS route-metrics test.')));
    child.on('close', (exitCode) => {
      if (exitCode !== 0 || /(?:ORA-|SP2-|Connection failed)/i.test(`${stdout}\n${stderr}`)) {
        const diagnostic = `${stdout}\n${stderr}`.match(/(?:ORA-|SP2-|Connection failed)[^\r\n]*/i)?.[0]?.slice(0, 500) ?? 'an unreadable SQLcl error';
        rejectRun(new Error(`ArcGIS route-metrics test failed: ${diagnostic}`));
        return;
      }
      const match = stdout.match(/\{\s*"distanceKm"\s*:\s*[\d.]+\s*,\s*"durationMinutes"\s*:\s*[\d.]+\s*\}/);
      if (!match) {
        rejectRun(new Error('ArcGIS route-metrics test returned no readable metrics.'));
        return;
      }
      resolveRun(JSON.parse(match[0]));
    });
    child.stdin.end(sql);
  });
}

const config = oracleConfiguration();
const password = config.password.replaceAll('"', '""');
const sql = `connect ${config.user}/"${password}"@${config.connect}
whenever sqlerror exit sql.sqlcode rollback
set serveroutput on size unlimited feedback off verify off
declare
  l_distance_km number;
  l_duration_minutes number;
begin
  fleetflow_arcgis_route.get_route_metrics(
    p_from_longitude => 77.5946,
    p_from_latitude => 12.9716,
    p_to_longitude => 80.2707,
    p_to_latitude => 13.0827,
    p_distance_km => l_distance_km,
    p_duration_minutes => l_duration_minutes
  );
  if l_distance_km <= 0 or l_duration_minutes <= 0 then
    raise_application_error(-20127, 'ArcGIS route-metrics values must be positive.');
  end if;
  dbms_output.put_line(
    '{"distanceKm":' || to_char(l_distance_km, 'TM9', 'NLS_NUMERIC_CHARACTERS = ''.,''')
    || ',"durationMinutes":' || to_char(l_duration_minutes, 'TM9', 'NLS_NUMERIC_CHARACTERS = ''.,''') || '}'
  );
end;
/
exit
`;

const metrics = await run(sql, config);
console.log(JSON.stringify({ status: 'passed', ...metrics }));
