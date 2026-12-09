import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { approvalReportFromEvidence, approvalRouteChoices, issueApprovalEvidence } from '../server/approval-evidence.mjs';
import { createApp } from '../server/dds-gateway.mjs';
import { configureLocalOracle, runWithIdentity } from '../server/end-user-oracle.mjs';
import {
  ROUTING_REVISION_SQL, approveTripRouting, confirmShipmentOrder, deleteTripRoutingRecords,
  holdShipmentOrder, updateTripRoutingDetails, updateTripRoutingRecords,
} from '../server/trip-routing.mjs';

const revision = '20261124200000000000000';
const approvedRevision = '20261124200000000000001';
const agentAnswer = 'The Oracle agent verified the fixture trip.';
const approval = {
  tripRoutingId: 7,
  tripId: 'FF-RND-FIXTURE-1',
  selectedRoute: 'primary',
  approverComments: 'Approved in fixture.',
  tripSummaryMarkdown: '# Original review',
  expectedRevision: revision,
};

function sqlError(code) { return Object.assign(new Error(code), { code }); }

function asOperator(operation) {
  return runWithIdentity({ endUserName: 'fixture-operator', expiresAt: Date.now() + 60_000 }, operation);
}

function approvalOracle({ receiptAvailable = true, receiptWriteError } = {}) {
  const state = {
    trip: { trip_routing_id: approval.tripRoutingId, trip_id: approval.tripId, status: 'NEW', routing_revision: revision },
    markdown: undefined,
    receipt: undefined,
    commits: 0,
    rollbacks: 0,
  };
  const connect = () => configureLocalOracle(async () => ({
    async getConnection() {
      let pending;
      return {
        get transactionInProgress() { return pending !== undefined; },
        async execute(sql, binds) {
          if (sql.startsWith('SELECT r.trip_id, r.source_location')) {
            return { rows: [{ ...state.trip, equipment_name: 'Fixture trailer', equipment_quantity: 1 }] };
          }
          if (sql.includes('ALL_PROCEDURES')) {
            return { rows: Object.values(binds).slice(1).map(routine => ({ routine, rights: 'CURRENT_USER', status: 'VALID' })) };
          }
          if (sql.includes('fleetflow_trip_status_agent_run')) return { rows: [{ agent_markdown: agentAnswer }] };
          if (sql.includes('ff_enqueue_own_vector')) return {};
          if (sql.startsWith('SELECT receipt.request_hash')) {
            assert.match(sql, /receipt\.operator_name =/);
            assert.match(sql, /customer\.route_customer_id = routing\.route_customer_id/);
            if (!receiptAvailable) throw sqlError('ORA-00942');
            return { rows: state.receipt?.key === binds.receiptKey ? [state.receipt] : [] };
          }
          if (sql.includes('UPDATE fleetflowuser.ff_trip_routing')) {
            assert.match(sql, /NVL\(status, 'NEW'\) IN \('NEW', 'RECOMMENDED'\)/);
            assert.match(sql, /= :expectedRevision/);
            assert.match(sql, /customer\.route_customer_id = routing\.route_customer_id/);
            if (state.trip.status !== 'NEW' || state.trip.routing_revision !== binds.expectedRevision) throw sqlError('ORA-20089');
            pending = { trip: { ...state.trip, status: 'APPROVED', routing_revision: approvedRevision } };
            return {};
          }
          if (sql.includes('MERGE INTO fleetflowuser.ff_trip_summary')) {
            pending.markdown = binds.markdown.val;
            return {};
          }
          if (sql.includes('INSERT INTO fleetflowuser.ff_trip_approval_receipt')) {
            if (receiptWriteError) throw sqlError(receiptWriteError);
            pending.receipt = { key: binds.receiptKey, request_hash: binds.requestHash, result_json: binds.resultJson.val };
            return {};
          }
          assert.match(sql, /^SELECT trip_routing_id, trip_id/);
          return { rows: [pending.trip] };
        },
        async commit() { Object.assign(state, pending); state.commits++; pending = undefined; },
        async rollback() { state.rollbacks++; pending = undefined; },
        async close() {},
      };
    },
  }));
  connect();
  return { state, connect };
}

test('shipment writes reject missing revisions before borrowing Oracle connections', async () => {
  let oracleCalls = 0;
  configureLocalOracle(async () => { oracleCalls++; throw new Error('Unexpected Oracle call.'); });
  await asOperator(async () => {
    const writes = [
      () => approveTripRouting({ ...approval, expectedRevision: undefined }, {}),
      () => updateTripRoutingDetails({ tripRoutingId: 7, source: 'Alpha', destination: 'Beta', routeCustomerId: 1, routeDriverId: 2, equipmentId: 3, equipmentQuantity: 1 }, {}),
      () => confirmShipmentOrder(7, {}),
      () => holdShipmentOrder(7, {}),
      () => updateTripRoutingRecords({ tripRoutingIds: [7, 8], changes: { status: 'RECOMMENDED' }, expectedRevisions: { 7: revision } }, {}),
      () => deleteTripRoutingRecords([7], {}),
    ];
    for (const write of writes) await assert.rejects(write, { statusCode: 400, code: 'TRIP_ROUTING_INVALID_INPUT' });
  });
  assert.equal(oracleCalls, 0);
  assert.match(ROUTING_REVISION_SQL, /'0{23}'/);
});

