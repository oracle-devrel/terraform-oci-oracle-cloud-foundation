// Trip-specific evidence has its own DDS ownership check. These permissions
// are for the catalog endpoints that return or modify shared datasets.
const reads = new Map([
  ['/crm/customer-accounts', 'crm-accounts'],
  ['/crm/sales-orders', 'crm-sales-orders'],
  ['/oms/sales-orders', 'oms-sales-orders'],
  ['/oms/order-lines', 'oms-order-lines'],
  ['/oms/delivery-commitments', 'oms-delivery-commitments'],
  ['/kpis/cost-kpi', 'cost-kpis'],
  ['/kpis/risk-features', 'risk-features'],
  ['/fleet/overview', 'fleet-overview'],
  ['/fleet/vehicle-positions', 'vehicle-positions'],
  ['/fleet/driver-statuses', 'driver-statuses'],
  ['/fleet/iot-telemetry', 'iot-telemetry'],
]);
const writes = [
  ['POST', /^\/fleet\/knowledge-chat\/reindex$/, 'fleet-knowledge:reindex'],
  ['POST', /^\/crm\/customer-accounts\/randomize-names$/, 'crm-accounts:write'],
  ['DELETE', /^\/crm\/customer-accounts$/, 'crm-accounts:write'],
  ['PUT', /^\/crm\/customer-accounts\/[^/]+$/, 'crm-accounts:write'],
  ['DELETE', /^\/kpis\/risk-features$/, 'risk-features:write'],
  ['PUT', /^\/kpis\/risk-features\/[^/]+$/, 'risk-features:write'],
];
const permissions = new Set([...reads.values(), ...writes.map(([, , permission]) => permission)]);

export function sharedDatasetAccess(rawPolicy, { allowLocalOperators = false } = {}) {
  if (!rawPolicy) return (user, permission) => permission !== 'fleet-knowledge:reindex'
    && allowLocalOperators && user?.localDirect === true;

  const invalidPolicy = () => new Error('FLEETFLOW_SHARED_DATASET_ACCESS must map operator usernames to arrays of valid catalog permissions.');
  let entries;
  try { entries = JSON.parse(rawPolicy); } catch { throw invalidPolicy(); }
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw invalidPolicy();

  const grants = new Map();
  for (const [username, assigned] of Object.entries(entries)) {
    const key = username.trim().toLowerCase();
    if (!key || grants.has(key) || !Array.isArray(assigned) || assigned.some(permission => !permissions.has(permission))) throw invalidPolicy();
    grants.set(key, new Set(assigned));
  }

  return (user, permission) => grants.get(String(user?.profile?.username ?? '').trim().toLowerCase())?.has(permission) ?? false;
}

export function sharedDatasetPermission(method, path) {
  if (method === 'GET') return reads.get(path);
  return writes.find(([verb, pattern]) => method === verb && pattern.test(path))?.[2];
}
