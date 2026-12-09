import { CrmSourceError, runOracleSql } from './crm.mjs';

const MAX_REGION_LENGTH = 200;

export class OperatingLocationError extends Error {
  constructor(message, { code = 'OPERATING_LOCATIONS_UNAVAILABLE', statusCode = 503 } = {}) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function region(value, label) {
  const normalized = String(value ?? '').replace(/\r\n?/g, ' ').trim().replace(/\s{2,}/g, ' ');
  if (!normalized || normalized.length > MAX_REGION_LENGTH || /\u0000/.test(normalized)) {
    throw new OperatingLocationError(`Provide a valid ${label} region.`, { code: 'OPERATING_LOCATIONS_INVALID_INPUT', statusCode: 400 });
  }
  return normalized;
}

function routeId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new OperatingLocationError('FleetFlow received an invalid route identifier.', { code: 'OPERATING_LOCATIONS_INVALID_INPUT', statusCode: 400 });
  return id;
}

const LOCATION_COLUMNS = `route_id, origin_region, destination_region,
TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
TO_CHAR(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at`;

function locationRecord(rows, statusCode = 404) {
  const record = rows[0];
  if (!record) throw new OperatingLocationError('Operating location was not found.', { code: 'OPERATING_LOCATIONS_NOT_FOUND', statusCode });
  return {
    routeId: Number(record.route_id),
    originRegion: String(record.origin_region),
    destinationRegion: String(record.destination_region),
    createdAt: String(record.created_at),
    updatedAt: String(record.updated_at),
  };
}

function locationInput(body) {
  const originRegion = region(body?.originRegion, 'origin');
  const destinationRegion = region(body?.destinationRegion, 'destination');
  if (originRegion.toLocaleLowerCase() === destinationRegion.toLocaleLowerCase()) {
    throw new OperatingLocationError('Origin and destination regions must be different.', { code: 'OPERATING_LOCATIONS_INVALID_INPUT', statusCode: 400 });
  }
  return { originRegion, destinationRegion };
}

function mapOracleError(error, action) {
  if (error instanceof OperatingLocationError) throw error;
  if (error instanceof CrmSourceError) {
    if (/\bORA-00001\b/.test(error.message)) {
      throw new OperatingLocationError('This origin and destination operating location already exists.', { code: 'OPERATING_LOCATIONS_CONFLICT', statusCode: 409 });
    }
    throw new OperatingLocationError(`FleetFlow could not ${action} in the Oracle Shipping Locations table.`, {
      code: error.code.replace(/^(?:CRM_|ORACLE_)/, 'OPERATING_LOCATIONS_'),
      statusCode: error.statusCode,
    });
  }
  throw new OperatingLocationError(`FleetFlow could not ${action} in the Oracle Shipping Locations table.`);
}

function selectLocationById(id) {
  return { sql: `SELECT ${LOCATION_COLUMNS}
    FROM FLEETFLOWUSER.ff_shipping_locations WHERE route_id = :id`, binds: { id } };
}

function selectLocationByLane(input, exceptRouteId) {
  return {
    sql: `SELECT ${LOCATION_COLUMNS} FROM FLEETFLOWUSER.ff_shipping_locations
      WHERE origin_region = :originRegion AND destination_region = :destinationRegion
        AND (:exceptRouteId IS NULL OR route_id <> :exceptRouteId)`,
    binds: { ...input, exceptRouteId: exceptRouteId ?? null },
  };
}

export async function getOperatingLocations(env = process.env) {
  try {
    const rows = await runOracleSql(`SELECT ${LOCATION_COLUMNS}
FROM FLEETFLOWUSER.ff_shipping_locations
ORDER BY route_id DESC
FETCH FIRST 100 ROWS ONLY`, env);
    const records = rows.map((row) => locationRecord([row]));
    return {
      records,
      rowCount: records.length,
      source: 'Oracle Autonomous AI Database · FLEETFLOWUSER.FF_SHIPPING_LOCATIONS',
      fetchedAt: new Date().toISOString(),
    };
  } catch (error) { mapOracleError(error, 'load operating locations'); }
}

export async function createOperatingLocation(body, env = process.env) {
  const input = locationInput(body);
  try {
    if ((await runOracleSql(selectLocationByLane(input), env)).length) throw new OperatingLocationError('This origin and destination operating location already exists.', { code: 'OPERATING_LOCATIONS_CONFLICT', statusCode: 409 });
    const rows = await runOracleSql([
      { sql: `INSERT INTO FLEETFLOWUSER.ff_shipping_locations (origin_region, destination_region, updated_at)
        VALUES (:originRegion, :destinationRegion, systimestamp)`, binds: input },
      selectLocationByLane(input),
    ], env);
    return locationRecord(rows, 502);
  } catch (error) { mapOracleError(error, 'create the operating location'); }
}

export async function updateOperatingLocation(routeIdValue, body, env = process.env) {
  const id = routeId(routeIdValue);
  const input = locationInput(body);
  try {
    locationRecord(await runOracleSql(selectLocationById(id), env));
    if ((await runOracleSql(selectLocationByLane(input, id), env)).length) throw new OperatingLocationError('This origin and destination operating location already exists.', { code: 'OPERATING_LOCATIONS_CONFLICT', statusCode: 409 });
    const rows = await runOracleSql([
      { sql: `UPDATE FLEETFLOWUSER.ff_shipping_locations
        SET origin_region = :originRegion, destination_region = :destinationRegion, updated_at = systimestamp
        WHERE route_id = :id`, binds: { ...input, id } },
      selectLocationById(id),
    ], env);
    return locationRecord(rows);
  } catch (error) { mapOracleError(error, 'update the operating location'); }
}

export async function deleteOperatingLocation(routeIdValue, env = process.env) {
  const id = routeId(routeIdValue);
  try {
    locationRecord(await runOracleSql(selectLocationById(id), env));
    await runOracleSql({ sql: 'DELETE FROM FLEETFLOWUSER.ff_shipping_locations WHERE route_id = :id', binds: { id } }, env);
    return { routeId: id };
  } catch (error) { mapOracleError(error, 'delete the operating location'); }
}
