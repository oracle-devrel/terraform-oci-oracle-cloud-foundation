import oracledb from 'oracledb';
import { CrmSourceError, runOracleSql } from './crm.mjs';

export const DATABRICKS_DATABASE_LINK = 'DBX_ICEBERG_CATALOG_JC';
const COST_KPI_TABLE = `LOGI_GOLD.COST_KPI_FACT@${DATABRICKS_DATABASE_LINK}`;
const RISK_FEATURE_TABLE = `LOGI_GOLD.ETA_RISK_FEATURE@${DATABRICKS_DATABASE_LINK}`;
const LINKED_SOURCE = `Oracle Autonomous AI Database · ${DATABRICKS_DATABASE_LINK} database link`;

export const DATABRICKS_SOURCE_QUERIES = Object.freeze({
  costKpis: `SELECT * FROM ${COST_KPI_TABLE};`,
  riskFeatures: `SELECT * FROM ${RISK_FEATURE_TABLE};`,
});

const DATASETS = Object.freeze({
  'cost-kpis': { sourceQuery: DATABRICKS_SOURCE_QUERIES.costKpis },
  'risk-features': { sourceQuery: DATABRICKS_SOURCE_QUERIES.riskFeatures },
});

const RISK_LEVELS = Object.freeze(['LOW', 'MEDIUM', 'HIGH']);
const FRESHNESS_STATUSES = Object.freeze(['FRESH', 'STALE', 'UNAVAILABLE']);
const QUALITY_STATUSES = Object.freeze(['VALID', 'INVALID', 'PARTIAL']);

