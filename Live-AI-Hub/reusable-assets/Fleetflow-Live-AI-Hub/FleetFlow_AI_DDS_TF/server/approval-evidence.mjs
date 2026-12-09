import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { buildFleetFlowTripApprovalSummary } from '../src/shipping-cost.ts';
import { routeLabel, TripRoutingError } from './trip-routing.mjs';

const revisionPattern = /^\d{23}$/;
const digest = answer => createHash('sha256').update(answer).digest('hex');
const sign = (secret, payload) => createHmac('sha256', secret)
  .update('fleetflow:approval-evidence:v1:').update(payload).digest('base64url');

function normalizeRouteEstimate(option) {
  const { distanceKm, barrierCount } = option ?? {};
  if (!Number.isFinite(distanceKm) || distanceKm < 0 || distanceKm > 100_000
      || !Number.isInteger(barrierCount) || barrierCount < 0 || barrierCount > 100_000) {
    throw new TripRoutingError('The selected route has an invalid planning estimate.', {
      statusCode: 400, code: 'TRIP_ROUTING_INVALID_INPUT',
    });
  }
  return { distanceKm, barrierCount };
}

export function approvalRouteChoices(routes) {
  const choices = routes.map(option => [routeLabel(option.routeId), normalizeRouteEstimate(option)]);
  if (!choices.length || new Set(choices.map(([label]) => label)).size !== choices.length) {
    throw new TripRoutingError('Supply one estimate per route choice.', {
      statusCode: 400, code: 'TRIP_ROUTING_INVALID_INPUT',
    });
  }
  return choices;
}

export function issueApprovalEvidence(secret, subject, trip, answer, choices) {
  const approvalTrip = { tripId: trip.tripId, tripRoutingId: Number(trip.tripRoutingId), revision: trip.revision };
  if (!subject || !approvalTrip.tripId || !Number.isSafeInteger(approvalTrip.tripRoutingId)
      || approvalTrip.tripRoutingId < 1 || !revisionPattern.test(approvalTrip.revision)
      || typeof answer !== 'string' || !answer.trim()) {
    throw new TripRoutingError('FleetFlow could not certify the generated review.', {
      statusCode: 502, code: 'APPROVAL_REVIEW_UNAVAILABLE',
    });
  }
  const payload = Buffer.from(JSON.stringify({
    subject, ...approvalTrip, reportHash: digest(answer), equipmentName: String(trip.equipmentName ?? ''),
    equipmentQuantity: Number(trip.equipmentQuantity) || 1, choices,
  })).toString('base64url');
  return { approvalTrip, approvalProof: payload + '.' + sign(secret, payload) };
}

export function approvalReportFromEvidence(secret, subject, approval) {
  const { approvalProof, reviewAnswer } = approval;
  if (typeof approvalProof !== 'string' || approvalProof.length > 8192
      || typeof reviewAnswer !== 'string' || !reviewAnswer.trim() || reviewAnswer.length > 60_000) {
    throw new TripRoutingError('Generate a FleetFlow review before submitting approval.', {
      statusCode: 400, code: 'APPROVAL_REVIEW_REQUIRED',
    });
  }
  const invalid = () => new TripRoutingError('The review no longer matches this approval. Refresh the trip and generate a new review.', {
    statusCode: 409, code: 'APPROVAL_REVIEW_MISMATCH',
  });
  const match = /^([\w-]+)\.([\w-]{43})$/.exec(approvalProof);
  if (!match || !subject || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(secret, match[1])))) throw invalid();
  const evidence = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'));
  if (evidence.subject !== subject || evidence.tripId !== approval.tripId || evidence.tripRoutingId !== approval.tripRoutingId
      || evidence.revision !== approval.expectedRevision || evidence.reportHash !== digest(reviewAnswer)) throw invalid();

  const routeName = routeLabel(approval.selectedRoute);
  const routeId = routeName.toLowerCase().replaceAll(' ', '-');
  const estimate = evidence.choices
    ? evidence.choices.find(([label]) => label === routeName)?.[1]
    : normalizeRouteEstimate(approval.routeEstimate);
  if (!estimate) throw invalid();
  return buildFleetFlowTripApprovalSummary({
    agentReport: reviewAnswer, approverComments: '',
    route: { routeId, routeName: routeId === 'primary' ? 'Primary route' : `Alternative ${routeId.at(-1)}`, ...estimate },
    trip: evidence, tripRouting: evidence,
    provenance: {
      source: evidence.choices ? 'FleetFlow Route Advisor' : 'FleetFlow Trip Status Agent',
      revision: evidence.revision, reportHash: evidence.reportHash,
    },
  });
}
