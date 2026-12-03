import { createHash } from 'node:crypto';
import { scanOracleRows } from './end-user-oracle.mjs';
import { CrmSourceError } from './crm.mjs';

const azure = 'Azure SQL via Oracle database link';
const iceberg = 'Databricks via Oracle database link';
const mongo = 'MongoDB Atlas via Oracle database link';
const account = { view: 'FLEETFLOW_CUSTOMER_ACCOUNT_V', key: 'customer_id', fields: ['customer_id', 'name', 'region_code', 'status', 'created_at'] };
const order = { view: 'FLEETFLOW_SALES_ORDER_V', key: 'order_id', fields: ['order_id', 'customer_id', 'order_status', 'created_at', 'requested_delivery_at'] };
const catalog = new Map([
  ['/crm/customer-accounts', account],
  ['/crm/sales-orders', order],
  ['/oms/sales-orders', order],
  ['/oms/order-lines', { view: 'FLEETFLOW_ORDER_LINE_V', key: 'order_line_id', fields: ['order_line_id', 'order_id', 'equipment_type', 'quantity', 'line_status'] }],
  ['/oms/delivery-commitments', { view: 'FLEETFLOW_DELIVERY_COMMITMENT_V', key: 'commitment_id', fields: ['commitment_id', 'order_id', 'window_start', 'window_end', 'penalty_ref', 'source_version'] }],
  ['/kpis/cost-kpi', { kind: 'cost-kpis', key: 'fact_id', fields: ['fact_id', 'trip_or_lane_id', 'metric_code', 'cost_component', 'value', 'currency_code', 'unit', 'confidence', 'period_end', 'quality_status'], analytics: ['cost_component', 'metric_code', 'value'] }],
  ['/kpis/risk-features', { kind: 'risk-features', key: 'feature_id', fields: ['feature_id', 'trip_or_lane_id', 'feature_code', 'risk_level', 'value', 'unit', 'confidence', 'model_version', 'period_end', 'quality_status'], analytics: ['risk_level', 'feature_code', 'value'] }],
  ['/fleet/vehicle-positions', { kind: 'vehicle-positions', key: 'event_id', fleet: true, fields: ['event_id', 'trip_id', 'payload_vehicle_id', 'payload_speed_kph', 'payload_gps_quality', 'event_at'], analytics: ['payload_gps_quality', '', 'payload_speed_kph'] }],
  ['/fleet/driver-statuses', { kind: 'driver-statuses', key: 'event_id', fleet: true, fields: ['event_id', 'trip_id', 'payload_driver_name', 'payload_driver_id', 'payload_duty_status', 'payload_hours_remaining', 'payload_compliance_status', 'event_at'], analytics: ['payload_duty_status', '', 'payload_hours_remaining'] }],
  ['/fleet/iot-telemetry', { kind: 'iot-telemetry', key: 'event_id', fleet: true, fields: ['event_id', 'trip_id', 'payload_device_id', 'payload_temperature_c', 'payload_battery_percent', 'payload_door_open', 'payload_quality_status', 'event_at'], analytics: ['', '', 'payload_battery_percent'] }],
]);

const numeric = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const scalar = value => typeof value === 'object' ? '' : String(value ?? '');
function invalidPage() {
  return new CrmSourceError('Invalid linked catalog page, cursor or search.', { statusCode: 400, code: 'CATALOG_PAGE_INVALID' });
}

function selection(url) {
  const size = Number(url.searchParams.get('pageSize') ?? 10);
  const search = (url.searchParams.get('search') ?? '').trim().toLowerCase();
  const supplied = url.searchParams.get('cursor');
  if (!Number.isInteger(size) || size < 1 || size > 50 || search.length > 160) throw invalidPage();
  let after;
  if (supplied) {
    try {
      if (supplied.length > 1024) throw invalidPage();
      after = JSON.parse(Buffer.from(supplied, 'base64url').toString());
      if (!Array.isArray(after) || after.length !== 3 || after.some(key => typeof key !== 'string')) throw invalidPage();
    } catch { throw invalidPage(); }
  }
  return { size, search, after };
}

