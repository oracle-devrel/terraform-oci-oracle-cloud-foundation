import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CrmSourceError, runOracleSql } from './crm.mjs';
import { scanOracleRows } from './end-user-oracle.mjs';
import { publicFailure } from './http-response.mjs';

export const MONGODB_DATABASE_LINK = 'MONGODB_ATLAS_LINK_CO2';
const MONGODB_LINK_SOURCE = `Oracle Autonomous AI Database · ${MONGODB_DATABASE_LINK} → MongoDB Atlas · fleetflow_execution`;

export const MONGO_SOURCE_QUERIES = Object.freeze({
  vehiclePositions: `SELECT * FROM vehicle_positions@${MONGODB_DATABASE_LINK};`,
  tripEvents: `SELECT * FROM trip_events@${MONGODB_DATABASE_LINK};`,
  driverStatuses: `SELECT * FROM driver_statuses@${MONGODB_DATABASE_LINK};`,
  iotTelemetry: `SELECT * FROM iot_telemetry_events@${MONGODB_DATABASE_LINK};`,
});

const DATASETS = Object.freeze({
  'vehicle-positions': { sourceQuery: MONGO_SOURCE_QUERIES.vehiclePositions },
  'trip-events': { sourceQuery: MONGO_SOURCE_QUERIES.tripEvents },
  'driver-statuses': { sourceQuery: MONGO_SOURCE_QUERIES.driverStatuses },
  'iot-telemetry': { sourceQuery: MONGO_SOURCE_QUERIES.iotTelemetry },
});

const driverRosterPath = fileURLToPath(new URL('../database/oracle_atp/drivers.csv', import.meta.url));

