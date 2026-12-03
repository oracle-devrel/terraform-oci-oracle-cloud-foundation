import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import oracledb from 'oracledb';
import { verifySelectAiPolicy } from './verify-select-ai-policy.mjs';

const args = process.argv.slice(2);
const selectAi = args[0] === '--select-ai';
const [settingsFile, migration = '037'] = selectAi ? args.slice(1) : args;
if (!settingsFile || !['035', '036', '037'].includes(migration)) {
  console.error('Usage: npm run check:oracle-release -- <settings-file> [035|036|037]');
  console.error('       npm run check:select-ai -- <settings-file>');
  process.exit(2);
}

function connectionOptions(settings, admin = false) {
  const dir = (admin && settings.FLEETFLOW_ORACLE_ADMIN_TNS_ADMIN)
    || settings.FLEETFLOW_ORACLE_TNS_ADMIN || settings.DB_CONFIG_DIR;
  return {
    user: admin ? settings.FLEETFLOW_ORACLE_ADMIN_USER : settings.FLEETFLOW_ORACLE_DB_USER,
    password: admin ? settings.FLEETFLOW_ORACLE_ADMIN_PASSWORD : settings.FLEETFLOW_ORACLE_DB_PASSWORD,
    connectString: (admin && settings.FLEETFLOW_ORACLE_ADMIN_CONNECT)
      || settings.FLEETFLOW_ORACLE_DB_CONNECT || settings.DB_CONNECT_STRING,
    configDir: dir,
    walletLocation: (admin && settings.FLEETFLOW_ORACLE_ADMIN_TNS_ADMIN)
      || settings.FLEETFLOW_ORACLE_WALLET_LOCATION || settings.FLEETFLOW_ORACLE_TNS_ADMIN || settings.DB_WALLET_LOCATION || dir,
    walletPassword: settings.FLEETFLOW_ORACLE_WALLET_PASSWORD || settings.DB_WALLET_PASSWORD,
    connectTimeout: 10,
  };
}

async function databaseIdentity(connection) {
  const { rows: [row] } = await connection.execute(
    "SELECT SYS_CONTEXT('USERENV','DB_UNIQUE_NAME'), SYS_CONTEXT('USERENV','CON_NAME') FROM dual",
  );
  assert.ok(row?.every(Boolean), 'Oracle returned an incomplete database identity.');
  return row;
}

