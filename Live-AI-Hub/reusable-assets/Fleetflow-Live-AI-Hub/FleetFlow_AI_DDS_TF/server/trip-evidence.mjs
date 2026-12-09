import { getCustomerAccountSubscription } from './crm.mjs';
import { getDriverDispatchStatus } from './mongo.mjs';
import { getRiskFeatureRouteEvidence } from './databricks.mjs';

export function linkedEvidenceIds(raw) {
  const sources = { customers: new Map(), drivers: new Map() };
  if (!raw) return sources;
  const invalid = () => new Error('FLEETFLOW_LINKED_EVIDENCE_IDS must map Oracle customer and driver IDs to unique linked IDs.');
  let value;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !Object.hasOwn(sources, key))) throw invalid();
  for (const [category, ids] of Object.entries(value)) {
    if (!ids || typeof ids !== 'object' || Array.isArray(ids)) throw invalid();
    const unique = new Set();
    for (const [local, linked] of Object.entries(ids)) {
      if (!/^[1-9][0-9]{0,15}$/.test(local) || typeof linked !== 'string'
          || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(linked) || unique.has(linked)) throw invalid();
      unique.add(linked);
      sources[category].set(local, linked);
    }
  }
  return sources;
}

export function scopedCustomerSubscription(trip, env = process.env, ids = linkedEvidenceIds(env.FLEETFLOW_LINKED_EVIDENCE_IDS), requireStableId = false) {
  const linkedId = ids.customers.get(String(trip.route_customer_id));
  return getCustomerAccountSubscription(trip.customer_name, env, { linkedId, requireStableId });
}

export function scopedDriverStatus(trip, env = process.env, ids = linkedEvidenceIds(env.FLEETFLOW_LINKED_EVIDENCE_IDS), requireStableId = false) {
  const linkedId = ids.drivers.get(String(trip.route_driver_id));
  return getDriverDispatchStatus(trip.driver_name, env, { linkedId, requireStableId });
}

export function tripEvidenceLookups(requireStableId, env = process.env) {
  const ids = linkedEvidenceIds(env.FLEETFLOW_LINKED_EVIDENCE_IDS);
  const subscription = trip => scopedCustomerSubscription(trip, env, ids, requireStableId);
  const driverStatus = trip => scopedDriverStatus(trip, env, ids, requireStableId);
  return {
    subscription,
    driverStatus,
    async operational(trip) {
      const [customer, risk, driver] = await Promise.allSettled([
        subscription(trip), getRiskFeatureRouteEvidence(trip.source_location, trip.destination, env), driverStatus(trip),
      ]);
      const observed = result => result.status === 'fulfilled' ? result.value : undefined;
      return { customerSubscription: observed(customer), routeRisk: observed(risk), driverStatus: observed(driver) };
    },
  };
}

export function buildLiveOperationalEvidence(liveData) {
  const customerSubscription = liveData?.customerSubscription;
  const routeRisk = liveData?.routeRisk;
  const driverStatus = liveData?.driverStatus;
  const accounts = Array.isArray(customerSubscription?.accounts) ? customerSubscription.accounts : [];
  return {
    routeRisk: routeRisk?.record
      ? {
          source: String(routeRisk.source || 'Databricks'),
          fetchedAt: String(routeRisk.fetchedAt || ''),
          lane: String(routeRisk.record.tripOrLaneId || routeRisk.tripOrLaneId || ''),
          riskLevel: String(routeRisk.record.riskLevel || 'UNAVAILABLE'),
          confidence: Number.isFinite(Number(routeRisk.record.confidence)) ? Number(routeRisk.record.confidence) : null,
        }
      : { source: String(routeRisk?.source || 'Databricks'), status: String(routeRisk?.status || 'UNAVAILABLE'), detail: String(routeRisk?.detail || '') },
    customerSubscription: accounts.length
      ? {
          source: String(customerSubscription.source || 'Azure SQL'),
          fetchedAt: String(customerSubscription.fetchedAt || ''),
          customer: String(customerSubscription.lookupName || ''),
          accounts: accounts.slice(0, 12).map((account) => ({
            customerName: String(account?.customerName || ''),
            status: String(account?.status || 'UNAVAILABLE'),
            regionCode: String(account?.regionCode || ''),
          })),
        }
      : { source: String(customerSubscription?.source || 'Azure SQL'), status: String(customerSubscription?.resolution || 'UNAVAILABLE'), detail: String(customerSubscription?.detail || '') },
    driverStatus: driverStatus?.resolution === 'MATCHED'
      ? {
          source: 'MongoDB',
          driverName: String(driverStatus.driverName),
          availability: String(driverStatus.availability || 'UNAVAILABLE'),
          dutyStatus: String(driverStatus.dutyStatus || 'UNAVAILABLE'),
          complianceStatus: String(driverStatus.complianceStatus || 'UNAVAILABLE'),
          hoursRemaining: Number.isFinite(Number(driverStatus.hoursRemaining)) ? Number(driverStatus.hoursRemaining) : null,
          requiresAlternateDriver: Boolean(driverStatus.requiresAlternateDriver),
          advisory: String(driverStatus.advisory || ''),
          observedAt: String(driverStatus.eventAt || ''),
        }
      : { source: 'MongoDB', status: String(driverStatus?.resolution || 'UNAVAILABLE'), detail: String(driverStatus?.detail || '') },
  };
}
