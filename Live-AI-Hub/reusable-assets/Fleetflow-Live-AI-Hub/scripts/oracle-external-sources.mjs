import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const sqlString = value => `'${value.replaceAll("'", "''")}'`;
const fqdn = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i;
const credentialUsername = /^[^\s"\x00-\x1F\x7F]{1,128}$/u;

function setting(value, name, pattern = /^[^\x00-\x1F\x7F]{1,1000}$/u) {
  if (typeof value !== 'string' || !pattern.test(value) || /^<?(?:replace_|your_|<)/i.test(value)) {
    throw new Error(`Supply a valid ${name} for Oracle external connections.`);
  }
  return value;
}

function credentialSql(name, username, password) {
  return `
DECLARE
  credential_count PLS_INTEGER;
BEGIN
  SELECT COUNT(*) INTO credential_count FROM user_credentials WHERE credential_name = '${name}';
  IF credential_count = 0 THEN
    DBMS_CLOUD.CREATE_CREDENTIAL('${name}', ${sqlString(username)}, ${sqlString(password)});
  ELSE
    DBMS_CLOUD.UPDATE_CREDENTIAL(credential_name => '${name}', attributes => JSON_OBJECT(
      'USERNAME' VALUE ${sqlString(username)}, 'PASSWORD' VALUE ${sqlString(password)} RETURNING CLOB));
  END IF;
END;
/`;
}

function probeSql(label, tables, link) {
  const queries = tables.map(table => `  EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM (SELECT 1 FROM ${table}@${link} WHERE ROWNUM <= 1)' INTO row_count;`);
  return `prompt FLEETFLOW_STEP verify-${label}
DECLARE
  row_count PLS_INTEGER;
BEGIN
${queries.join('\n')}
END;
/`;
}

function gatewaySql({ label, name, kind, port, host, database, username, password, tables }) {
  const credential = `FF_${name}_CRED`;
  return `prompt FLEETFLOW_STEP configure-${label}
${credentialSql(credential, username, password)}
DECLARE
  existing_link user_db_links.db_link%TYPE;
BEGIN
  SELECT MAX(db_link) INTO existing_link FROM user_db_links
   WHERE db_link = '${name}' OR db_link LIKE '${name.replaceAll('_', '!_')}.%' ESCAPE '!';
  IF existing_link IS NOT NULL THEN
    DBMS_CLOUD_ADMIN.DROP_DATABASE_LINK(db_link_name => existing_link);
  END IF;
  DBMS_CLOUD_ADMIN.CREATE_DATABASE_LINK(
    db_link_name => '${name}', hostname => ${sqlString(host)}, port => ${port},
    service_name => ${sqlString(database)}, credential_name => '${credential}',
    ssl_server_cert_dn => NULL, directory_name => NULL, public_link => FALSE, private_target => FALSE,
    gateway_params => JSON_OBJECT('db_type' VALUE '${kind}'));
END;
/
${probeSql(label, tables, name)}`;
}

export function externalSourceSql(file, env = process.env) {
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Could not read the external sources JSON configuration.');
  }

  const azure = config?.azure_sql;
  const mongo = config?.mongodb;
  const databricks = config?.databricks;
  const azureSql = gatewaySql({
    label: 'azure-sql', name: 'AZURE_SQL_LINK', kind: 'azure', port: 1433,
    host: setting(azure?.hostname, 'azure_sql.hostname', fqdn),
    database: setting(azure?.database, 'azure_sql.database', /^[\w.-]{1,128}$/u),
    username: setting(azure?.username, 'azure_sql.username', credentialUsername),
    password: setting(env.FLEETFLOW_LINK_AZURE_SQL_PASSWORD, 'FLEETFLOW_LINK_AZURE_SQL_PASSWORD'),
    tables: ['customer_account', 'customer_contact', 'sales_order', 'order_line', 'delivery_commitment'],
  });
  const mongoSql = gatewaySql({
    label: 'mongodb', name: 'MONGODB_ATLAS_LINK_CO2', kind: 'mongodb', port: 27017,
    host: setting(mongo?.hostname, 'mongodb.hostname', fqdn), database: 'fleetflow_execution',
    username: setting(mongo?.username, 'mongodb.username', credentialUsername),
    password: setting(env.FLEETFLOW_LINK_MONGODB_PASSWORD, 'FLEETFLOW_LINK_MONGODB_PASSWORD'),
    tables: ['vehicle_positions', 'trip_events', 'driver_statuses', 'iot_telemetry_events'],
  });
  const workspace = new URL(setting(databricks?.workspace_url, 'databricks.workspace_url', /^https:\/\/[a-z0-9.-]+\/?$/i));
  setting(workspace.hostname, 'Databricks workspace hostname', fqdn);
  const catalog = setting(databricks?.catalog, 'databricks.catalog', /^[a-z0-9_][a-z0-9_-]{0,254}$/i);
  const clientId = setting(databricks?.client_id, 'databricks.client_id', /^[a-z0-9_-]{1,256}$/i);
  const clientSecret = setting(env.FLEETFLOW_LINK_DATABRICKS_CLIENT_SECRET, 'FLEETFLOW_LINK_DATABRICKS_CLIENT_SECRET');
  const account = setting(databricks?.azure_storage_account, 'databricks.azure_storage_account', /^[a-z0-9]{3,24}$/);
  const storageKey = setting(env.FLEETFLOW_LINK_AZURE_STORAGE_KEY, 'FLEETFLOW_LINK_AZURE_STORAGE_KEY');
  const bearer = `FF_UNITY_${createHash('sha256').update(workspace.origin).digest('hex').slice(0, 12).toUpperCase()}`;
  const mount = 'DBX_ICEBERG_CATALOG_JC';
  const storage = 'FF_UNITY_AZURE_STORAGE';
  const acls = [workspace.hostname, `${account}.blob.core.windows.net`, `${account}.dfs.core.windows.net`].map(host => `
  DBMS_NETWORK_ACL_ADMIN.APPEND_HOST_ACE(host => '${host}', lower_port => 443, upper_port => 443,
    ace => XS$ACE_TYPE(privilege_list => XS$NAME_LIST('connect', 'http'), principal_name => 'FLEETFLOWUSER',
                      principal_type => XS_ACL.PTYPE_DB));`).join('');

  const databricksSql = `prompt FLEETFLOW_STEP configure-databricks
${credentialSql(storage, account, storageKey)}
DECLARE
  credential_count PLS_INTEGER;
  mounted_count PLS_INTEGER;
BEGIN
  SELECT COUNT(*) INTO credential_count FROM user_credentials WHERE credential_name = '${bearer}';
  IF credential_count = 0 THEN
    DBMS_SHARE.CREATE_BEARER_TOKEN_CREDENTIAL(
      credential_name => '${bearer}', token_endpoint => '${workspace.origin}/oidc/v1/token',
      client_id => ${sqlString(clientId)}, client_secret => ${sqlString(clientSecret)}, token_scope => 'all-apis',
      grant_type => 'client_credentials');
  ELSE
    DBMS_SHARE.UPDATE_BEARER_TOKEN_CREDENTIAL('${bearer}', 'CLIENT_ID', ${sqlString(clientId)});
    DBMS_SHARE.UPDATE_BEARER_TOKEN_CREDENTIAL('${bearer}', 'CLIENT_SECRET', ${sqlString(clientSecret)});
    DBMS_SHARE.REFRESH_BEARER_TOKEN_CREDENTIAL('${bearer}');
  END IF;

  SELECT COUNT(*) INTO mounted_count FROM all_mounted_catalogs WHERE catalog_name = '${mount}';
  IF mounted_count > 0 THEN
    DBMS_CATALOG.UNMOUNT('${mount}');
  END IF;
  DBMS_CATALOG.MOUNT_ICEBERG(
    catalog_name => '${mount}',
    endpoint => '${workspace.origin}/api/2.1/unity-catalog/iceberg-rest/v1/catalogs/${catalog}',
    catalog_credential => '${bearer}', data_storage_credential => '${storage}',
    enabled => TRUE, catalog_type => 'ICEBERG_UNITY');
  DBMS_CATALOG.FLUSH_CATALOG_CACHE('${mount}');
END;
/
${probeSql('databricks', ['LOGI_GOLD.TRIP_FACT', 'LOGI_GOLD.COST_KPI_FACT', 'LOGI_GOLD.DEMAND_FORECAST', 'LOGI_GOLD.ETA_RISK_FEATURE'], mount)}`;

  return {
    admin: `prompt FLEETFLOW_STEP grant-external-source-access
GRANT EXECUTE ON DBMS_CLOUD_ADMIN TO FLEETFLOWUSER;
GRANT EXECUTE ON DBMS_SHARE TO FLEETFLOWUSER;
GRANT EXECUTE ON DBMS_CATALOG TO FLEETFLOWUSER;
BEGIN
  DBMS_SHARE.ENABLE_SCHEMA(schema_name => 'FLEETFLOWUSER', privileges => DBMS_SHARE.PRIV_CONSUME_ORACLE_SHARE);
${acls}
END;
/
${azureSql}`,
    owner: `${mongoSql}\n${databricksSql}`,
    verify: `prompt FLEETFLOW_STEP verify-linked-projections
DECLARE
  valid_count PLS_INTEGER;
BEGIN
  SELECT COUNT(*) INTO valid_count FROM dba_objects WHERE status = 'VALID' AND (
    (owner = 'ADMIN' AND object_name = 'FLEETFLOW_CUSTOMER_ACCOUNT_API' AND object_type = 'PACKAGE BODY') OR
    (owner = 'ADMIN' AND object_name IN ('FF_DDS_READ_AZURE_VIEW', 'FF_DDS_CUSTOMER_SUBSCRIPTION_BY_NAME') AND object_type = 'PROCEDURE') OR
    (owner = 'FLEETFLOWUSER' AND object_name IN ('FF_DDS_LATEST_DRIVER_STATUS', 'FF_DDS_FLEET_OVERVIEW') AND object_type = 'PROCEDURE')
  );
  IF valid_count <> 5 THEN
    raise_application_error(-20094, 'The FleetFlow linked projections or customer account API did not compile.');
  END IF;
END;
/`,
  };
}
