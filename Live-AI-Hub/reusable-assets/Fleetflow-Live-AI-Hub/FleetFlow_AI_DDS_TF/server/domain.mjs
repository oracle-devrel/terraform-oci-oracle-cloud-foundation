export const tenant = {
  customerId: 'CUST-ACME-001',
  regionCode: 'US-CENTRAL',
  operatingCompany: 'FleetFlow Logistics LLC',
};

export function calculateRoadTransportCost({ distanceKm, barrierCount = 0 }) {
  const barriers = Math.max(0, Number(barrierCount) || 0);
  const roadCondition = barriers >= 3 ? 'BAD' : barriers >= 1 ? 'AVERAGE' : 'GOOD';
  const ratePerKm = roadCondition === 'BAD' ? 2.8 : roadCondition === 'AVERAGE' ? 2 : 1.25;
  const distance = Math.max(0, Number(distanceKm) || 0);
  return {
    barrierCount: barriers,
    currency: 'USD',
    estimatedTransportCost: Number((distance * ratePerKm).toFixed(2)),
    ratePerKm,
    roadCondition,
  };
}

export function calculateRouteCost({ distanceKm, durationMinutes, toll = 0, dwellMinutes = 0, slaRiskCost = 0 }) {
  const components = [
    { label: 'Linehaul', amount: 420 },
    { label: 'Distance', amount: distanceKm * 0.92 },
    { label: 'Fuel / energy', amount: distanceKm * 0.31 },
    { label: 'Driver', amount: durationMinutes * 0.68 },
    { label: 'Dwell', amount: dwellMinutes * 1.35 },
    { label: 'Toll', amount: toll },
    { label: 'SLA risk', amount: slaRiskCost },
  ];
  const total = Number(components.reduce((sum, item) => sum + item.amount, 0).toFixed(2));
  return {
    total,
    incremental: Number((total - 760).toFixed(2)),
    currency: 'USD',
    components: components.map((item) => ({ ...item, amount: Number(item.amount.toFixed(2)) })),
    modelVersion: 'cost-v1.0.0',
    confidence: 0.94,
    assumptions: ['Fuel rate $0.31/km', 'Driver time rate $0.68/min', 'SLA exposure included only when commitment evidence is fresh'],
  };
}

export function calculateSlaImpact({ eta, windowEnd, etaDeltaMinutes }) {
  const etaTime = new Date(eta).getTime();
  const endTime = new Date(windowEnd).getTime();
  const minutesLate = Math.max(0, Math.round((etaTime - endTime) / 60000));
  return {
    eta,
    etaDeltaMinutes,
    windowEnd,
    minutesLate,
    penaltyExposure: minutesLate ? 500 + minutesLate * 4 : 0,
    confidence: 0.91,
    status: minutesLate > 0 ? 'BREACHED' : etaDeltaMinutes > 30 ? 'AT_RISK' : 'PROTECTED',
  };
}

export function evaluatePolicy({ incrementalCost, penaltyExposure, riskTier, fresh, approvalLimit }) {
  if (!fresh) return { result: 'INSUFFICIENT_DATA', reason: 'Source evidence is stale or unavailable.' };
  if (riskTier === 'HIGH' || penaltyExposure >= 1000) return { result: 'REQUIRE_APPROVAL', reason: 'High impact or SLA exposure requires a dispatcher.' };
  if (incrementalCost <= 150 && penaltyExposure === 0 && approvalLimit >= incrementalCost) {
    return { result: 'ALLOW', reason: 'Within configured low-risk authority.' };
  }
  if (approvalLimit < incrementalCost) return { result: 'REQUIRE_APPROVAL', reason: 'Incremental cost exceeds approver authority.' };
  return { result: 'REQUIRE_APPROVAL', reason: 'Policy requires human review for this recovery action.' };
}

