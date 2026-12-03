import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sqlPrelude = `set echo off
set verify off
set define off
set feedback off
set serveroutput on size unlimited
whenever oserror exit failure rollback
whenever sqlerror exit failure rollback`;
function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running Oracle provisioning.`);
  return value;
}

function password(name) {
  const value = required(name);
  if (/[^\x21-\x7E]|["&]/.test(value)) {
    throw new Error(`${name} must use printable ASCII without spaces, double quotes, or ampersands for SQLcl.`);
  }
  return `"${value}"`;
}

function sqlcl(folder, user, secret, sql, timeout) {
  const script = join(folder, `stage-${randomBytes(8).toString('hex')}.sql`);
  writeFileSync(script, `${sql}\nprompt FLEETFLOW_COMPLETE\nexit success commit\n`, { mode: 0o600 });
  const input = `${sqlPrelude}\nconnect ${user}/${secret}@FLEETFLOW_BOOTSTRAP\n@"${script}"\n`;
  return new Promise((resolve, reject) => {
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/PASSWORD|SECRET|TOKEN/i.test(key) && !/^FLEETFLOW_LINK_/i.test(key)));
    const child = spawn('sql', ['-S', '/nolog'], {
      env: { ...childEnv, TNS_ADMIN: folder },
      stdio: ['pipe', 'pipe', 'pipe'],
      signal: AbortSignal.timeout(timeout),
    });
    let stdout = '';
    let stderr = '';
    let startError;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', error => { startError = error.code; });
    child.on('close', code => {
      rmSync(script, { force: true });
      const diagnostics = `${stdout}\n${stderr}`;
      const errors = [...new Set(diagnostics.match(/\b(?:ORA|SP2|PLS)-\d{4,5}\b/g) ?? [])];
      if (startError || code !== 0 || errors.length > 0 || !/^FLEETFLOW_COMPLETE\s*$/m.test(stdout)) {
        const lastStep = [...stdout.matchAll(/^FLEETFLOW_STEP ([a-zA-Z0-9_.-]+)\s*$/gm)].at(-1)?.[1] ?? 'connect';
        const verification = stdout.match(/^FLEETFLOW_VERIFY [a-zA-Z0-9_ (),]+$/m)?.[0];
        const codes = errors.join(', ') || startError || `exit ${code}`;
        const lines = `${stderr}\n${stdout}`.split(/\r?\n/).filter(line => line.trim() && !/^DEBUG:/.test(line));
        const errorIndex = lines.findIndex(line => /\b(?:ORA|SP2|PLS)-\d{4,5}\b/.test(line));
        const safeDetails = lines.slice(Math.max(0, errorIndex - 8), errorIndex + 6).map(line => {
          for (const [key, value] of Object.entries(process.env)) {
            if (/PASSWORD|SECRET|TOKEN/i.test(key) && value) line = line.replaceAll(value, '[redacted]').replaceAll(value.replaceAll("'", "''"), '[redacted]');
          }
          return line.trim();
        }).join(' | ');
        reject(new Error(`Oracle ${user} step ${lastStep} failed (${codes}).${verification ? ` ${verification}` : ''}${safeDetails ? ` ${safeDetails}` : ''}`));
      } else {
        resolve();
      }
    });
    child.stdin.end(input);
  });
}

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
  const response = await client.generateAutonomousDatabaseWallet({
    autonomousDatabaseId: required('FLEETFLOW_ORACLE_DB_OCID'),
    generateAutonomousDatabaseWalletDetails: { generateType: 'SINGLE', password: `Aa1${randomBytes(24).toString('hex')}` },
  });
  const chunks = [];
  for await (const chunk of response.value) chunks.push(Buffer.from(chunk));
  const archive = join(folder, 'wallet.zip');
  writeFileSync(archive, Buffer.concat(chunks), { mode: 0o600 });
  const unzip = spawnSync('unzip', ['-qq', '-o', archive, '-d', folder], { encoding: 'utf8' });
  if (unzip.status !== 0) throw new Error('Could not extract the downloaded database wallet.');
  rmSync(archive, { force: true });
}


async function main() {
  const descriptor = required('FLEETFLOW_ORACLE_CONNECT');
  const dbName = required('FLEETFLOW_EXPECTED_DB_NAME').toLowerCase();
  const service = descriptor.match(/\(\s*service_name\s*=\s*([\w.-]+)\s*\)/i)?.[1]?.toLowerCase();
  if (/[^a-z0-9]/.test(dbName) || !/^\(\s*description\s*=/i.test(descriptor) || /[\r\n]/.test(descriptor) ||
      !/\(\s*protocol\s*=\s*tcps\s*\)/i.test(descriptor) || !service?.split('.')[0].split('_').includes(dbName)) {
    throw new Error('Supply the target mTLS TP descriptor for FLEETFLOW_EXPECTED_DB_NAME.');
  }
  const users = required('FLEETFLOW_DDS_LOCAL_USERS').split(',').map(x => x.trim().toLowerCase());
  if (users.length !== 2 || new Set(users).size !== 2 || !['operator1@mail.com', 'operator2@mail.com'].every(x => users.includes(x))) throw new Error('Expected the two FleetFlow operators.');
  const adminSecret = password('FLEETFLOW_ORACLE_ADMIN_PASSWORD');
  const sharedSecret = password('FLEETFLOW_DDS_LOCAL_USER_PASSWORD');
  const check = `DECLARE
