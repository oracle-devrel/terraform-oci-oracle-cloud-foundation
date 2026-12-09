import { spawn } from 'node:child_process';

function configured(value) {
  const text = String(value ?? '').trim();
  return text && !/^<?(?:your_|replace_|<)/i.test(text) ? text : '';
}

const user = configured(process.env.FLEETFLOW_ORACLE_ADMIN_USER);
const password = configured(process.env.FLEETFLOW_ORACLE_ADMIN_PASSWORD);
const connect = configured(process.env.FLEETFLOW_ORACLE_ADMIN_CONNECT) || configured(process.env.FLEETFLOW_ORACLE_DB_CONNECT);
const tnsAdmin = configured(process.env.FLEETFLOW_ORACLE_ADMIN_TNS_ADMIN) || configured(process.env.FLEETFLOW_ORACLE_TNS_ADMIN);
if (user.toUpperCase() !== 'ADMIN' || !password || !connect || !tnsAdmin) {
  throw new Error('ArcGIS Route ACL setup requires the configured ADMIN Oracle connection.');
}

const child = spawn('sql', ['-S', '-L', '/nolog'], {
  env: { ...process.env, TNS_ADMIN: tnsAdmin },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', (chunk) => { output += chunk; });
child.stderr.on('data', (chunk) => { output += chunk; });
child.on('error', () => { throw new Error('SQLcl could not be started for ArcGIS Route ACL setup.'); });
child.on('close', (exitCode) => {
  if (exitCode !== 0 || /(?:ORA-|SP2-|Connection failed)/i.test(output)) {
    const diagnostic = output.match(/(?:ORA-|SP2-|Connection failed)[^\r\n]*/i)?.[0]?.slice(0, 500) ?? 'an unreadable SQLcl error';
    throw new Error('ArcGIS Route ACL setup failed: ' + diagnostic);
  }
  console.log(JSON.stringify({ status: 'enabled', principal: 'FLEETFLOWUSER', host: 'route-api.arcgis.com', port: 443, privilege: 'CONNECT' }));
});

child.stdin.end([
  'connect ' + user + '/"' + password.replaceAll('"', '""') + '"@' + connect,
  'whenever sqlerror exit sql.sqlcode rollback',
  'begin',
  '  dbms_network_acl_admin.append_host_ace(',
  "    host => 'route-api.arcgis.com',",
  '    lower_port => 443,',
  '    upper_port => 443,',
  '    ace => xs$ace_type(',
  "      privilege_list => xs$name_list('connect'),",
  "      principal_name => 'FLEETFLOWUSER',",
  '      principal_type => xs_acl.ptype_db',
  '    )',
  '  );',
  'exception when others then',
  '  if sqlcode <> -24243 then raise; end if;',
  'end;',
  '/',
  'commit;',
  'exit',
].join('\n'));