let schema;
let admin;
try {
  const settings = parse(readFileSync(settingsFile));
  schema = await oracledb.getConnection(connectionOptions(settings));
  admin = await oracledb.getConnection(connectionOptions(settings, true));
  schema.callTimeout = 10_000;
  admin.callTimeout = 10_000;
  assert.deepEqual(await databaseIdentity(schema), await databaseIdentity(admin), 'The app and administrator must use the same Oracle database.');

  const select = async (sql, binds = {}) => (await admin.execute(sql, binds, {
    fetchTypeHandler: ({ dbType }) => dbType === oracledb.DB_TYPE_CLOB ? { type: oracledb.STRING } : undefined,
  })).rows;
  if (selectAi || /^(?:true|1|yes)$/i.test(settings.FLEETFLOW_SELECT_AI_TEAMS_ENABLED?.trim() ?? '')) {
    const issues = await verifySelectAiPolicy(select);
    assert.ok(issues.length === 0, 'Select AI metadata check failed. ' + issues.join(' '));
    console.log('Oracle Select AI metadata check passed for both FleetFlow teams.');
  }
  if (!selectAi) {
    const objects = await select(`SELECT owner, object_name, object_type, status FROM dba_objects WHERE owner IN ('ADMIN', 'FLEETFLOWUSER')
      AND object_name IN ('FF_TRIP_APPROVAL_RECEIPT','FF_ROUTING_DDS_STATE_GUARD','PROCESS_REPORT_VECTOR',
        'ENQUEUE_REPORT_VECTOR','FLEETFLOW_AGENT_PURGE_EXPIRED_REVIEW_CONTEXT','FF_DDS_CUSTOMER_SUBSCRIPTION_BY_NAME',
        'FF_DDS_LATEST_DRIVER_STATUS','FF_DDS_FLEET_OVERVIEW')`);
    const valid = new Set(objects.filter(row => row[3] === 'VALID').map(row => row.slice(0, 3).join('.')));
    const required = ['FLEETFLOWUSER.FF_TRIP_APPROVAL_RECEIPT.TABLE', 'FLEETFLOWUSER.FF_ROUTING_DDS_STATE_GUARD.TRIGGER'];
    if (migration >= '036') required.push(...['PROCESS_REPORT_VECTOR', 'ENQUEUE_REPORT_VECTOR', 'FLEETFLOW_AGENT_PURGE_EXPIRED_REVIEW_CONTEXT']
      .map(name => 'FLEETFLOWUSER.' + name + '.PROCEDURE'));
    if (migration >= '037') required.push('ADMIN.FF_DDS_CUSTOMER_SUBSCRIPTION_BY_NAME.PROCEDURE',
      'FLEETFLOWUSER.FF_DDS_LATEST_DRIVER_STATUS.PROCEDURE', 'FLEETFLOWUSER.FF_DDS_FLEET_OVERVIEW.PROCEDURE');
    for (const object of required) assert.ok(valid.has(object), object + ' is missing or invalid.');

    const [[trigger] = []] = await select(`SELECT status FROM dba_triggers
      WHERE owner = 'FLEETFLOWUSER' AND trigger_name = 'FF_ROUTING_DDS_STATE_GUARD'`);
    assert.equal(trigger, 'ENABLED', 'The shipment state trigger must be enabled.');
    const receiptGrants = await select(`SELECT grantee, privilege FROM dba_data_grants
      WHERE object_owner = 'FLEETFLOWUSER' AND object_name = 'FF_TRIP_APPROVAL_RECEIPT'
        AND grantee = 'FLEETFLOW_DDS_EMPLOYEE_ROLE' AND grant_name = 'FF_DDS_APPROVAL_RECEIPT'`);
    assert.deepEqual(receiptGrants.map(row => row[1]).sort(), ['INSERT', 'SELECT'], 'The shipment receipt grants have drifted.');

    if (migration >= '036') {
      const [[action, interval, autoDrop] = []] = await select(`SELECT job_action, repeat_interval, auto_drop FROM dba_scheduler_jobs
        WHERE owner = 'FLEETFLOWUSER' AND job_name = 'FF_PURGE_REVIEW_CONTEXT'`);
      assert.equal(action, 'FLEETFLOW_AGENT_PURGE_EXPIRED_REVIEW_CONTEXT', 'The retention job action has drifted.');
      assert.equal(interval?.toUpperCase(), 'FREQ=HOURLY;INTERVAL=1', 'The retention job interval has drifted.');
      assert.equal(autoDrop, 'FALSE', 'The retention job must persist between runs.');
    }
    if (migration >= '037') {
      const grants = await select(`SELECT owner, table_name, grantee, grantable FROM dba_tab_privs
        WHERE privilege = 'EXECUTE'
          AND ((owner = 'ADMIN' AND table_name = 'FF_DDS_CUSTOMER_SUBSCRIPTION_BY_NAME')
            OR (owner = 'FLEETFLOWUSER' AND table_name IN ('FF_DDS_LATEST_DRIVER_STATUS', 'FF_DDS_FLEET_OVERVIEW')))`);
      const expected = [
        'ADMIN.FF_DDS_CUSTOMER_SUBSCRIPTION_BY_NAME.FF_DDS_RUNTIME_EXEC.NO',
        'FLEETFLOWUSER.FF_DDS_FLEET_OVERVIEW.FF_DDS_RUNTIME_EXEC.NO',
        'FLEETFLOWUSER.FF_DDS_LATEST_DRIVER_STATUS.FF_DDS_DRIVER_EXEC.NO',
        'FLEETFLOWUSER.FF_DDS_LATEST_DRIVER_STATUS.FF_DDS_RUNTIME_EXEC.NO',
      ];
      assert.deepEqual(grants.map(row => row.join('.')).sort(), expected, 'Required linked projection grants have drifted.');
    }
    console.log('Oracle release verification passed through migration ' + migration + '.');
  }
} catch (error) {
  const detail = error?.name === 'AssertionError' ? error.message : /^(ORA|NJS|DPI)-\d+$/.test(error?.code ?? '') ? error.code : 'settings or connection unavailable';
  console.error('Oracle release verification failed (' + detail + ').');
  process.exitCode = 1;
} finally {
  await Promise.allSettled([schema, admin].filter(Boolean).map(connection => connection.close()));
}