export class DatabricksSourceError extends Error {
  constructor(message, { code = 'DATABRICKS_SOURCE_UNAVAILABLE', statusCode = 503 } = {}) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function oracleErrorCode(error) {
  if (error?.code === 'CRM_CONFIGURATION_REQUIRED' || error?.code === 'ORACLE_CONFIGURATION_REQUIRED') return 'DATABRICKS_CONFIGURATION_REQUIRED';
  if (error?.code === 'CRM_SOURCE_TIMEOUT') return 'DATABRICKS_SOURCE_TIMEOUT';
  return 'DATABRICKS_SOURCE_QUERY_FAILED';
}

function mapOracleError(error, action) {
  if (error instanceof DatabricksSourceError) return error;
  if (error instanceof CrmSourceError) {
    const diagnostic = String(error.message || '').match(/(?:ORA-|SP2-)\d{4,6}/i)?.[0];
    const code = oracleErrorCode(error);
    const statusCode = code === 'DATABRICKS_CONFIGURATION_REQUIRED' ? 503 : error.statusCode || 502;
    return new DatabricksSourceError(
      `FleetFlow could not ${action} through the ${DATABRICKS_DATABASE_LINK} Oracle database link.${diagnostic ? ` ${diagnostic}` : ''}`,
      { code, statusCode },
    );
  }
  return new DatabricksSourceError(`FleetFlow could not ${action} through the ${DATABRICKS_DATABASE_LINK} Oracle database link.`, { code: 'DATABRICKS_SOURCE_UNAVAILABLE' });
}

async function runLinkedQuery(query, action, env, binds) {
  try {
    return await runOracleSql(query, env, { binds });
  } catch (error) {
    throw mapOracleError(error, action);
  }
}

export async function getDatabricksDataset(kind, env = process.env) {
  const dataset = DATASETS[kind];
  if (!dataset) throw new DatabricksSourceError('Unknown Databricks KPI dataset.', { code: 'DATABRICKS_DATASET_NOT_FOUND', statusCode: 404 });
  const records = await runLinkedQuery('BEGIN fleetflowuser.ff_read_linked_dataset(:kind, NULL); END;', `read the ${kind} analytics`, env, { kind });
  return {
    records,
    rowCount: records.length,
    source: LINKED_SOURCE,
    sourceQuery: dataset.sourceQuery,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getRiskFeatureRouteEvidence(rawSource, rawDestination, env = process.env) {
  const source = riskFeatureText(rawSource, 'route source', { maxLength: 200 });
  const destination = riskFeatureText(rawDestination, 'route destination', { maxLength: 200 });
  const tripOrLaneId = `${source} -> ${destination}`;
  const rows = await runLinkedQuery("BEGIN fleetflowuser.ff_read_linked_dataset('route-risk', :lane); END;",
    'read the route risk evidence', env, { lane: tripOrLaneId });
  const record = rows[0];
  return {
    tripOrLaneId,
    record: record ? {
      tripOrLaneId: String(record.trip_or_lane_id ?? tripOrLaneId),
      riskLevel: String(record.risk_level ?? 'UNKNOWN').toUpperCase(),
      confidence: Number.isFinite(Number(record.confidence)) ? Number(record.confidence) : null,
    } : undefined,
    source: LINKED_SOURCE,
    fetchedAt: new Date().toISOString(),
  };
}

function riskFeatureText(value, label, { maxLength = 500, allowEmpty = false } = {}) {
  const normalized = String(value ?? '').trim();
  if ((!allowEmpty && !normalized) || normalized.length > maxLength || /[\r\n\u0000]/.test(normalized)) {
    throw new DatabricksSourceError(`FleetFlow received an invalid Risk Feature ${label}.`, { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  }
  return normalized;
}

function riskFeatureId(value) {
  const id = riskFeatureText(value, 'identifier', { maxLength: 128 });
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) throw new DatabricksSourceError('FleetFlow received an invalid Risk Feature identifier.', { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  return id;
}

function riskFeatureDate(value, label) {
  const date = riskFeatureText(value, label, { maxLength: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new DatabricksSourceError(`FleetFlow received an invalid Risk Feature ${label}.`, { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  }
  return date;
}

function riskFeatureDecimal(value, label, { minimum, maximum, scale } = {}) {
  const text = riskFeatureText(value, label, { maxLength: 32 });
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) throw new DatabricksSourceError(`FleetFlow received an invalid Risk Feature ${label}.`, { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  const numeric = Number(text);
  if (!Number.isFinite(numeric) || numeric < minimum || numeric > maximum) throw new DatabricksSourceError(`FleetFlow received an invalid Risk Feature ${label}.`, { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  return Number(numeric.toFixed(scale));
}

function riskFeatureStatus(value, label, allowed) {
  const status = riskFeatureText(value, label, { maxLength: 32 }).toUpperCase();
  if (!allowed.includes(status)) throw new DatabricksSourceError(`FleetFlow received an invalid Risk Feature ${label}.`, { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  return status;
}

function riskFeatureLineage(value) {
  const serialized = riskFeatureText(value, 'lineage JSON', { maxLength: 10_000 });
  try { return JSON.stringify(JSON.parse(serialized)); } catch {
    throw new DatabricksSourceError('FleetFlow received invalid Risk Feature lineage JSON.', { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  }
}

function riskFeatureChanges(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DatabricksSourceError('FleetFlow received invalid Risk Feature changes.', { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  const periodStart = riskFeatureDate(value.periodStart, 'period start');
  const periodEnd = riskFeatureDate(value.periodEnd, 'period end');
  if (periodEnd < periodStart) throw new DatabricksSourceError('FleetFlow received a Risk Feature period end before its period start.', { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  return {
    tripOrLaneId: riskFeatureText(value.tripOrLaneId, 'trip or lane identifier', { maxLength: 200 }),
    periodStart,
    periodEnd,
    featureCode: riskFeatureText(value.featureCode, 'feature code', { maxLength: 200 }),
    featureDefinition: riskFeatureText(value.featureDefinition, 'feature definition', { maxLength: 2_000 }),
    value: riskFeatureDecimal(value.value, 'value', { minimum: -999_999_999_999.9999, maximum: 999_999_999_999.9999, scale: 4 }),
    unit: riskFeatureText(value.unit, 'unit', { maxLength: 100 }),
    confidence: riskFeatureDecimal(value.confidence, 'confidence', { minimum: 0, maximum: 1, scale: 4 }),
    modelVersion: riskFeatureText(value.modelVersion, 'model version', { maxLength: 200 }),
    riskLevel: riskFeatureStatus(value.riskLevel, 'risk level', RISK_LEVELS),
    freshnessStatus: riskFeatureStatus(value.freshnessStatus, 'freshness status', FRESHNESS_STATUSES),
    qualityStatus: riskFeatureStatus(value.qualityStatus, 'quality status', QUALITY_STATUSES),
    lineageJson: riskFeatureLineage(value.lineageJson),
  };
}

export async function updateRiskFeature(rawFeatureId, rawChanges, env = process.env) {
  const featureId = riskFeatureId(rawFeatureId);
  const changes = riskFeatureChanges(rawChanges);
  const rows = await runLinkedQuery('BEGIN fleetflowuser.ff_update_risk(:featureId, :changes); END;',
    'update the Risk Feature', env, { featureId, changes: { type: oracledb.CLOB, val: JSON.stringify(changes) } });
  const record = rows[0];
  if (!record) throw new DatabricksSourceError('FleetFlow could not find the updated Risk Feature through the Oracle database link.', { code: 'DATABRICKS_RISK_FEATURE_NOT_FOUND', statusCode: 404 });
  return record;
}

function riskFeatureIds(value) {
  if (!Array.isArray(value) || !value.length || value.length > 500) {
    throw new DatabricksSourceError('FleetFlow requires between 1 and 500 Risk Feature identifiers for deletion.', { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  }
  const ids = value.map(riskFeatureId);
  if (new Set(ids).size !== ids.length) {
    throw new DatabricksSourceError('FleetFlow received duplicate Risk Feature identifiers for deletion.', { code: 'DATABRICKS_INVALID_INPUT', statusCode: 400 });
  }
  return ids;
}

export async function deleteRiskFeatures(rawFeatureIds, env = process.env) {
  const featureIds = riskFeatureIds(rawFeatureIds);
  const rows = await runLinkedQuery('BEGIN fleetflowuser.ff_delete_risks(:ids); END;',
    'delete the selected Risk Features', env, { ids: { type: oracledb.CLOB, val: JSON.stringify(featureIds) } });
  const existingIds = rows.map(row => row.feature_id);
  if (!existingIds.length) throw new DatabricksSourceError('The selected Risk Feature records no longer exist.', { code: 'DATABRICKS_RISK_FEATURE_NOT_FOUND', statusCode: 404 });
  return { featureIds: existingIds, deletedCount: existingIds.length };
}
