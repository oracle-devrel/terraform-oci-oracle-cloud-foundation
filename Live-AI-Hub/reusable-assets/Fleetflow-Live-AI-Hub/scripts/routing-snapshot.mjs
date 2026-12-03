import { readFileSync, statSync } from 'node:fs';

const allowedUsers = new Set(['operator1@mail.com', 'operator2@mail.com']);
function assert(condition, message) { if (!condition) throw new Error(message); }
function unique(rows, id, label) {
  const result = new Map();
  for (const row of rows) {
    assert(row && row[id] !== null && row[id] !== undefined && typeof row[label] === 'string' && row[label].trim(), 'Snapshot contains an invalid reference.');
    const key = String(row[id]);
    assert(!result.has(key), 'Snapshot contains duplicate reference identifiers.');
    result.set(key, row);
  }
  assert(new Set([...result.values()].map(row => row[label])).size === result.size, 'Snapshot contains duplicate reference names.');
  return result;
}

export function readRoutingSnapshot(path) {
  const st = statSync(path);
  assert(st.isFile() && (st.mode & 0o077) === 0, 'The routing snapshot must be a file readable only by its owner.');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  assert(data.format === 'fleetflow-routing-snapshot-v1', 'Unsupported routing snapshot format.');
  for (const name of ['customers', 'drivers', 'equipment', 'routes', 'summaries']) assert(Array.isArray(data[name]), `Snapshot is missing ${name}.`);
  assert(data.routes.length > 0, 'Snapshot has no routing records.');
  for (const group of ['customers', 'drivers', 'equipment', 'routes', 'summaries']) {
    for (const row of data[group]) assert(!Object.keys(row).some(k => /embedding|vector/i.test(k)), 'The routing snapshot must not contain vector fields.');
  }
  const customers = unique(data.customers, 'ROUTE_CUSTOMER_ID', 'CUSTOMER_NAME');
  const drivers = unique(data.drivers, 'ROUTE_DRIVER_ID', 'DRIVER_NAME');
  const equipment = unique(data.equipment, 'EQUIPMENT_ID', 'EQUIPMENT_NAME');
  for (const customer of data.customers) assert(allowedUsers.has(customer.OPERATOR_NAME), 'Snapshot has an unsupported operator.');
  for (const item of data.equipment) assert(['Y', 'N'].includes(item.TIME_SENSITIVE), 'Snapshot has an invalid equipment flag.');
  const ids = new Set();
  for (const route of data.routes) {
    const c = customers.get(String(route.ROUTE_CUSTOMER_ID)), d = drivers.get(String(route.ROUTE_DRIVER_ID)), e = equipment.get(String(route.EQUIPMENT_ID));
    assert(c && d && e && c.CUSTOMER_NAME === route.CUSTOMER_NAME && d.DRIVER_NAME === route.DRIVER_NAME && e.EQUIPMENT_NAME === route.EQUIPMENT_NAME, 'Snapshot routing references do not match.');
    assert(c.OPERATOR_NAME === route.OPERATOR_NAME && allowedUsers.has(route.OPERATOR_NAME), 'Snapshot routing operator does not match its customer.');
    assert(typeof route.TRIP_ID === 'string' && route.TRIP_ID.length > 0 && !ids.has(route.TRIP_ID), 'Snapshot contains invalid or duplicate trip identifiers.');
    ids.add(route.TRIP_ID);
  }
  const summaryIds = new Set();
  for (const summary of data.summaries) {
    assert(ids.has(summary.TRIP_ID) && !summaryIds.has(summary.TRIP_ID), 'Snapshot contains an orphan or duplicate summary.');
    summaryIds.add(summary.TRIP_ID);
  }
  return data;
}

// Never merge a partial snapshot into a live routing dataset: existing data
// may have changed since export and must not be overwritten implicitly.
export function snapshotRestoreDecision(snapshot, existingRouteIds, existingSummaryIds) {
  if (!existingRouteIds.length && !existingSummaryIds.length) return 'restore';
  const routes = new Set(existingRouteIds), summaries = new Set(existingSummaryIds);
  assert(snapshot.routes.every(r => routes.has(r.TRIP_ID)) && snapshot.summaries.every(r => summaries.has(r.TRIP_ID)),
    'The target contains existing routing data but does not contain the complete snapshot; no data was overwritten.');
  return 'preserve';
}