BEGIN
  IF LOWER(SYS_CONTEXT('USERENV', 'SERVICE_NAME')) <> '${service}' THEN
    raise_application_error(-20094, 'Connected to an unexpected Oracle service.');
  END IF;
END;
/`;
  const escapedSecret = sharedSecret.replaceAll("'", "''");
  const workloadSql = `DECLARE\nBEGIN\n  FOR r IN (SELECT username, authentication_type FROM dba_end_users WHERE username IN ('FF_VECTOR_INDEXER', 'FF_DRIVER_ADAPTER')) LOOP\n    IF r.authentication_type = 'NONE' THEN\n      EXECUTE IMMEDIATE 'ALTER END USER ' || dbms_assert.simple_sql_name(r.username) || ' IDENTIFIED BY ${escapedSecret}';\n    END IF;\n  END LOOP;\nEND;\n/`;
  const folder = mkdtempSync(join(tmpdir(), 'fleetflow-operators-'));
  try {
    await downloadWallet(folder);
    writeFileSync(join(folder, 'tnsnames.ora'), `FLEETFLOW_BOOTSTRAP = ${descriptor}\n`, { mode: 0o600 });
    const verify = user => `DECLARE\n  l_user VARCHAR2(128);\nBEGIN\n  SELECT LOWER(TRIM(BOTH '"' FROM CAST(ORA_END_USER_CONTEXT.username AS VARCHAR2(128)))) INTO l_user FROM dual;\n  IF l_user IS NULL OR l_user <> '${user}' THEN\n    raise_application_error(-20094, 'Operator identity verification failed.');\n  END IF;\nEND;\n/`;
    // ORA-28007 can mean the configured password is already in use. Keep
    // going only to verify the actual login; an older forbidden password will
    // still fail that verification and leave the resource unsuccessful.
    const operatorSql = users.map(user => `BEGIN\n  EXECUTE IMMEDIATE 'ALTER END USER "${user}" IDENTIFIED BY ${escapedSecret}';\nEXCEPTION\n  WHEN OTHERS THEN IF SQLCODE <> -28007 THEN RAISE; END IF;\nEND;\n/`).join('\n');
    await sqlcl(folder, 'ADMIN', adminSecret, `${check}\nprompt FLEETFLOW_STEP operator-passwords\n${operatorSql}\n${workloadSql}`, 300_000);
    for (const user of users) await sqlcl(folder, `"${user}"`, sharedSecret, `${check}\nprompt FLEETFLOW_STEP operator-login\n${verify(user)}`, 300_000);
    console.log('Configured and verified both local operator logins.');
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
