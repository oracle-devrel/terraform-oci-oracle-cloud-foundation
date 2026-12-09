import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceSeedSql } from '../schemas/oracle_atp/reference-seed.mjs';
import { externalSourceSql } from './oracle-external-sources.mjs';

const scripts = fileURLToPath(new URL('./', import.meta.url));
const source = fileURLToPath(new URL('../schemas/oracle_atp/', import.meta.url));
const manifest = JSON.parse(readFileSync(join(scripts, 'oracle-sources.json'), 'utf8'));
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

function loadSql(file, includeIntegration = false) {
  const contents = readFileSync(join(source, file), 'utf8');
  const section = /^[\t ]*-- fleetflow-bootstrap: begin (integration|superseded)\r?\n[\s\S]*?^[\t ]*-- fleetflow-bootstrap: end \1[\t ]*$/gm;
  const base = contents.replace(section, '');
  if ([...contents.matchAll(section)].length !== (manifest.integrationSections[file] ?? 0) ||
      /-- fleetflow-bootstrap: (?:begin|end)/.test(base)) {
    throw new Error(`Review the deployment section markers in ${file}.`);
  }

  const sql = (includeIntegration ? contents : base)
    .replace(/^[\t ]*set define off verify off feedback on serveroutput on size unlimited[\t ]*$/gim, '')
    .replace(/^[\t ]*whenever sqlerror exit sql\.sqlcode(?: rollback)?[\t ]*$/gim, '')
    .replace(/^@@([\w.]+\.sql)\s*$/gm, (_, included) => {
    if (!manifest.dependencies.includes(included)) throw new Error(`Add ${included} to oracle-sources.json.`);
    return `${loadSql(included, includeIntegration)}\nprompt FLEETFLOW_STEP ${file}\n`;
  });
  return `prompt FLEETFLOW_STEP ${file}\n${sql}\n`;
}