const evidence = (sourceSystem, sourceRecordId, sourceVersion, sourceTimestamp = '2026-08-31T09:42:00Z') => ({
  sourceSystem,
  sourceRecordId,
  sourceVersion,
  sourceTimestamp,
  freshnessStatus: 'FRESH',
  qualityStatus: 'VALID',
  lineage: [`${sourceSystem.toLowerCase()}.${sourceRecordId}`, `contract:${sourceSystem.toLowerCase()}-read-v1`],
});

const baseTrip = {
  tripId: 'FF1048',
  shipmentId: 'SHP100981',
  origin: 'Dallas, TX',
  destination: 'Chicago, IL',
  equipment: "53' Dry Van",
  driver: 'D. Anderson',
  status: 'AT_RISK',
  eta: '2026-08-31T19:45:00-05:00',
  etaConfidence: 0.88,
  plannedPickup: 'Today, 10:00 AM CDT',
  alert: {
    alertId: 'ALT-FF1048-001',
    tripId: 'FF1048',
    severity: 'CRITICAL',
    title: 'ETA disruption',
    reason: 'Severe weather in route',
    etaDeltaMinutes: 135,
    sourceTimestamp: '2026-08-31T09:38:00Z',
    freshnessStatus: 'FRESH',
    qualityStatus: 'VALID',
    evidence: [evidence('MongoDB', 'evt-77819', 'mongo-v4'), evidence('Open-Meteo', 'wx-dfw-chi-0831', 'open-meteo-2026.08')],
  },
};

export const trips = [
  baseTrip,
  { tripId: 'FF1023', shipmentId: 'SHP100982', origin: 'Atlanta, GA', destination: 'New York, NY', equipment: "53' Reefer", driver: 'M. Johnson', status: 'AT_RISK', eta: '2026-08-31T20:20:00-04:00', etaConfidence: 0.83, plannedPickup: 'Today, 11:00 AM EDT', alert: { alertId: 'ALT-FF1023-001', tripId: 'FF1023', severity: 'HIGH', title: 'ETA disruption', reason: 'Traffic congestion on I-95', etaDeltaMinutes: 70, sourceTimestamp: '2026-08-31T09:40:00Z', freshnessStatus: 'FRESH', qualityStatus: 'VALID', evidence: [evidence('MongoDB', 'evt-77820', 'mongo-v4')] } },
  { tripId: 'FF1055', shipmentId: 'SHP100983', origin: 'Phoenix, AZ', destination: 'Denver, CO', equipment: "53' Dry Van", driver: 'T. Brooks', status: 'AT_RISK', eta: '2026-08-31T18:30:00-07:00', etaConfidence: 0.9, plannedPickup: 'Today, 12:00 PM MST', alert: { alertId: 'ALT-FF1055-001', tripId: 'FF1055', severity: 'MEDIUM', title: 'ETA disruption', reason: 'Road construction on I-70', etaDeltaMinutes: 45, sourceTimestamp: '2026-08-31T09:41:00Z', freshnessStatus: 'FRESH', qualityStatus: 'VALID', evidence: [evidence('MongoDB', 'evt-77821', 'mongo-v4')] } },
  { tripId: 'FF1017', shipmentId: 'SHP100977', origin: 'Seattle, WA', destination: 'Boise, ID', equipment: "48' Dry Van", driver: 'R. Patel', status: 'ON_TIME', eta: '2026-08-31T16:00:00-07:00', etaConfidence: 0.96, plannedPickup: 'Today, 08:00 AM PDT' },
];

const optionEvidence = [evidence('Google-Routes', 'route-ff1048-1', 'google-routes-v2'), evidence('ATP-TMS', 'trip-FF1048', 'tms-v18'), evidence('Azure-OMS', 'commit-ORD-8821', 'oms-v12')];

