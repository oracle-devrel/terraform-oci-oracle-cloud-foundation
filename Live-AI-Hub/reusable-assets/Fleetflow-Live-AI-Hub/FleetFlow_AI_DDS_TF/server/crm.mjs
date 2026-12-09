import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import oracledb from 'oracledb';
import { withOracleStatements, oracleConfigured, scanOracleRows } from './end-user-oracle.mjs';

export const CRM_PAGE_LOAD_LIMIT = 20;
export const CUSTOMER_ACCOUNT_MUTATION_LIMIT = 100;

const CUSTOMER_NAMES_CSV = resolve(dirname(fileURLToPath(import.meta.url)), '../database/oracle_atp/customers.csv');

export const CRM_SOURCE_QUERIES = Object.freeze({
  accounts: 'SELECT * FROM customer_account@AZURE_SQL_LINK;',
  accountSubscriptionByName: 'SELECT customer_id, name, region_code, status FROM customer_account@AZURE_SQL_LINK;',
  contacts: 'SELECT * FROM customer_contact@AZURE_SQL_LINK;',
  salesOrders: 'SELECT * FROM sales_order@AZURE_SQL_LINK;',
});

const DATASETS = Object.freeze({
  accounts: {
    viewName: 'FLEETFLOW_CUSTOMER_ACCOUNT_V',
    sourceQuery: CRM_SOURCE_QUERIES.accounts,
  },
  contacts: {
    functionName: 'FLEETFLOW_CUSTOMER_CONTACTS_JSON',
    sourceQuery: CRM_SOURCE_QUERIES.contacts,
  },
  'sales-orders': {
    viewName: 'FLEETFLOW_SALES_ORDER_V',
    sourceQuery: CRM_SOURCE_QUERIES.salesOrders,
  },
});

