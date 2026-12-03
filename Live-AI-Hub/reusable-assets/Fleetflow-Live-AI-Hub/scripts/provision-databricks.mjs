import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const source = new URL('../schemas/databricks/', import.meta.url);
const schema = 'logi_gold';
const statementsPath = '/api/2.0/sql/statements';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} before provisioning Databricks.`);
  return value;
}

function readSql(file, catalog) {
  const sql = readFileSync(new URL(file, source), 'utf8').replaceAll('jc_databricks_eastus', `\`${catalog}\``);
  const statements = [];
  let start = 0;
  let statement = '';
  // Skip comments and only split on semicolons outside SQL string literals.
  for (const token of sql.matchAll(/'(?:''|[^'])*'|--[^\r\n]*|\/\*[\s\S]*?\*\/|;/g)) {
    statement += sql.slice(start, token.index);
    start = token.index + token[0].length;
    if (token[0] === ';') {
      if (statement.trim()) statements.push(statement.trim());
      statement = '';
    } else {
      statement += token[0].startsWith("'") ? token[0] : ' ';
    }
  }
  statement += sql.slice(start);
  if (statement.trim()) statements.push(statement.trim());
  // The Statement Execution API sets catalog/schema on each independent request.
  return statements.filter(value => !/^USE\s+(?:CATALOG|SCHEMA)\s/i.test(value));
}

async function main() {
  const host = new URL(required('DATABRICKS_HOST'));
  if (host.protocol !== 'https:' || host.username || host.password || host.pathname !== '/' || host.search || host.hash) {
    throw new Error('DATABRICKS_HOST must be the HTTPS workspace origin.');
  }
  const token = required('DATABRICKS_TOKEN');
  const warehouse = required('DATABRICKS_WAREHOUSE_ID');
  const catalog = required('DATABRICKS_CATALOG');
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(catalog)) throw new Error('Supply a valid Unity Catalog name.');

  async function request(path, body) {
    const response = await fetch(new URL(path, host), {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Databricks SQL API returned HTTP ${response.status}.`);
    return response.json();
  }

  async function run(statement, schemaName = schema) {
    const label = statement.split(/\r?\n/)[0].slice(0, 110);
    let result = await request(statementsPath, {
      warehouse_id: warehouse, catalog, schema: schemaName ?? undefined, statement, wait_timeout: '10s', on_wait_timeout: 'CONTINUE',
    });
    const deadline = Date.now() + 600_000;
    while (['PENDING', 'RUNNING'].includes(result.status?.state)) {
      if (Date.now() >= deadline) throw new Error(`${label} is still running as Databricks statement ${result.statement_id}.`);
      if (!result.statement_id) throw new Error(`${label} returned no Databricks statement ID.`);
      await delay(2_000);
      result = await request(`${statementsPath}/${encodeURIComponent(result.statement_id)}`);
    }
    if (result.status?.state !== 'SUCCEEDED') {
      const detail = result.status?.error?.message?.replace(/\s+/g, ' ').slice(0, 350) || result.status?.state || 'missing status';
      throw new Error(`${label} failed. ${detail}`);
    }
    return result;
  }

  await run(`CREATE SCHEMA IF NOT EXISTS \`${catalog}\`.\`${schema}\``, null);
  for (const statement of readSql('001_logi_gold_tables.sql', catalog)) await run(statement);

  const [trip, cost, demand, risk, metadata, counts] = readSql('002_logi_gold_verify.sql', catalog);
  for (const statement of [trip, cost, demand, risk]) {
    const result = await run(statement);
    const formatIndex = result.manifest?.schema?.columns?.findIndex(column => column.name.toLowerCase() === 'format');
    if (result.result?.data_array?.[0]?.[formatIndex]?.toLowerCase() !== 'iceberg') {
      throw new Error(`${statement} did not report Iceberg format. Check the existing table before loading seed data.`);
    }
  }

  if (process.env.FLEETFLOW_SEED_SOURCE_DATA === 'true') {
    for (const statement of readSql('003_logi_gold_seed.sql', catalog)) await run(statement);
  }
  const inventory = await run(metadata);
  const rowCounts = await run(counts);
  if (inventory.result?.data_array?.length !== 4) throw new Error('Expected four FleetFlow tables in Unity Catalog.');
  console.log(`Verified four FleetFlow Iceberg tables in ${catalog}.${schema}.`);
  for (const [table, rows] of rowCounts.result?.data_array ?? []) console.log(`${table} ${rows} rows`);
}

main().catch(error => {
  console.error(`Databricks schema provisioning failed. ${error.message}`);
  process.exitCode = 1;
});