test('auto mode saves a receipt with the approval and replays it on a new connection', async () => {
  const { state, connect } = approvalOracle();
  const approved = await asOperator(() => approveTripRouting(approval, {}));
  assert.equal(approved.status, 'APPROVED');
  assert.match(state.markdown, /Original review/);
  assert.ok(state.receipt);
  assert.equal(state.commits, 1);

  state.trip = { ...state.trip, status: 'CONFIRMED' };
  connect();
  const replay = await asOperator(() => approveTripRouting(approval, {}));
  assert.deepEqual(replay, { ...JSON.parse(JSON.stringify(approved)), replayed: true });
  assert.equal(state.trip.status, 'CONFIRMED');
  assert.equal(state.commits, 1);
  await assert.rejects(asOperator(() => approveTripRouting({ ...approval, selectedRoute: 'alternative-1' }, {})), { statusCode: 409, code: 'TRIP_APPROVAL_RECEIPT_CONFLICT' });
});

test('legacy schema compatibility preserves approval and strict mode requires a receipt table', async () => {
  const { state } = approvalOracle({ receiptAvailable: false });
  await assert.rejects(asOperator(() => approveTripRouting(approval, { FLEETFLOW_DURABLE_APPROVAL_RECEIPTS: 'true' })));
  assert.equal(state.commits, 0);
  await assert.rejects(asOperator(() => approveTripRouting({ ...approval, expectedRevision: approvedRevision }, {})), { statusCode: 409 });
  assert.equal(state.commits, 0);
  await asOperator(() => approveTripRouting(approval, {}));
  assert.equal(state.commits, 1);
  assert.equal(state.trip.status, 'APPROVED');
  assert.match(state.markdown, /Original review/);
});

test('a failed receipt insert rolls back the route approval and its report', async () => {
  const { state } = approvalOracle({ receiptWriteError: 'ORA-01031' });
  await assert.rejects(asOperator(() => approveTripRouting(approval, {})));
  assert.equal(state.rollbacks, 1);
  assert.equal(state.commits, 0);
  assert.equal(state.trip.status, 'NEW');
  assert.equal(state.markdown, undefined);
});

test('HTTP approval requires the generated report and persists it once under the reviewed trip revision', async t => {
  const audit = t.mock.method(console, 'info', () => {});
  const { state } = approvalOracle();
  const app = createApp({
    sessionSecret: 'fixture approval signing secret only', usesLocalDirectAuthentication: true,
    selectAiTeamsEnabled: true,
    localEndUsers: ['fixture-operator', 'fixture-other'],
  }, async () => 'fixture-pool');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, body, cookie) => fetch(origin + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  async function login(username) {
    const response = await request('/auth/local/login', { username, password: 'fixture' });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const cookie = await login('fixture-operator');
  const otherCookie = await login('fixture-other');
  const reviewResponse = await request('/api/ai-agent/fleet-flow/trip-status', { tripId: approval.tripId }, cookie);
  assert.equal(reviewResponse.status, 200);
  const review = await reviewResponse.json();
  assert.equal(review.answer, agentAnswer);
  assert.deepEqual(review.approvalTrip, { tripId: approval.tripId, tripRoutingId: approval.tripRoutingId, revision });

  const path = `/api/shipping/route-selected/${approval.tripRoutingId}/ai-agent-approval`;
  const payload = {
    ...approval, reviewAnswer: review.answer, approvalProof: review.approvalProof,
    routeEstimate: { distanceKm: 24, barrierCount: 1 },
  };
  assert.equal((await request(path, approval, cookie)).status, 400);
  assert.equal((await request(path, { ...payload, reviewAnswer: 'A different report.' }, cookie)).status, 409);
  assert.equal((await request(path, { ...payload, expectedRevision: approvedRevision }, cookie)).status, 409);
  assert.equal((await request(path, { ...payload, tripId: 'FF-RND-FIXTURE-2' }, cookie)).status, 409);
  assert.equal((await request(path, payload, otherCookie)).status, 409);
  assert.equal(state.commits, 0);

  const accepted = await request(path, payload, cookie);
  assert.equal(accepted.status, 200);
  const result = await accepted.json();
  assert.equal(result.tripRouting.status, 'APPROVED');
  assert.equal(result.correlationId, accepted.headers.get('x-correlation-id'));
  const approvalEvents = audit.mock.calls.map(call => JSON.parse(call.arguments[0]));
  assert.deepEqual(approvalEvents.map(event => event.event), ['approval.receipt', 'approval.vector_queue']);
  for (const event of approvalEvents) {
    assert.equal(event.correlationId, result.correlationId);
    assert.equal(event.decisionId, `DEC-${approval.tripRoutingId}`);
    assert.match(event.actorId, /^[a-f0-9]{32}$/);
    assert.doesNotMatch(JSON.stringify(event), /fixture-operator/);
  }
  assert.match(state.markdown, /The Oracle agent verified the fixture trip\./);
  assert.match(state.markdown, /Generated text SHA-256:\*\* [0-9a-f]{64}/);
  assert.match(state.markdown, /24\.0 km/);
  assert.match(state.markdown, /Approved in fixture\./);
  assert.doesNotMatch(state.markdown, /Original review/);
  const replay = await request(path, payload, cookie);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).tripRouting.replayed, true);
  assert.equal(state.commits, 1);
});

test('route advisor approval uses the route choices bound to the review', () => {
  const secret = 'fixture approval signing secret only';
  const subject = 'fixture-operator';
  const choices = approvalRouteChoices([
    { routeId: 'primary', distanceKm: 42, barrierCount: 1 },
  ]);
  const { approvalProof } = issueApprovalEvidence(secret, subject, { ...approval, revision }, agentAnswer, choices);
  const payload = { ...approval, approvalProof, reviewAnswer: agentAnswer, routeEstimate: { distanceKm: 1, barrierCount: 0 } };
  assert.match(approvalReportFromEvidence(secret, subject, payload), /42\.0 km/);
  assert.throws(() => approvalReportFromEvidence(secret, subject, { ...payload, selectedRoute: 'alternative-1' }), {
    statusCode: 409, code: 'APPROVAL_REVIEW_MISMATCH',
  });
});
