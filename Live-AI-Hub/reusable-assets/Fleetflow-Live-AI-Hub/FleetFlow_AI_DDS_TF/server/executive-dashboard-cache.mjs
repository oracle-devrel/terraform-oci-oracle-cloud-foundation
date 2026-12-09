import { executeOracleStatements } from './end-user-oracle.mjs';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';

const baseFile = process.env.FLEETFLOW_EXECUTIVE_DASHBOARD_CACHE_FILE
  || join(process.cwd(), '.fleetflow-runtime', 'executive-dashboard-cache.json');

export class InvalidExecutiveDashboardCacheError extends Error {}

function cachePath(subject) {
  if (!subject) throw new Error('A signed-in dashboard user is required.');
  return baseFile + '.' + createHash('sha256').update(subject).digest('hex');
}

async function visibleTripScope() {
  const rows = await executeOracleStatements('SELECT trip_routing_id FROM fleetflowuser.ff_trip_routing ORDER BY trip_routing_id');
  return createHash('sha256').update(JSON.stringify(rows.map(row => row.trip_routing_id))).digest('hex');
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isExecutiveDashboard(value) {
  return isRecord(value)
    && Number.isFinite(value.pendingShipmentOrders)
    && Number.isFinite(value.approvedShipmentOrders)
    && typeof value.fetchedAt === 'string'
    && Array.isArray(value.priorityLanes)
    && Array.isArray(value.topEquipment)
    && Array.isArray(value.timeSensitiveRoutes);
}

export async function readExecutiveDashboardCache(subject) {
  const cacheFile = cachePath(subject);
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
  } catch {
    return undefined;
  }
  if (!isExecutiveDashboard(parsed?.dashboard) || parsed.scope !== await visibleTripScope()) return undefined;
  return { ...parsed.dashboard, cacheSavedAt: parsed.cacheSavedAt };
}

export async function saveExecutiveDashboardCache(dashboard, subject) {
  const cacheFile = cachePath(subject);
  if (!isExecutiveDashboard(dashboard)) throw new InvalidExecutiveDashboardCacheError('FleetFlow received an invalid Executive Dashboard cache payload.');
  const scope = await visibleTripScope();
  const cacheSavedAt = new Date().toISOString();
  const contents = `${JSON.stringify({ cacheSavedAt, scope, dashboard }, null, 2)}\n`;
  await fs.mkdir(dirname(cacheFile), { recursive: true });
  // A sibling temporary file lets readers keep using the last complete snapshot until rename.
  const temporaryFile = `${cacheFile}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporaryFile, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(contents, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporaryFile, cacheFile);
  } catch (error) {
    await fs.rm(temporaryFile, { force: true }).catch(() => {});
    throw error;
  }
  return { ...dashboard, cacheSavedAt };
}