export class MongoSourceError extends Error {
  constructor(message, { code = 'MONGODB_SOURCE_UNAVAILABLE', statusCode = 503 } = {}) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function driverNamesFromCsv() {
  try {
    const [, ...rows] = readFileSync(driverRosterPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    const names = rows.map((row) => row.trim()).filter(Boolean);
    if (!names.length) throw new Error('No driver names');
    return [...new Set(names)];
  } catch {
    throw new MongoSourceError('FleetFlow cannot read the driver roster from drivers.csv.', { code: 'MONGODB_DRIVER_ROSTER_UNAVAILABLE', statusCode: 500 });
  }
}

function sourceError(error, action = 'read the MongoDB fleet source') {
  if (error instanceof MongoSourceError) throw error;
  const diagnostic = String(error?.message || '').match(/ORA-\d{4,6}/i)?.[0];
  if (error instanceof CrmSourceError) {
    const code = error.code === 'ORACLE_CONFIGURATION_REQUIRED' || error.code === 'CRM_CONFIGURATION_REQUIRED'
      ? 'MONGODB_LINK_CONFIGURATION_REQUIRED'
      : error.code === 'CRM_SOURCE_TIMEOUT'
        ? 'MONGODB_LINK_TIMEOUT'
        : 'MONGODB_LINK_QUERY_FAILED';
    throw new MongoSourceError(
      `FleetFlow could not ${action} through the ${MONGODB_DATABASE_LINK} Oracle database link.${diagnostic ? ` ${diagnostic}` : ''}`,
      { code, statusCode: code === 'MONGODB_LINK_CONFIGURATION_REQUIRED' ? 503 : error.statusCode || 502 },
    );
  }
  if (publicFailure(error).status === 504) {
    throw new MongoSourceError('FleetFlow timed out reading the MongoDB database link.', { code: 'MONGODB_LINK_TIMEOUT', statusCode: 504 });
  }
  throw new MongoSourceError(`FleetFlow could not ${action} through the ${MONGODB_DATABASE_LINK} Oracle database link.`, { code: 'MONGODB_LINK_QUERY_FAILED', statusCode: 502 });
}

function eventTime(value) {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeLinkedRecord(record) {
  const payload = {};
  const normalized = {};
  for (const [key, value] of Object.entries(record ?? {})) {
    const name = String(key).toLowerCase();
    if (name === '_id') continue;
    if (name.startsWith('payload_')) payload[name.slice('payload_'.length)] = value;
    else normalized[name] = value;
  }
  return { ...normalized, payload };
}

async function getLinkedRecords(kind, env = process.env) {
  const dataset = DATASETS[kind];
  if (!dataset) throw new MongoSourceError('Unknown MongoDB fleet dataset.', { code: 'MONGODB_DATASET_NOT_FOUND', statusCode: 404 });
  try {
    const rows = kind === 'driver-statuses'
      ? await runOracleSql('BEGIN fleetflowuser.ff_read_driver_statuses; END;', env)
      : await runOracleSql('BEGIN fleetflowuser.ff_read_linked_dataset(:kind, NULL); END;', env, { binds: { kind } });
    const records = rows
      .map(normalizeLinkedRecord)
      .sort((left, right) => eventTime(right.event_at) - eventTime(left.event_at));
    return { records, sourceQuery: dataset.sourceQuery };
  } catch (error) {
    return sourceError(error, `read the ${kind} fleet dataset`);
  }
}

function linkedProjectionsEnabled(env) {
  return /^(?:true|1|yes)$/i.test(env.FLEETFLOW_LINKED_LOOKUP_PROJECTIONS ?? '');
}

export async function getMongoDataset(kind, env = process.env) {
  const { records, sourceQuery } = await getLinkedRecords(kind, env);
  return { records, rowCount: records.length, source: MONGODB_LINK_SOURCE, sourceQuery, fetchedAt: new Date().toISOString() };
}

function driverName(value) {
  const name = String(value ?? '').trim();
  if (!name || !driverNamesFromCsv().includes(name)) {
    throw new MongoSourceError('Driver is not present in the configured drivers.csv roster.', { code: 'MONGODB_DRIVER_STATUS_NOT_FOUND', statusCode: 404 });
  }
  return name;
}

export function assessDriverDispatchStatus({ driverName: name, dutyStatus: rawDutyStatus, complianceStatus: rawComplianceStatus, hoursRemaining, eventAt } = {}) {
  const dutyStatus = String(rawDutyStatus ?? 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';
  const complianceStatus = String(rawComplianceStatus ?? 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';
  const availability = dutyStatus === 'AVAILABLE' ? 'AVAILABLE' : 'UNAVAILABLE';
  const reasons = [];
  if (dutyStatus === 'SICK') reasons.push('marked SICK');
  else if (dutyStatus === 'BREAK') reasons.push('on BREAK');
  else if (dutyStatus !== 'AVAILABLE') reasons.push(`not marked AVAILABLE (${dutyStatus})`);
  if (complianceStatus === 'WARNING') reasons.push('has a compliance WARNING');
  const requiresAlternateDriver = availability === 'UNAVAILABLE' || complianceStatus === 'WARNING';
  const driverDisplayName = String(name ?? 'Selected driver');
  return {
    driverName: driverDisplayName,
    dutyStatus,
    complianceStatus,
    hoursRemaining: Number(hoursRemaining ?? 0),
    eventAt: eventAt ? String(eventAt) : undefined,
    availability,
    requiresAlternateDriver,
    advisory: requiresAlternateDriver
      ? `${driverDisplayName} ${reasons.join(' and ')}. Ask for a different driver in the approver comments before approval.`
      : `${driverDisplayName} is AVAILABLE with no compliance warning.`,
    approverCommentSuggestion: requiresAlternateDriver
      ? `Please assign a different driver. ${driverDisplayName} ${reasons.join(' and ')}.`
      : '',
  };
}

export async function getDriverDispatchStatus(driverNameValue, _env = process.env, { linkedId, requireStableId } = {}) {
  const selectedDriverName = linkedId || requireStableId ? String(driverNameValue ?? '').trim() : driverName(driverNameValue);
  if (requireStableId && !linkedId) return {
    ...assessDriverDispatchStatus({ driverName: selectedDriverName }), resolution: 'UNAVAILABLE',
    advisory: 'A linked driver ID is required to verify the assigned driver’s duty and compliance status.',
  };
  const name = selectedDriverName.toLowerCase();
  let latest;
  let identity;
  let ambiguous = false;
  try {
    await scanOracleRows({ sql: 'BEGIN fleetflowuser.ff_read_driver_statuses; END;' }, row => {
      const id = String(row.payload_driver_id ?? row.driver_id ?? '').trim();
      if (linkedId ? id !== linkedId : String(row.payload_driver_name ?? '').trim().toLowerCase() !== name) return;
      if (!linkedId && latest && (!id || !identity || id !== identity)) {
        ambiguous = true;
        return false;
      }
      identity = id;
      if (!latest || eventTime(row.event_at) > eventTime(latest.event_at)) latest = row;
    });
  } catch (error) { return sourceError(error, 'read the assigned driver status'); }
  if (!latest || ambiguous) return {
    ...assessDriverDispatchStatus({ driverName: selectedDriverName }),
    resolution: ambiguous ? 'AMBIGUOUS' : 'UNAVAILABLE',
    advisory: ambiguous ? 'Multiple MongoDB identities match this name. Verify the assigned driver before approval.'
      : 'No MongoDB status matched the assigned driver. Verify the driver’s duty and compliance status before approval.',
  };
  return { ...assessDriverDispatchStatus({
    driverName: selectedDriverName,
    dutyStatus: latest.payload_duty_status,
    complianceStatus: latest.payload_compliance_status,
    hoursRemaining: latest.payload_hours_remaining,
    eventAt: latest.event_at,
  }), resolution: 'MATCHED' };
}

export async function getDriverAdapterStatus(rawName, env = process.env) {
  if (!linkedProjectionsEnabled(env)) return getDriverDispatchStatus(rawName, env);
  const name = driverName(rawName);
  try {
    const [record] = await runOracleSql({
      sql: 'BEGIN fleetflowuser.ff_dds_latest_driver_status(:driverName); END;', binds: { driverName: name },
    }, env);
    return { ...assessDriverDispatchStatus({
      driverName: name, dutyStatus: record?.payload_duty_status ?? record?.duty_status,
      complianceStatus: record?.payload_compliance_status ?? record?.compliance_status,
      hoursRemaining: record?.payload_hours_remaining ?? record?.hours_remaining, eventAt: record?.event_at,
    }), resolution: record ? 'MATCHED' : 'UNAVAILABLE' };
  } catch (error) { return sourceError(error, 'read the driver status for the Oracle agent'); }
}

function countBy(records, field) {
  const counts = new Map();
  for (const record of records) {
    const label = String(record.payload?.[field] ?? 'Unspecified');
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
}

export async function getFleetOverview(env = process.env) {
  if (linkedProjectionsEnabled(env)) {
    try {
      const rows = await runOracleSql('BEGIN fleetflowuser.ff_dds_fleet_overview; END;', env);
      const distribution = category => rows.filter(row => row.category === category)
        .map(row => ({ label: String(row.label), count: Number(row.row_count) }))
        .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
      const counts = Object.fromEntries(rows.filter(row => row.category === 'count').map(row => [row.label, Number(row.row_count)]));
      const eventTypes = distribution('event');
      const driverDuties = distribution('duty');
      return {
        source: MONGODB_LINK_SOURCE,
        fetchedAt: new Date().toISOString(),
        collectionCounts: {
          vehiclePositions: counts.vehiclePositions ?? 0,
          tripEvents: eventTypes.reduce((total, group) => total + group.count, 0),
          driverStatuses: driverDuties.reduce((total, group) => total + group.count, 0),
          iotTelemetry: counts.iotTelemetry ?? 0,
        },
        eventTypes,
        driverDuties,
      };
    } catch (error) { return sourceError(error, 'aggregate the MongoDB Fleet Overview'); }
  }
  const [vehiclePositions, tripEvents, driverStatuses, iotTelemetry] = await Promise.all([
    getLinkedRecords('vehicle-positions', env),
    getLinkedRecords('trip-events', env),
    getLinkedRecords('driver-statuses', env),
    getLinkedRecords('iot-telemetry', env),
  ]);
  return {
    source: MONGODB_LINK_SOURCE,
    fetchedAt: new Date().toISOString(),
    collectionCounts: {
      vehiclePositions: vehiclePositions.records.length,
      tripEvents: tripEvents.records.length,
      driverStatuses: driverStatuses.records.length,
      iotTelemetry: iotTelemetry.records.length,
    },
    eventTypes: countBy(tripEvents.records, 'event_type'),
    driverDuties: countBy(driverStatuses.records, 'duty_status'),
  };
}