export class CrmSourceError extends Error {
  constructor(message, { code = 'CRM_SOURCE_UNAVAILABLE', statusCode = 503 } = {}) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function customerAccountError(error, action) {
  if (error instanceof CrmSourceError && error.code === 'CRM_SOURCE_QUERY_FAILED') {
    return new CrmSourceError(`FleetFlow could not ${action} in Azure SQL. Deploy database/oracle_atp/012_customer_account_api.sql as ADMIN, then retry.`, { code: 'CRM_CUSTOMER_ACCOUNT_WRITE_UNAVAILABLE', statusCode: error.statusCode });
  }
  if (error instanceof CrmSourceError) return error;
  return new CrmSourceError(`FleetFlow could not ${action} in Azure SQL.`, { code: 'CRM_CUSTOMER_ACCOUNT_WRITE_UNAVAILABLE', statusCode: 503 });
}

function configured(value) {
  const text = String(value ?? '').trim();
  return text && !/^<?(?:your_|replace_|<)/i.test(text) ? text : '';
}

function assertSafeValue(value, label, pattern) {
  if (!value || /[\r\n]/.test(value) || pattern && !pattern.test(value)) {
    throw new CrmSourceError(`FleetFlow CRM is not configured with a valid ${label}.`, { code: 'CRM_CONFIGURATION_REQUIRED' });
  }
  return value;
}

function configuration(env = process.env) {
  if (!oracleConfigured()) throw new CrmSourceError('The FleetFlow Oracle pool is unavailable.', { code: 'CRM_CONFIGURATION_REQUIRED' });
  return { owner: assertSafeValue(configured(env.FLEETFLOW_CRM_DB_LINK_OWNER) || 'ADMIN', 'database-link owner', /^[A-Za-z][A-Za-z0-9_$#]*$/) };
}

export function contactsFromRows(rows) {
  try {
    const records = JSON.parse(rows[0].contacts_json);
    if (!Array.isArray(records)) throw new Error();
    return records;
  } catch {
    throw new CrmSourceError('FleetFlow CRM returned unreadable contacts.', { code: 'CRM_SOURCE_RESPONSE_INVALID', statusCode: 502 });
  }
}

function customerAccountText(value, label, maxLength) {
  const normalized = String(value ?? '').trim();
  if (!normalized || normalized.length > maxLength || /[\r\n\u0000]/.test(normalized)) {
    throw new CrmSourceError(`FleetFlow received an invalid customer ${label}.`, { code: 'CRM_INVALID_INPUT', statusCode: 400 });
  }
  return normalized;
}

function customerAccountId(value) {
  const id = customerAccountText(value, 'identifier', 64);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) throw new CrmSourceError('FleetFlow received an invalid customer identifier.', { code: 'CRM_INVALID_INPUT', statusCode: 400 });
  return id;
}

function customerAccountIds(values) {
  if (!Array.isArray(values)) throw new CrmSourceError('FleetFlow received invalid customer identifiers.', { code: 'CRM_INVALID_INPUT', statusCode: 400 });
  const ids = [...new Set(values.map(customerAccountId))];
  if (!ids.length || ids.length > CUSTOMER_ACCOUNT_MUTATION_LIMIT) throw new CrmSourceError(`Select from 1 to ${CUSTOMER_ACCOUNT_MUTATION_LIMIT} customer accounts.`, { code: 'CRM_INVALID_INPUT', statusCode: 400 });
  return ids;
}

function customerAccountChanges(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CrmSourceError('FleetFlow received invalid customer account changes.', { code: 'CRM_INVALID_INPUT', statusCode: 400 });
  const name = customerAccountText(value.name, 'name', 240);
  const regionCode = customerAccountText(value.regionCode, 'region code', 32).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(regionCode)) throw new CrmSourceError('FleetFlow received an invalid customer region code.', { code: 'CRM_INVALID_INPUT', statusCode: 400 });
  const status = customerAccountText(value.status, 'status', 32).toUpperCase();
  if (!['ACTIVE', 'SUSPENDED', 'EXPIRED'].includes(status)) throw new CrmSourceError('FleetFlow received an invalid customer status.', { code: 'CRM_INVALID_INPUT', statusCode: 400 });
  return { name, regionCode, status };
}

function customerNamesFromCsv() {
  try {
    const [header, ...rows] = readFileSync(CUSTOMER_NAMES_CSV, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    const names = rows.map((row) => row.trim()).filter(Boolean);
    if (header?.trim() !== 'Customer Name' || !names.length || names.some((name) => name.length > 240 || /[\r\n\u0000]/.test(name))) throw new Error('Invalid customer name source');
    return names;
  } catch {
    throw new CrmSourceError('FleetFlow could not load database/oracle_atp/customers.csv.', { code: 'CRM_CUSTOMER_NAME_SOURCE_UNAVAILABLE', statusCode: 503 });
  }
}

export function runOracleSql(statements, env = process.env, options = {}) {
  return runOracleTransaction(execute => execute(statements), env, options);
}

export async function runOracleTransaction(operation, env = process.env, options = {}) {
  configuration(env);
  try {
    const configuredTimeout = Number(env.FLEETFLOW_ORACLE_SQL_TIMEOUT_MS || env.FLEETFLOW_CRM_SQL_TIMEOUT_MS) || 60_000;
    const timeoutMs = Math.min(300_000, Math.max(5_000, Number(options.timeoutMs) || configuredTimeout));
    return await withOracleStatements(operation, { ...options, timeoutMs });
  } catch (error) {
    if (['NJS-040', 'DPI-1067', 'DPI-1080', 'ORA-01013', 'NJS-123'].includes(error.code)) {
      throw new CrmSourceError('The FleetFlow Oracle operation timed out.', { code: 'CRM_SOURCE_TIMEOUT', statusCode: 504 });
    }
    const code = /^ORA-\d+$/.test(error.code) ? error.code : '';
    throw new CrmSourceError(`FleetFlow could not complete the Oracle operation. ${code}`.trim(), { code: 'CRM_SOURCE_QUERY_FAILED', statusCode: 502 });
  }
}

function linkedViewQuery(owner, viewName, customerId = null) {
  return {
    sql: `BEGIN ${owner}.ff_dds_read_azure_view(:dataset, :customerId); END;`,
    binds: { dataset: viewName, customerId },
  };
}

export async function getLinkedViewDataset({ viewName, sourceQuery, source = 'Azure SQL via AZURE_SQL_LINK' }, env = process.env) {
  const config = configuration(env);
  const records = await runOracleSql(linkedViewQuery(config.owner, viewName), env);
  return { records, rowCount: records.length, source, sourceQuery, fetchedAt: new Date().toISOString() };
}

export async function getOracleTableDataset({ tableName, sourceQuery, source = 'Oracle Autonomous AI Database · FLEETFLOWUSER', limit = CRM_PAGE_LOAD_LIMIT }, env = process.env) {
  configuration(env);
  const safeTableName = assertSafeValue(tableName, 'Oracle table name', /^FF_[A-Z_]+$/);
  const requestedLimit = Math.min(CRM_PAGE_LOAD_LIMIT, Math.max(1, Number(limit) || CRM_PAGE_LOAD_LIMIT));
  try {
    const records = await runOracleSql(`SELECT * FROM FLEETFLOWUSER.${safeTableName} FETCH FIRST :rowLimit ROWS ONLY;`, env, { binds: { rowLimit: Math.trunc(requestedLimit) } });
    return { records, rowCount: records.length, source, sourceQuery, fetchedAt: new Date().toISOString() };
  } catch (error) {
    if (error instanceof CrmSourceError) throw new CrmSourceError('FleetFlow Shipping could not read the Oracle Autonomous AI Database source.', { code: error.code.replace(/^CRM_/, 'ORACLE_'), statusCode: error.statusCode });
    throw error;
  }
}

export async function getCrmDataset(kind, env = process.env) {
  const dataset = DATASETS[kind];
  if (!dataset) throw new CrmSourceError('Unknown CRM dataset.', { code: 'CRM_DATASET_NOT_FOUND', statusCode: 404 });
  const config = configuration(env);
  const isAccountDataset = Boolean(dataset.viewName);
  const command = isAccountDataset
    ? linkedViewQuery(config.owner, dataset.viewName)
    : `SELECT ${config.owner}.${dataset.functionName}(NULL) AS contacts_json FROM dual;`;
  const rows = await runOracleSql(command, env);
  const records = isAccountDataset ? rows : contactsFromRows(rows);
  return {
    records,
    rowCount: records.length,
    source: 'Azure SQL via AZURE_SQL_LINK',
    sourceQuery: dataset.sourceQuery,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getCustomerAccountSubscription(rawCustomerName, env = process.env, { linkedId, requireStableId } = {}) {
  const customerName = customerAccountText(rawCustomerName, 'name', 240);
  if (requireStableId && !linkedId) return {
    lookupName: customerName, resolution: 'UNAVAILABLE', accounts: [],
    detail: 'A linked account ID is required to verify this customer.',
    source: 'Azure SQL via AZURE_SQL_LINK', sourceQuery: CRM_SOURCE_QUERIES.accountSubscriptionByName, fetchedAt: new Date().toISOString(),
  };
  const config = configuration(env);
  const useProjection = /^(?:true|1|yes)$/i.test(env.FLEETFLOW_LINKED_LOOKUP_PROJECTIONS ?? '');
  const byName = useProjection ? {
    sql: `BEGIN ${config.owner}.ff_dds_customer_subscription_by_name(:customerName); END;`,
    binds: { customerName },
  } : linkedViewQuery(config.owner, DATASETS.accounts.viewName);
  const statement = linkedId ? linkedViewQuery(config.owner, DATASETS.accounts.viewName, customerAccountId(linkedId)) : byName;
  const normalizedCustomerName = customerName.toLocaleLowerCase();
  const matches = [];
  await scanOracleRows(statement, record => {
    if (linkedId ? String(record.customer_id) === linkedId
      : String(record.name ?? '').trim().toLocaleLowerCase() === normalizedCustomerName) matches.push(record);
    return matches.length < 2;
  });
  const accounts = (matches.length === 1 ? matches : []).map((record) => ({
    customerId: String(record.customer_id),
    customerName: String(record.name),
    regionCode: String(record.region_code),
    status: String(record.status).toUpperCase(),
  }));
  return {
    lookupName: customerName,
    resolution: matches.length === 1 ? 'MATCHED' : matches.length > 1 ? 'AMBIGUOUS' : 'UNAVAILABLE',
    accounts,
    source: 'Azure SQL via AZURE_SQL_LINK',
    sourceQuery: CRM_SOURCE_QUERIES.accountSubscriptionByName,
    fetchedAt: new Date().toISOString(),
  };
}

export async function updateCustomerAccount(rawCustomerId, rawChanges, env = process.env) {
  const customerId = customerAccountId(rawCustomerId), changes = customerAccountChanges(rawChanges), config = configuration(env);
  const query = [
    { sql: `BEGIN
  ${config.owner}.FLEETFLOW_CUSTOMER_ACCOUNT_API.UPDATE_ACCOUNT(:customerId, :name, :regionCode, :status);
END;`, binds: { customerId, ...changes } },
    linkedViewQuery(config.owner, DATASETS.accounts.viewName, customerId)
  ];
  try {
    const record = (await runOracleSql(query, env))[0];
    if (!record) throw new CrmSourceError('FleetFlow could not verify the customer account after saving it.', { code: 'CRM_SOURCE_RESPONSE_INVALID', statusCode: 502 });
    return record;
  } catch (error) { throw customerAccountError(error, 'update the customer account'); }
}

export async function deleteCustomerAccounts(rawCustomerIds, env = process.env) {
  const customerIds = customerAccountIds(rawCustomerIds), config = configuration(env);
  const query = `DECLARE
  requested JSON_ARRAY_T := JSON_ARRAY_T.parse(:ids);
  customer_ids SYS.ODCIVARCHAR2LIST := SYS.ODCIVARCHAR2LIST();
BEGIN
  FOR i IN 0 .. requested.get_size - 1 LOOP
    customer_ids.EXTEND;
    customer_ids(customer_ids.COUNT) := requested.get_string(i);
  END LOOP;
  ${config.owner}.FLEETFLOW_CUSTOMER_ACCOUNT_API.DELETE_ACCOUNTS(customer_ids);
END;`;
  try {
    await runOracleSql(query, env, { binds: { ids: { type: oracledb.CLOB, val: JSON.stringify(customerIds) } } });
    return { customerIds, deletedCount: customerIds.length };
  } catch (error) { throw customerAccountError(error, 'delete the selected customer accounts'); }
}

export async function randomizeCustomerAccountNames(env = process.env) {
  const config = configuration(env), customerNames = customerNamesFromCsv();
  try {
    const rows = await runOracleSql(linkedViewQuery(config.owner, 'CUSTOMER_IDS'), env);
    const customerIds = customerAccountIds(rows.map((row) => row.customer_id));
    const updates = customerIds.map(id => ({ id, name: customerNames[randomInt(customerNames.length)] }));
    await runOracleSql(`DECLARE
  requested JSON_ARRAY_T := JSON_ARRAY_T.parse(:updates);
  account_update JSON_OBJECT_T;
BEGIN
  FOR i IN 0 .. requested.get_size - 1 LOOP
    account_update := TREAT(requested.get(i) AS JSON_OBJECT_T);
    ${config.owner}.FLEETFLOW_CUSTOMER_ACCOUNT_API.UPDATE_ACCOUNT(
      account_update.get_string('id'), account_update.get_string('name'), NULL, NULL);
  END LOOP;
END;`, env, { binds: { updates: { type: oracledb.CLOB, val: JSON.stringify(updates) } } });
    return { customerIds, updatedCount: customerIds.length };
  } catch (error) { throw customerAccountError(error, 'randomize customer names'); }
}
