import { AsyncLocalStorage } from 'node:async_hooks';
import oracle from 'oracledb';

const identities = new AsyncLocalStorage();
let runtime;

export function configureOracle(pool, getDatabaseAccessToken, driver = oracle) {
  runtime = { pool, getDatabaseAccessToken, oracledb: driver };
}

export function configureLocalOracle(resolvePool) { runtime = { resolvePool }; }

export function oracleConfigured() { return Boolean(runtime?.pool || runtime?.resolvePool); }

export function runWithIdentity(identity, operation) {
  return identities.run(identity, operation);
}

export function withCurrentOracleConnection(operation) {
  const identity = identities.getStore();
  if (!identity || (!identity.workload && !(Number.isFinite(identity.expiresAt) && identity.expiresAt > Date.now()))) {
    throw new Error('A current authenticated Oracle identity is required.');
  }
  if (runtime?.resolvePool) return withLocalOracleConnection(identity, operation);
  const { endUserName, endUserToken, workload, expiresAt } = identity;
  return withOracleEndUserContext({ ...runtime, endUserName, endUserToken, workload, expiresAt, operation });
}

async function withLocalOracleConnection(identity, operation) {
  const pool = await runtime.resolvePool(identity);
  if (!pool) throw new Error('The local Oracle identity is unavailable.');
  const connection = await pool.getConnection();
  const initialTimeout = connection.callTimeout;
  let drop = false;
  try {
    if (identity.expiresAt !== undefined && identity.expiresAt <= Date.now()) throw new Error('The Oracle identity expired while waiting for a connection.');
    const result = await operation(connection);
    if (connection.transactionInProgress) {
      drop = true;
      await connection.commit();
      drop = false;
    }
    return result;
  } catch (error) {
    try {
      if (connection.transactionInProgress) await connection.rollback();
    } catch { drop = true; }
    throw error;
  } finally {
    connection.callTimeout = initialTimeout;
    if (drop) await connection.close({ drop: true });
    else await connection.close();
  }
}

// The callback owns one transaction. All results must be detached from Oracle
// before returning, including CLOBs. A failed reset discards the session.
export async function withOracleEndUserContext({
  pool, oracledb, endUserToken, endUserName, workload = false, expiresAt, getDatabaseAccessToken, operation,
}) {
  if (!pool) throw new Error('The Deep Data Security database pool has not been initialized.');
  const userIds = [endUserToken, endUserName].filter(value => typeof value === 'string' && value.trim());
  if (userIds.length !== (workload ? 0 : 1)) throw new Error('An authenticated end-user token or local username is required.');
  const databaseAccessToken = await getDatabaseAccessToken();
  const options = { databaseAccessToken };
  if (workload) options.endUserName = 'FF_VECTOR_INDEXER';
  if (endUserToken) options.endUserToken = endUserToken;
  if (endUserName) options.endUserName = endUserName;
  const context = new oracledb.EndUserSecurityContext(options);
  const connection = await pool.getConnection();
  const initialTimeout = connection.callTimeout;
  let drop = true;
  let failure;
  let result;
  try {
    if (expiresAt !== undefined && expiresAt <= Date.now()) throw new Error('The Oracle identity expired while waiting for a connection.');
    await connection.setEndUserSecurityContext(context);
    drop = false;
    result = await operation(connection);
    if (connection.transactionInProgress) {
      drop = true;
      await connection.commit();
      drop = false;
    }
  } catch (error) {
    failure = error;
    try {
      if (connection.transactionInProgress) await connection.rollback();
    } catch { drop = true; }
  }
  try {
    connection.callTimeout = initialTimeout;
    await connection.clearEndUserSecurityContext();
  } catch (error) {
    drop = true;
    failure ||= error;
  }
  try {
    if (drop) await connection.close({ drop: true });
    else await connection.close();
  } catch (error) { failure ||= error; }
  if (failure) throw failure;
  return result;
}

export function withOracleStatements(operation, { binds = {}, timeoutMs } = {}) {
  return withCurrentOracleConnection(connection => {
    if (timeoutMs) connection.callTimeout = timeoutMs;
    return operation(async statements => {
      let rows = [];
      for (const entry of Array.isArray(statements) ? statements : [statements]) {
        const { sql, binds: parameters } = typeof entry === 'string' ? { sql: entry, binds } : entry;
        const statement = /^\s*(?:BEGIN|DECLARE)\b/i.test(sql) ? sql : sql.trimEnd().replace(/;$/, '');
        const result = await connection.execute(statement, parameters, {
          outFormat: oracle.OUT_FORMAT_OBJECT,
          fetchTypeHandler: ({ dbType }) => {
            if (dbType === oracle.DB_TYPE_CLOB || dbType === oracle.DB_TYPE_NCLOB) return { type: oracle.STRING };
            if (dbType === oracle.DB_TYPE_BLOB) return { type: oracle.BUFFER };
          },
        });
        const records = result.rows ?? result.implicitResults?.[0];
        if (records) rows = records.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value instanceof Date ? value.toISOString() : value])));
      }
      return rows;
    });
  });
}

// Existing definer-rights catalog procedures expose cursors. Read them in
// small batches so consumers can filter or page without retaining all rows.
export function scanOracleRows({ sql, binds = {}, timeoutMs = 60_000 }, visit, signal) {
  return withCurrentOracleConnection(async connection => {
    signal?.throwIfAborted();
    connection.callTimeout = timeoutMs;
    const result = await connection.execute(sql, binds, {
      resultSet: true,
      outFormat: oracle.OUT_FORMAT_OBJECT,
      fetchArraySize: 100,
      fetchTypeHandler: ({ dbType }) => {
        if (dbType === oracle.DB_TYPE_CLOB || dbType === oracle.DB_TYPE_NCLOB) return { type: oracle.STRING };
        if (dbType === oracle.DB_TYPE_BLOB) return { type: oracle.BUFFER };
      },
    });
    const cursors = [result.resultSet, ...(result.implicitResults ?? [])].filter(Boolean);
    const normalize = row => Object.fromEntries(Object.entries(row).map(([key, value]) => [
      key.toLowerCase(), value instanceof Date ? value.toISOString() : value,
    ]));
    try {
      for (const row of result.rows ?? []) if (visit(normalize(row)) === false) return;
      for (const cursor of cursors) {
        if (Array.isArray(cursor)) {
          for (const row of cursor) if (visit(normalize(row)) === false) return;
          continue;
        }
        while (true) {
          signal?.throwIfAborted();
          const batch = await cursor.getRows(100);
          if (!batch.length) break;
          for (const row of batch) if (visit(normalize(row)) === false) return;
        }
      }
    } finally {
      await Promise.all(cursors.filter(cursor => !Array.isArray(cursor)).map(cursor => cursor.close()));
    }
  });
}

export async function executeOracleStatements(statements, options) {
  return withOracleStatements(execute => execute(statements), options);
}