function sqlcl(folder, user, secret, sql, timeout) {
  const script = join(folder, `stage-${randomBytes(8).toString('hex')}.sql`);
  writeFileSync(script, `${sql}\nprompt FLEETFLOW_COMPLETE\nexit success commit\n`, { mode: 0o600 });
  const input = `${sqlPrelude}\nconnect ${user}/${secret}@FLEETFLOW_BOOTSTRAP\n@"${script}"\n`;
  return new Promise((resolve, reject) => {
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:FLEETFLOW_LINK_.*|FLEETFLOW_.*PASSWORD|TF_VAR_.*password)$/.test(key)));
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
            if (/PASSWORD|SECRET|TOKEN/i.test(key) && value) line = line.replaceAll(value, '[redacted]');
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
  const mode = process.argv[2] ?? 'install';
  if (!['install', 'configure-dds', 'configure-links'].includes(mode) || process.argv.length > 3) {
    throw new Error('Usage: node scripts/provision-oracle.mjs [install|configure-dds|configure-links]');
  }

  const descriptor = required('FLEETFLOW_ORACLE_CONNECT');
  const dbName = required('FLEETFLOW_EXPECTED_DB_NAME').toLowerCase();
  const service = descriptor.match(/\(\s*service_name\s*=\s*([\w.-]+)\s*\)/i)?.[1]?.toLowerCase();
  if (/[^a-z0-9]/.test(dbName) || !/^\(\s*description\s*=/i.test(descriptor) || /[\r\n]/.test(descriptor) ||
      !/\(\s*protocol\s*=\s*tcps\s*\)/i.test(descriptor) || !service?.split('.')[0].split('_').includes(dbName)) {
    throw new Error('Supply the Terraform TLS TP descriptor for FLEETFLOW_EXPECTED_DB_NAME.');
  }

  const targetCheck = `
DECLARE
  actual_service VARCHAR2(256) := LOWER(SYS_CONTEXT('USERENV', 'SERVICE_NAME'));
BEGIN
  IF actual_service IS NULL OR actual_service <> '${service}' THEN
    raise_application_error(-20094, 'Connected to an unexpected Oracle service.');
  END IF;
END;
/`;
  const adminSecret = password('FLEETFLOW_ORACLE_ADMIN_PASSWORD');
  const folder = mkdtempSync(join(tmpdir(), 'fleetflow-tns-'));
  try {
    await downloadWallet(folder);
    writeFileSync(join(folder, 'tnsnames.ora'), `FLEETFLOW_BOOTSTRAP = ${descriptor}\n`, { mode: 0o600 });
    if (mode === 'configure-dds') {
      const ddsUsers = {
        '"operator1@mail.com"': 'FLEETFLOW_OPERATOR1_PASSWORD',
        '"operator2@mail.com"': 'FLEETFLOW_OPERATOR2_PASSWORD',
        FF_VECTOR_INDEXER: 'FLEETFLOW_INDEXER_PASSWORD',
        FF_DRIVER_ADAPTER: 'FLEETFLOW_DRIVER_ADAPTER_PASSWORD',
      };
      const operations = Object.entries(ddsUsers).map(([user, name]) => `ALTER END USER ${user} IDENTIFIED BY ${password(name)};`);
      await sqlcl(folder, 'ADMIN', adminSecret, `${targetCheck}\nprompt FLEETFLOW_STEP configure-dds\n${operations.join('\n')}`, 300_000);
      console.log('Configured FleetFlow DDS operator and workload passwords.');
      return;
    }

    const ownerSecret = password('FLEETFLOW_ORACLE_DB_PASSWORD');
    if (mode === 'configure-links') {
      const connections = externalSourceSql(required('FLEETFLOW_EXTERNAL_SOURCES_FILE'));
      const linkedSql = manifest.external.map(file => loadSql(file, true)).join('\n');
      await sqlcl(folder, 'ADMIN', adminSecret, `${targetCheck}\n${connections.admin}`, 900_000);
      await sqlcl(folder, 'FLEETFLOWUSER', ownerSecret, `${targetCheck}\n${connections.owner}`, 900_000);
      await sqlcl(folder, 'ADMIN', adminSecret, `${targetCheck}\n${linkedSql}\n${connections.verify}`, 900_000);
      console.log('Configured and verified Oracle connections to Azure SQL, MongoDB, and Databricks.');
      return;
    }

    const ownerSql = manifest.owner.map(file => loadSql(file)).join('\n');
    const adminSql = manifest.admin.map(file => loadSql(file)).join('\n');
    const seed = process.env.FLEETFLOW_SEED_ORACLE_DEMO_DATA ?? 'true';
    if (!['true', 'false'].includes(seed)) throw new Error('FLEETFLOW_SEED_ORACLE_DEMO_DATA must be true or false.');
    const seedSql = seed === 'true' ? `${loadSql('006_transport_seed.sql')}
prompt FLEETFLOW_STEP reference-seed
${referenceSeedSql(source)}
DECLARE
  shipments NUMBER;
  operators NUMBER;
BEGIN
  SELECT COUNT(*) INTO shipments FROM ff_shipment WHERE shipment_id LIKE 'SHP-%';
  SELECT COUNT(DISTINCT operator_name) INTO operators FROM ff_route_customers;
  IF shipments < 50 OR operators <> 2 THEN
    raise_application_error(-20094, 'FleetFlow transport fixtures or operator assignments are missing.');
  END IF;
END;
/` : '';

    await sqlcl(folder, 'ADMIN', adminSecret, `${targetCheck}
prompt FLEETFLOW_STEP create-owner
CREATE USER IF NOT EXISTS FLEETFLOWUSER IDENTIFIED BY ${ownerSecret} DEFAULT TABLESPACE DATA QUOTA UNLIMITED ON DATA;
GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE PROCEDURE, CREATE TRIGGER, CREATE SEQUENCE,
      CREATE DATABASE LINK, CREATE JOB, CREATE CREDENTIAL TO FLEETFLOWUSER;
GRANT EXECUTE ON DBMS_CLOUD TO FLEETFLOWUSER;
GRANT EXECUTE ON DBMS_CLOUD_AI TO FLEETFLOWUSER;
GRANT EXECUTE ON DBMS_CLOUD_AI_AGENT TO FLEETFLOWUSER;
GRANT EXECUTE ON DBMS_SCHEDULER TO FLEETFLOWUSER;
GRANT EXECUTE ON DBMS_VECTOR_CHAIN TO FLEETFLOWUSER;`, 300_000);
    await sqlcl(folder, 'FLEETFLOWUSER', ownerSecret, `${targetCheck}\n${ownerSql}\n${seedSql}`, 900_000);
    const verify = readFileSync(join(scripts, 'oracle-verify.sql'), 'utf8');
    await sqlcl(folder, 'ADMIN', adminSecret, `${targetCheck}\n${adminSql}\nprompt FLEETFLOW_STEP oracle-verify.sql\n${verify}`, 900_000);
    console.log('Installed and verified the FleetFlow Oracle schema and DDS grants.');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