export const recommendations = new Map([['REC-FF1048-001', {
  recommendationId: 'REC-FF1048-001', tripId: 'FF1048', revision: 3, status: 'APPROVAL_REQUIRED', riskTier: 'HIGH',
  policyResult: 'REQUIRE_APPROVAL', constraints: ['53\' dry van compatibility', 'Driver hours remaining: 8h 40m', 'Delivery commitment: 2026-09-01 14:00 CDT', 'No unauthorized customer-region crossover'],
  freshnessSummary: { status: 'FRESH', checkedAt: '2026-08-31T09:43:11Z', sources: ['MongoDB', 'ATP-TMS', 'Azure-OMS', 'Google-Routes', 'Open-Meteo'] }, correlationId: 'corr-ff1048-0001',
  options: [
    { optionId: 'OPT-FF1048-A', rank: 1, name: 'Weather-safe reroute', summary: 'Avoids the severe-weather cell through Oklahoma.', distanceKm: 1_582, durationMinutes: 1_220, stops: ['Dallas, TX', 'Oklahoma City, OK', 'Chicago, IL'], feasible: true, violatedConstraints: [], cost: calculateRouteCost({ distanceKm: 1582, durationMinutes: 1220, toll: 38, dwellMinutes: 22, slaRiskCost: 0 }), slaImpact: calculateSlaImpact({ eta: '2026-09-01T17:25:00-05:00', windowEnd: '2026-09-01T14:00:00-05:00', etaDeltaMinutes: 85 }), weather: { risk: 'LOW', summary: 'Low precipitation risk on the selected corridor.' }, evidence: optionEvidence },
    { optionId: 'OPT-FF1048-B', rank: 2, name: 'Fastest available route', summary: 'Retains the current corridor with a short detour.', distanceKm: 1_475, durationMinutes: 1_095, stops: ['Dallas, TX', 'Wichita, KS', 'Chicago, IL'], feasible: true, violatedConstraints: [], cost: calculateRouteCost({ distanceKm: 1475, durationMinutes: 1095, toll: 12, dwellMinutes: 35, slaRiskCost: 500 }), slaImpact: calculateSlaImpact({ eta: '2026-09-01T15:40:00-05:00', windowEnd: '2026-09-01T14:00:00-05:00', etaDeltaMinutes: 70 }), weather: { risk: 'MEDIUM', summary: 'Residual severe-weather risk near Wichita.' }, evidence: optionEvidence },
    { optionId: 'OPT-FF1048-C', rank: 3, name: 'Hub handoff', summary: 'Rebalances at Kansas City using available linehaul capacity.', distanceKm: 1_520, durationMinutes: 1_150, stops: ['Dallas, TX', 'Kansas City, MO', 'Chicago, IL'], feasible: false, violatedConstraints: ['Capacity confirmation is stale'], cost: calculateRouteCost({ distanceKm: 1520, durationMinutes: 1150, toll: 25, dwellMinutes: 65, slaRiskCost: 800 }), slaImpact: calculateSlaImpact({ eta: '2026-09-01T18:10:00-05:00', windowEnd: '2026-09-01T14:00:00-05:00', etaDeltaMinutes: 115 }), weather: { risk: 'LOW', summary: 'Weather is acceptable; hub capacity is not confirmed.' }, evidence: [evidence('Databricks', 'capacity-kc-0831', 'uc-v7')] },
  ],
}]]);

export const audit = [];
export const idempotency = new Map();

export function getSummary() {
  return { kpis: { onTime: 96.2, activeTrips: 148, atRisk: 12, deltaOnTime: 2.4, deltaTrips: 12, deltaAtRisk: 3 }, trips, sourceHealth: [
    { source: 'ATP TMS / WMS', status: 'FRESH', latencyMs: 182, checkedAt: '2026-08-31T09:43:10Z' },
    { source: 'MongoDB execution', status: 'FRESH', latencyMs: 244, checkedAt: '2026-08-31T09:43:09Z' },
    { source: 'Azure SQL OMS', status: 'FRESH', latencyMs: 318, checkedAt: '2026-08-31T09:43:06Z' },
    { source: 'Databricks UC', status: 'FRESH', latencyMs: 681, checkedAt: '2026-08-31T09:42:51Z' },
  ], tenant };
}