function sourceStatement(profile, env) {
  if (profile.view) {
    const owner = env.FLEETFLOW_CRM_DB_LINK_OWNER?.trim() || 'ADMIN';
    if (!/^[A-Za-z][A-Za-z0-9_$#]*$/.test(owner)) throw new CrmSourceError('The CRM database-link owner is invalid.');
    return { sql: `BEGIN ${owner}.ff_dds_read_azure_view(:dataset, NULL); END;`, binds: { dataset: profile.view } };
  }
  return profile.kind === 'driver-statuses' ? { sql: 'BEGIN fleetflowuser.ff_read_driver_statuses; END;' }
    : { sql: 'BEGIN fleetflowuser.ff_read_linked_dataset(:kind, NULL); END;', binds: { kind: profile.kind } };
}

function rowKey(row, profile) {
  return [
    profile.fleet ? scalar(row.event_at) : '',
    scalar(row[profile.key]).slice(0, 160),
    createHash('sha256').update(JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))).digest('hex'),
  ];
}

function compare(left, right) {
  return right[0].localeCompare(left[0]) || left[1].localeCompare(right[1]) || left[2].localeCompare(right[2]);
}

function countGroup(groups, label, row, value) {
  if (!groups.has(label) && groups.size >= 256) label = 'Other';
  const group = groups.get(label) ?? { label, count: 0, total: 0, confidenceTotal: 0, latestPeriod: '' };
  group.count++;
  group.total += value;
  group.confidenceTotal += numeric(row.confidence);
  const period = scalar(row.period_end ?? row.event_at);
  if (period > group.latestPeriod) group.latestPeriod = period;
  groups.set(label, group);
}

function collector(profile) {
  if (!profile.analytics) return;
  const [category, secondary, metric] = profile.analytics;
  const groups = new Map(), secondaryGroups = new Map(), trips = new Set();
  const totals = { count: 0, total: 0, confidenceTotal: 0, highRiskCount: 0, currency: undefined };
  return {
    add(row) {
      const value = numeric(row[metric]);
      totals.count++;
      totals.total += value;
      totals.confidenceTotal += numeric(row.confidence);
      if (scalar(row.risk_level).toUpperCase() === 'HIGH') totals.highRiskCount++;
      if (!totals.currency && /^[A-Z]{3}$/.test(scalar(row.currency_code))) totals.currency = row.currency_code;
      if (profile.fleet && row.trip_id) trips.add(String(row.trip_id));
      const label = category ? scalar(row[category]).trim().slice(0, 120) || 'Unspecified'
        : numeric(row.payload_temperature_c) <= 8 ? 'Cold chain' : 'Ambient';
      countGroup(groups, label, row, value);
      if (secondary) countGroup(secondaryGroups, scalar(row[secondary]).trim().slice(0, 120) || 'Unspecified', row, value);
    },
    result: () => ({ ...totals, uniqueTrips: trips.size, groups: [...groups.values()], secondaryGroups: [...secondaryGroups.values()] }),
  };
}

function present(row, profile) {
  if (!profile.fleet) return row;
  const payload = {};
  const result = { payload };
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith('payload_')) payload[key.slice(8)] = value;
    else if (key !== '_id') result[key] = value;
  }
  return result;
}

export async function getCatalogPage(path, url, { env = process.env, scan = scanOracleRows, signal } = {}) {
  const profile = catalog.get(path);
  if (!profile) throw invalidPage();
  const { size, search, after } = selection(url);
  let rowCount = 0;
  let totalCount = 0;
  const items = [];
  const analytics = collector(profile);
  const deadline = Date.now() + 60_000;
  const statement = sourceStatement(profile, env);
  await scan(statement, row => {
    signal?.throwIfAborted();
    rowCount++;
    if (rowCount > 200_000 || Date.now() > deadline) {
      throw new CrmSourceError('The linked catalog could not be scanned within the request budget.', {
        statusCode: 503, code: 'CATALOG_SCAN_LIMIT',
      });
    }
    analytics?.add(row);
    if (search && !profile.fields.some(field => scalar(row[field]).toLowerCase().includes(search))) return;
    totalCount++;
    const key = rowKey(row, profile);
    if (after && compare(key, after) <= 0) return;
    if (items.length > size && compare(key, items.at(-1).key) >= 0) return;
    const index = items.findIndex(item => compare(key, item.key) < 0);
    items.splice(index < 0 ? items.length : index, 0, { key, row });
    if (items.length > size + 1) items.pop();
  }, signal);
  const page = items.slice(0, size);
  return {
    records: page.map(item => present(item.row, profile)), rowCount, totalCount, pageSize: size,
    nextCursor: items.length > size ? Buffer.from(JSON.stringify(page.at(-1).key)).toString('base64url') : undefined,
    source: profile.view ? azure : profile.fleet ? mongo : iceberg,
    sourceQuery: 'Scoped linked catalog', fetchedAt: new Date().toISOString(), analytics: analytics?.result(),
  };
}