export function validateApproval(recommendationId, body, correlationId) {
  const reject = (statusCode, title, extra = {}) => ({ error: { statusCode, body: { type: 'about:blank', title, status: statusCode, correlationId, ...extra } } });
  const recommendation = recommendations.get(recommendationId);
  if (!recommendation) return reject(404, 'Recommendation not found');
  if (body.revision !== recommendation.revision) return reject(409, 'Revision conflict', { code: 'CONFLICT', detail: 'Reload the current recommendation before deciding.' });
  if (typeof body.idempotencyKey !== 'string' || !body.idempotencyKey.trim() || body.idempotencyKey.length > 200) return reject(400, 'A valid idempotency key is required');
  if (!['APPROVE', 'REJECT'].includes(body.decision)) return reject(400, 'Invalid decision');
  const option = recommendation.options.find(item => item.optionId === body.selectedOptionId);
  if (!option || !option.feasible) return reject(422, 'Option is not feasible', { code: 'DENIED' });
  return { recommendation, option };
}

// This in-memory workflow is for fixture decisions. Live Oracle approval uses
// validateApproval and records its receipt with the actual database write.
export function submitApproval(recommendationId, body, correlationId, subject = 'local-dispatcher') {
  const { error, option } = validateApproval(recommendationId, body, correlationId);
  if (error) return error;
  const key = JSON.stringify([subject, recommendationId, body.idempotencyKey]);
  const payload = JSON.stringify([body.revision, body.selectedOptionId, body.decision, body.comment]);
  if (idempotency.has(key)) {
    const previous = idempotency.get(key);
    if (previous.payload !== payload) return { statusCode: 409, body: { title: 'Idempotency key is already in use', status: 409, correlationId } };
    return { statusCode: 200, body: previous.decision };
  }
  const decision = { approvalDecisionId: `DEC-${Date.now()}`, approvalRequestId: `APR-${recommendationId}`, decision: body.decision, status: body.decision === 'APPROVE' ? 'PROPOSED_CHANGE_CREATED' : 'CLOSED', ...(body.decision === 'APPROVE' ? { planChangeRequestId: `PCR-${Date.now()}` } : {}), correlationId };
  idempotency.set(key, { payload, decision });
  audit.push({ eventType: `APPROVAL_${body.decision}`, recommendationId, optionId: option.optionId, actorId: subject, correlationId, at: new Date().toISOString() });
  return { statusCode: 201, body: decision };
}

export function copilotAnswer(question, tripId = 'FF1048') {
  const recommendation = [...recommendations.values()].find((item) => item.tripId === tripId);
  if (!recommendation) return { status: 'INSUFFICIENT_DATA', answer: 'No authorized trip context was found.', citations: [], freshness: 'UNAVAILABLE' };
  const q = question.toLowerCase();
  if (q.includes('cost') || q.includes('cheaper')) return { status: 'OK', answer: 'Option B is not cheaper in the current revision: it is approximately $275 more than Option A because it retains more SLA-risk exposure. It may still be selected when the dispatcher accepts that trade-off, but Policy requires approval.', citations: recommendation.options[1].evidence.map((item) => item.sourceRecordId), freshness: 'FRESH', policy: recommendation.policyResult };
  if (q.includes('evidence') || q.includes('alert')) return { status: 'OK', answer: 'The alert was triggered by a fresh MongoDB vehicle event showing a projected 135-minute ETA slip, corroborated by Open-Meteo severe-weather evidence on the current corridor.', citations: ['evt-77819', 'wx-dfw-chi-0831'], freshness: 'FRESH', policy: recommendation.policyResult };
  return { status: 'OK', answer: 'Option A is ranked first because it is feasible, lowers weather risk, and is the best available recovery under the current evidence. A dispatcher must approve the revision before a plan-change payload can be submitted.', citations: ['route-ff1048-1', 'commit-ORD-8821', 'wx-dfw-chi-0831'], freshness: 'FRESH', policy: recommendation.policyResult };
}
