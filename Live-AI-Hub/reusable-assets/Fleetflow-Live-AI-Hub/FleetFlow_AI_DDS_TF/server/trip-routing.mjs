import oracledb from 'oracledb';
import { createHash, randomUUID } from 'node:crypto';
import { CrmSourceError, runOracleSql, runOracleTransaction } from './crm.mjs';

const MAX_RECOMMENDATION_LENGTH = 30_000;
const MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH = 60_000;
const MAX_FLEET_KNOWLEDGE_QUESTION_LENGTH = 1_000;
const FLEET_RAG_PROFILE = 'fleetflow_fleet_knowledge_profile';
const ROUTE_LABELS = Object.freeze({
  primary: 'PRIMARY',
  'alternative-1': 'ALTERNATIVE 1',
  'alternative-2': 'ALTERNATIVE 2',
});
const ROUTING_STATUSES = Object.freeze(['NEW', 'RECOMMENDED', 'APPROVED']);
const DRAFT_STATUS = "NVL(status, 'NEW') IN ('NEW', 'RECOMMENDED')";
export const ROUTING_REVISION_SQL = "NVL(TO_CHAR(recommendation_updated_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSFF9'), '00000000000000000000000')";
const DDS_ACTOR = `LOWER(TRIM(BOTH '"' FROM CAST(ORA_END_USER_CONTEXT.username AS VARCHAR2(128))))`;
const CURRENT_CUSTOMER_SCOPE = `EXISTS (
  SELECT 1 FROM fleetflowuser.ff_route_customers customer
   WHERE customer.route_customer_id = routing.route_customer_id
     AND LOWER(customer.operator_name) = ${DDS_ACTOR}
)`;
const MATCH_ROUTING_REVISION = `${ROUTING_REVISION_SQL} = :expectedRevision`;

function expectedRoutingRevision(value) {
  if (typeof value !== 'string' || !/^\d{23}$/.test(value)) {
    throw new TripRoutingError('A valid Trip Routing revision is required. Refresh the list and try again.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  }
  return value;
}

function bulkSelection(ids, revisions) {
  if (!revisions || typeof revisions !== 'object' || Array.isArray(revisions) || ids.some(id => !Object.hasOwn(revisions, id))) {
    throw new TripRoutingError('A Trip Routing revision is required for each selected record.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  }
  return clob(JSON.stringify(ids.map(id => ({ id, revision: expectedRoutingRevision(revisions[id]) }))));
}

const BULK_TABLE = `JSON_TABLE(:selectedRows, '$[*]' COLUMNS (
  routing_id NUMBER PATH '$.id', expected_revision VARCHAR2(23) PATH '$.revision'
)) selection`;
const BULK_IDS = `trip_routing_id IN (SELECT routing_id FROM ${BULK_TABLE})`;
const BULK_ELIGIBLE_ROWS = `EXISTS (SELECT 1 FROM ${BULK_TABLE}
  WHERE selection.routing_id = routing.trip_routing_id
    AND selection.expected_revision = ${ROUTING_REVISION_SQL})`;

function routingConflict() {
  return new TripRoutingError('The trip has changed or is no longer eligible for this action. Refresh the list and try again.', { code: 'TRIP_ROUTING_CONFLICT', statusCode: 409 });
}

function approvalReceiptConflict() {
  return new TripRoutingError('This approval receipt is already associated with a different decision.', { code: 'TRIP_APPROVAL_RECEIPT_CONFLICT', statusCode: 409 });
}

function hash(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function approvalReceipt(operation, key, payload) {
  if (typeof key !== 'string' || !key.trim() || key.length > 200) {
    throw new TripRoutingError('An approval idempotency key between 1 and 200 characters is required.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  }
  return { key: hash([operation, key]), payloadHash: hash(payload) };
}

let warnedMissingReceiptTable = false;

function approvalReceiptMode(env) {
  const value = String(env.FLEETFLOW_DURABLE_APPROVAL_RECEIPTS ?? 'auto').trim().toLowerCase();
  if (['true', '1', 'yes'].includes(value)) return 'required';
  if (['false', '0', 'no'].includes(value)) return 'disabled';
  if (value === 'auto' || value === '') return 'auto';
  throw new TripRoutingError('FleetFlow approval receipt configuration is invalid.');
}

function receiptTableUnavailable(error) {
  return error.code === 'ORA-00942' || (error instanceof CrmSourceError && /\bORA-00942\b/.test(error.message));
}

function selectApprovalReceipt(receipt) {
  return {
    sql: `SELECT receipt.request_hash, receipt.result_json
       FROM fleetflowuser.ff_trip_approval_receipt receipt
       JOIN fleetflowuser.ff_trip_routing routing ON routing.trip_routing_id = receipt.trip_routing_id
      WHERE receipt.receipt_key = :receiptKey AND receipt.operator_name = ${DDS_ACTOR}
        AND ${CURRENT_CUSTOMER_SCOPE}`,
    binds: { receiptKey: receipt.key },
  };
}

function unpackApprovalReceipt(row, receipt) {
  if (row.request_hash !== receipt.payloadHash) return { conflict: true };
  return { trip: { ...JSON.parse(row.result_json), replayed: true } };
}

const ROUTE_CUSTOMER_OPERATORS = Object.freeze(['operator1@mail.com', 'operator2@mail.com']);
export const CONTROL_TOWER_DISPATCH_STATUS = 'NEW';
export const TRIP_ROUTING_PAGE_FILTERS = Object.freeze({
  routeSelected: DRAFT_STATUS,
  shipmentOrders: "status IN ('APPROVED', 'CONFIRMED', 'HOLD')",
});
const BULK_RECORD_LIMIT = 100;
const FLEET_TRIP_ID_PATTERN = /\bFF-RND-[A-Za-z0-9]+-[A-Za-z0-9]+\b/i;

export class TripRoutingError extends Error {
  constructor(message, { code = 'TRIP_ROUTING_UNAVAILABLE', statusCode = 503 } = {}) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function text(value, label, { maxLength = 200, multiline = false, required = true } = {}) {
  const normalized = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  const forbidden = multiline ? /\u0000/ : /[\r\n\u0000]/;
  if ((required && !normalized) || normalized.length > maxLength || forbidden.test(normalized)) {
    throw new TripRoutingError(`FleetFlow received an invalid ${label}.`, { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  }
  return normalized;
}

function tripId(value) {
  const normalized = text(value, 'trip identifier', { maxLength: 64 });
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(normalized)) throw new TripRoutingError('FleetFlow received an invalid trip identifier.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return normalized;
}

function routeCustomerOperator(value) {
  const operator = text(value, 'customer operator name', { maxLength: 40 }).toLowerCase();
  if (!ROUTE_CUSTOMER_OPERATORS.includes(operator)) {
    throw new TripRoutingError('Choose operator1@mail.com or operator2@mail.com.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  }
  return operator;
}

function requestedFleetTripId(question) {
  const match = String(question).match(FLEET_TRIP_ID_PATTERN);
  return match ? tripId(match[0]) : undefined;
}

export function requestedFleetRoutingId(question) {
  // Fleet Knowledge presents Trip Routing identifiers as #<number>, so accept
  // that same syntax as well as a plainly written "trip 112" request. This
  // keeps exact-trip questions from falling back to a neighbouring semantic
  // result.
  const match = String(question).match(/(?:^|\s)(?:trip\s+(?:#\s*)?|#\s*)(\d{1,15})\b/i);
  return match ? positiveInteger(match[1], 'Trip Routing identifier') : undefined;
}

function clob(value) { return { type: oracledb.CLOB, val: value }; }

function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

export function replaceKnowledgeTripIdsWithRoutingNumbers(answer, sources) {
  return sources.reduce((updatedAnswer, source) => updatedAnswer.replace(new RegExp(`\\b${escapeRegExp(source.tripId)}\\b`, 'gi'), `#${source.tripRoutingId}`), answer);
}

function embeddingJson(value, label) {
  if (!Array.isArray(value) || value.length !== 1_024 || value.some((item) => !Number.isFinite(item))) {
    throw new TripRoutingError(`FleetFlow received an invalid ${label}.`, { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  }
  return JSON.stringify(value);
}

function ensureApproverComments(markdown, comments) {
  const heading = '## Approver comments';
  const existingHeading = markdown.lastIndexOf(heading);
  const report = existingHeading >= 0 ? markdown.slice(0, existingHeading).trimEnd() : markdown.trimEnd();
  return `${report}\n\n${heading}\n${comments.split('\n').map(line => `> ${line}`).join('\n')}`;
}

export function stripDdsAgentAttribution(markdown) {
  const existingSection = /\n*## Authorized fleet agent - Deep Data Security[\s\S]*?(?=\n## |\s*$)/gi;
  return String(markdown).replace(existingSection, '').replace(/\n{3,}/g, '\n\n').trim();
}

function routingRecord(rows) {
  const record = rows[0];
  if (!record) throw new TripRoutingError('FleetFlow could not verify the Trip Routing record after saving it.', { code: 'TRIP_ROUTING_RESPONSE_INVALID', statusCode: 502 });
  return {
    tripRoutingId: Number(record.trip_routing_id),
    tripId: String(record.trip_id),
    source: String(record.source_location),
    destination: String(record.destination),
    routeCustomerId: Number(record.route_customer_id),
    customerName: String(record.customer_name),
    operatorName: String(record.operator_name),
    routeDriverId: Number(record.route_driver_id),
    driverName: String(record.driver_name),
    equipmentId: Number(record.equipment_id),
    equipmentName: String(record.equipment_name),
    equipmentTimeSensitive: String(record.equipment_time_sensitive),
    equipmentQuantity: Number(record.equipment_quantity),
    shipmentAt: String(record.shipment_at),
    selectedRoute: record.selected_route ? String(record.selected_route) : undefined,
    approverComments: record.approver_comments ? String(record.approver_comments) : undefined,
    approverComment: record.approver_comment ? String(record.approver_comment) : undefined,
    approvedBy: record.approved_by ? String(record.approved_by) : undefined,
    approvedAt: record.approved_at ? String(record.approved_at) : undefined,
    updatedAt: record.updated_at ? String(record.updated_at) : undefined,
    revision: String(record.routing_revision),
    tripStatus: record.trip_status ? String(record.trip_status) : undefined,
    tripSummaryMarkdown: record.trip_summary_markdown ? stripDdsAgentAttribution(String(record.trip_summary_markdown)) : undefined,
    tripSummaryLlm: record.trip_summary_llm ? stripDdsAgentAttribution(String(record.trip_summary_llm)) : undefined,
    status: String(record.status),
  };
}

function routeCustomerOperatorRecord(record) {
  if (!record) throw new TripRoutingError('FleetFlow could not verify the route customer after saving it.', { code: 'TRIP_ROUTING_RESPONSE_INVALID', statusCode: 502 });
  return {
    routeCustomerId: Number(record.route_customer_id),
    customerName: String(record.customer_name),
    operatorName: String(record.operator_name),
    mutableTripCount: Number(record.mutable_trip_count ?? 0),
    confirmedTripCount: Number(record.confirmed_trip_count ?? 0),
  };
}

function routeCustomerOperatorSelect(whereClause = '') {
  return `SELECT customer.route_customer_id,
       customer.customer_name,
       customer.operator_name,
       (SELECT COUNT(*)
          FROM fleetflowuser.ff_trip_routing routing
         WHERE routing.route_customer_id = customer.route_customer_id
           AND NVL(UPPER(routing.status), 'NEW') <> 'CONFIRMED') AS mutable_trip_count,
       (SELECT COUNT(*)
          FROM fleetflowuser.ff_trip_routing routing
         WHERE routing.route_customer_id = customer.route_customer_id
           AND UPPER(routing.status) = 'CONFIRMED') AS confirmed_trip_count
FROM fleetflowuser.ff_route_customers customer
${whereClause}
ORDER BY LOWER(customer.customer_name), customer.route_customer_id`;
}

const ROUTING_RECORD_COLUMNS = `trip_routing_id, trip_id, source_location, destination, route_customer_id, customer_name, operator_name, route_driver_id, driver_name, equipment_id, equipment_name, equipment_time_sensitive, equipment_quantity,
TO_CHAR(shipment_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"') AS shipment_at, selected_route, approver_comments, approver_comment, approved_by,
TO_CHAR(approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS approved_at,
TO_CHAR(recommendation_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at, ${ROUTING_REVISION_SQL} AS routing_revision, trip_status, status`;

function selectRoutingRecordSql(tripId) {
  return { sql: `SELECT ${ROUTING_RECORD_COLUMNS}
    FROM fleetflowuser.ff_trip_routing WHERE trip_id = :tripId`, binds: { tripId } };
}

function selectRoutingRecordByIdSql(routingId) {
  return { sql: `SELECT ${ROUTING_RECORD_COLUMNS}
    FROM fleetflowuser.ff_trip_routing WHERE trip_routing_id = :routingId`, binds: { routingId } };
}

function mapOracleError(error, action) {
  if (error instanceof TripRoutingError) return error;
  if (error instanceof CrmSourceError) {
    if (/\bORA-20089\b/.test(error.message)) return routingConflict();
    const diagnostic = String(error.message || '').match(/(?:ORA-|SP2-)\d{4,6}/i)?.[0];
    return new TripRoutingError(`FleetFlow could not ${action} in the Oracle Trip Routing table.${diagnostic ? ` ${diagnostic}` : ''}`, {
      code: error.code.replace(/^(?:CRM_|ORACLE_)/, 'TRIP_ROUTING_'),
      statusCode: error.statusCode,
    });
  }
  return new TripRoutingError(`FleetFlow could not ${action} in the Oracle Trip Routing table.`, { code: 'TRIP_ROUTING_UNAVAILABLE' });
}

export function routeLabel(route) {
  const normalized = String(route ?? '').trim().toLowerCase().replace(/\s+route$/, '').replace(/\s+/g, '-');
  const label = ROUTE_LABELS[normalized];
  if (!label) throw new TripRoutingError('FleetFlow received an invalid selected route.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return label;
}

export async function getTripRoutingRecommendationRevision(rawTripId, { allowCreate = false } = {}, env = process.env) {
  const id = tripId(rawTripId);
  try {
    const [record] = await runOracleSql({
      sql: `SELECT ${ROUTING_REVISION_SQL} AS routing_revision
        FROM fleetflowuser.ff_trip_routing routing
       WHERE trip_id = :tripId AND ${DRAFT_STATUS} AND ${CURRENT_CUSTOMER_SCOPE}`,
      binds: { tripId: id },
    }, env);
    if (!record && !allowCreate) throw routingConflict();
    return record?.routing_revision;
  } catch (error) {
    throw mapOracleError(error, 'read the route recommendation revision');
  }
}

export async function saveTripRoutingRecommendation({ tripId: rawTripId, source, destination, recommendationMarkdown, expectedRevision }, env = process.env) {
  const id = tripId(rawTripId);
  const sourceLocation = text(source, 'source location');
  const destinationLocation = text(destination, 'destination location');
  const recommendation = text(recommendationMarkdown, 'AI recommendation', { maxLength: MAX_RECOMMENDATION_LENGTH, multiline: true });
  const revision = expectedRevision === undefined ? null : expectedRoutingRevision(expectedRevision);
  const query = [
    { sql: `DECLARE
  v_exists number;
  v_customer_id fleetflowuser.ff_route_customers.route_customer_id%TYPE;
  v_customer_name fleetflowuser.ff_route_customers.customer_name%TYPE;
  v_operator_name fleetflowuser.ff_route_customers.operator_name%TYPE;
  v_driver_id fleetflowuser.ff_route_drivers.route_driver_id%TYPE;
  v_driver_name fleetflowuser.ff_route_drivers.driver_name%TYPE;
  v_equipment_id fleetflowuser.ff_equipments.equipment_id%TYPE;
  v_equipment_name fleetflowuser.ff_equipments.equipment_name%TYPE;
  v_time_sensitive fleetflowuser.ff_equipments.time_sensitive%TYPE;
BEGIN
  SELECT COUNT(*) INTO v_exists FROM fleetflowuser.ff_trip_routing WHERE trip_id = :tripId;
  IF v_exists = 0 AND :expectedRevision IS NULL THEN
    SELECT route_customer_id, customer_name, operator_name INTO v_customer_id, v_customer_name, v_operator_name FROM (SELECT route_customer_id, customer_name, operator_name FROM fleetflowuser.ff_route_customers ORDER BY dbms_random.value) WHERE rownum = 1;
    SELECT route_driver_id, driver_name INTO v_driver_id, v_driver_name FROM (SELECT route_driver_id, driver_name FROM fleetflowuser.ff_route_drivers ORDER BY dbms_random.value) WHERE rownum = 1;
    SELECT equipment_id, equipment_name, time_sensitive INTO v_equipment_id, v_equipment_name, v_time_sensitive FROM (SELECT equipment_id, equipment_name, time_sensitive FROM fleetflowuser.ff_equipments ORDER BY dbms_random.value) WHERE rownum = 1;
    INSERT INTO fleetflowuser.ff_trip_routing (trip_id, source_location, destination, route_customer_id, customer_name, operator_name, route_driver_id, driver_name, equipment_id, equipment_name, equipment_time_sensitive, equipment_quantity, shipment_at, ai_recommendation_md, status, recommendation_updated_at)
    VALUES (:tripId, :sourceLocation, :destinationLocation, v_customer_id, v_customer_name, v_operator_name, v_driver_id, v_driver_name, v_equipment_id, v_equipment_name, v_time_sensitive, trunc(dbms_random.value(1, 11)), systimestamp, :recommendation, 'RECOMMENDED', systimestamp);
  ELSE
    UPDATE fleetflowuser.ff_trip_routing routing
    SET ai_recommendation_md = :recommendation, recommendation_updated_at = systimestamp
    WHERE trip_id = :tripId AND ${DRAFT_STATUS} AND ${MATCH_ROUTING_REVISION} AND ${CURRENT_CUSTOMER_SCOPE};
    IF SQL%ROWCOUNT <> 1 THEN raise_application_error(-20089, 'The trip changed or is no longer a draft.'); END IF;
  END IF;
END;`, binds: { tripId: id, sourceLocation, destinationLocation, recommendation: clob(recommendation), expectedRevision: revision } },
    selectRoutingRecordSql(id)
  ];
  try {
    return routingRecord(await runOracleSql(query, env));
  } catch (error) {
    throw mapOracleError(error, 'save the route recommendation');
  }
}

function tripSummaryUpsert(tripId, markdown, embedding) {
  const binds = { tripId, markdown: clob(markdown) };
  if (embedding !== undefined) binds.embedding = clob(embedding);
  const vector = embedding === undefined ? 'NULL' : 'TO_VECTOR(:embedding, 1024, FLOAT32)';
  return {
    sql: `MERGE INTO fleetflowuser.ff_trip_summary target
      USING (SELECT :tripId AS trip_id, :markdown AS markdown FROM dual) source
      ON (target.trip_id = source.trip_id)
      WHEN MATCHED THEN UPDATE SET target.trip_summary_markdown = source.markdown,
        target.trip_summary_llm = source.markdown, target.trip_summary_embedding = ${vector}, target.updated_at = systimestamp
      WHEN NOT MATCHED THEN INSERT (trip_id, trip_summary_markdown, trip_summary_llm, trip_summary_embedding)
        VALUES (source.trip_id, source.markdown, source.markdown, ${vector})`,
    binds,
  };
}

export async function approveTripRouting({ tripRoutingId, tripId: rawTripId, selectedRoute, approverComments, aiAgentReviewMarkdown, tripSummaryMarkdown, tripSummaryEmbedding, expectedRevision, idempotencyKey, operation = 'trip-approval', receiptContext }, env = process.env) {
  const id = tripId(rawTripId);
  const routingId = Number(tripRoutingId);
  if (!Number.isSafeInteger(routingId) || routingId < 1) throw new TripRoutingError('FleetFlow received an invalid Trip Routing identifier.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  const route = routeLabel(selectedRoute);
  const revision = expectedRoutingRevision(expectedRevision);
  const comments = text(approverComments || 'Approved in FleetFlow.', 'approver comments', { maxLength: 4_000, multiline: true });
  const rawReviewSummary = tripSummaryMarkdown ?? aiAgentReviewMarkdown;
  const reviewSummary = rawReviewSummary === undefined ? undefined : text(ensureApproverComments(stripDdsAgentAttribution(text(rawReviewSummary, 'AI Agent Review trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true })), comments), 'AI Agent Review trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true });
  const reviewEmbedding = tripSummaryEmbedding === undefined ? undefined : embeddingJson(tripSummaryEmbedding, 'AI Agent Review embedding');
  const query = [
    { sql: `DECLARE
  v_rows number;
BEGIN
  UPDATE fleetflowuser.ff_trip_routing routing
  SET selected_route = :route, approver_comments = :comments, approver_comment = :comments, trip_status = :route, approved_by = TRIM(BOTH '"' FROM CAST(ORA_END_USER_CONTEXT.username AS VARCHAR2(128))), approved_at = systimestamp, dds_agent_id = NULL, dds_agent_name = NULL, dds_agent_username = NULL, dds_agent_selected_at = NULL, status = 'APPROVED', recommendation_updated_at = systimestamp
  WHERE trip_routing_id = :routingId AND trip_id = :tripId AND ${DRAFT_STATUS}
    AND ${MATCH_ROUTING_REVISION} AND ${CURRENT_CUSTOMER_SCOPE};
  v_rows := sql%rowcount;
  IF v_rows <> 1 THEN raise_application_error(-20089, 'The trip changed or cannot be approved.'); END IF;
END;`, binds: { route, tripId: id, routingId, comments: clob(comments), expectedRevision: revision } },
    ...(reviewSummary === undefined ? [] : [tripSummaryUpsert(id, reviewSummary, reviewEmbedding)]),
    selectRoutingRecordByIdSql(routingId)
  ];
  const receiptMode = approvalReceiptMode(env);
  const receipt = approvalReceipt(operation, idempotencyKey ?? String(routingId), [routingId, id, route, comments, reviewSummary, reviewEmbedding, revision, receiptContext]);
  const persistApproval = async execute => {
    const trip = routingRecord(await execute(query));
    if (trip.tripRoutingId !== routingId || trip.tripId !== id || trip.status !== 'APPROVED') {
      throw new TripRoutingError('FleetFlow could not verify the approved shipment.', { code: 'TRIP_ROUTING_RESPONSE_INVALID', statusCode: 502 });
    }
    return trip;
  };
  let receiptAvailable = false;
  try {
    if (receiptMode === 'disabled') return await runOracleTransaction(persistApproval, env);
    const outcome = await runOracleTransaction(async execute => {
      let previous;
      try {
        [previous] = await execute(selectApprovalReceipt(receipt));
        receiptAvailable = true;
      } catch (error) {
        if (receiptMode !== 'auto' || !receiptTableUnavailable(error)) throw error;
        if (!warnedMissingReceiptTable) {
          warnedMissingReceiptTable = true;
          console.warn(JSON.stringify({ event: 'approval.receipt_unavailable', code: 'APPROVAL_RECEIPT_SCHEMA_UNAVAILABLE' }));
        }
        return { trip: await persistApproval(execute) };
      }
      if (previous) return unpackApprovalReceipt(previous, receipt);
      const trip = await persistApproval(execute);
      await execute({
        sql: `INSERT INTO fleetflowuser.ff_trip_approval_receipt
                (operator_name, receipt_key, request_hash, trip_routing_id, result_json)
              VALUES (${DDS_ACTOR}, :receiptKey, :requestHash, :routingId, :resultJson)`,
        binds: { receiptKey: receipt.key, requestHash: receipt.payloadHash, routingId, resultJson: clob(JSON.stringify(trip)) },
      });
      return { trip };
    }, env);
    if (outcome.conflict) throw approvalReceiptConflict();
    return outcome.trip;
  } catch (error) {
    // A concurrent request may have committed the receipt while this request waited.
    if (receiptAvailable && /\bORA-(?:00001|20089)\b/.test(error.message)) {
      const [previous] = await runOracleSql(selectApprovalReceipt(receipt), env);
      if (previous) {
        const outcome = unpackApprovalReceipt(previous, receipt);
        if (outcome.conflict) throw approvalReceiptConflict();
        return outcome.trip;
      }
    }
    throw mapOracleError(error, 'record the approved route');
  }
}

export async function saveTripSummaryMarkdown({ tripId: rawTripId, approverComments, aiAgentReviewMarkdown, tripSummaryMarkdown }, env = process.env) {
  const id = tripId(rawTripId);
  const comments = text(approverComments || 'Approved in FleetFlow.', 'approver comments', { maxLength: 4_000, multiline: true });
  const rawReviewSummary = tripSummaryMarkdown ?? aiAgentReviewMarkdown;
  const reportMarkdown = stripDdsAgentAttribution(text(rawReviewSummary, 'AI Agent Review trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true }));
  try {
    const reviewSummary = text(ensureApproverComments(reportMarkdown, comments), 'AI Agent Review trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true });
    const rows = await runOracleSql([
      tripSummaryUpsert(id, reviewSummary),
      { sql: `SELECT trip_id, trip_summary_markdown
FROM fleetflowuser.ff_trip_summary
WHERE trip_id = :tripId`, binds: { tripId: id } },
    ], env);
    const record = rows[0];
    if (!record?.trip_id || !record?.trip_summary_markdown) throw new TripRoutingError('FleetFlow could not verify the complete route Markdown after saving it.', { code: 'TRIP_SUMMARY_RESPONSE_INVALID', statusCode: 502 });
    return {
      tripId: tripId(record.trip_id),
      markdown: stripDdsAgentAttribution(text(record.trip_summary_markdown, 'AI Agent Review trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true })),
    };
  } catch (error) {
    throw mapOracleError(error, 'save the complete route Markdown');
  }
}

export async function getCommittedApprovalAudit(decisionId, env = process.env) {
  const match = /^DEC-(\d{1,15})$/.exec(decisionId);
  const receiptMode = approvalReceiptMode(env);
  if (!match || receiptMode === 'disabled') return [];
  try {
    const rows = await runOracleSql({
      sql: `SELECT receipt.trip_routing_id,
                 TO_CHAR(receipt.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"') AS recorded_at
          FROM fleetflowuser.ff_trip_approval_receipt receipt
          JOIN fleetflowuser.ff_trip_routing routing ON routing.trip_routing_id = receipt.trip_routing_id
          WHERE receipt.trip_routing_id = :tripRoutingId AND receipt.operator_name = ${DDS_ACTOR}
            AND ${CURRENT_CUSTOMER_SCOPE}
          ORDER BY receipt.created_at DESC
          FETCH FIRST 20 ROWS ONLY`,
      binds: { tripRoutingId: Number(match[1]) },
    }, env);
    return rows.map(row => ({ eventType: 'APPROVAL_COMMITTED', tripRoutingId: row.trip_routing_id, at: row.recorded_at }));
  } catch (error) {
    if (receiptMode === 'auto' && receiptTableUnavailable(error)) return [];
    throw error;
  }
}

export async function enqueueTripSummaryVectorIndex(rawTripId, env = process.env, background = false) {
  const id = tripId(rawTripId);
  try {
    const procedure = background ? 'fleetflowuser.enqueue_report_vector' : 'fleetflowuser.ff_enqueue_own_vector';
    await runOracleSql({ sql: `BEGIN ${procedure}(:tripId); END;`, binds: { tripId: id } }, env);
    return { tripId: id, embeddingStatus: 'PENDING' };
  } catch (error) {
    throw mapOracleError(error, 'queue asynchronous route-report vector indexing');
  }
}

export async function getTripSummaryMarkdown(tripRoutingId, env = process.env) {
  const routingId = positiveInteger(tripRoutingId, 'Trip Routing identifier');
  try {
    const rows = await runOracleSql(`SELECT routing.trip_id, summary.trip_summary_markdown, summary.trip_summary_llm
FROM fleetflowuser.ff_trip_routing routing
JOIN fleetflowuser.ff_trip_summary summary ON summary.trip_id = routing.trip_id
WHERE routing.trip_routing_id = :routingId`, env, { binds: { routingId } });
    const record = rows[0];
    if (!record?.trip_id || !record?.trip_summary_markdown) throw new TripRoutingError('No AI Agent Review summary is available for this Trip Routing record.', { code: 'TRIP_SUMMARY_NOT_FOUND', statusCode: 404 });
    return {
      tripId: tripId(record.trip_id),
      markdown: stripDdsAgentAttribution(text(record.trip_summary_markdown, 'AI Agent Review trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true })),
      formattedMarkdown: record.trip_summary_llm ? stripDdsAgentAttribution(text(record.trip_summary_llm, 'saved AI Agent Review approval summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true })) : undefined,
    };
  } catch (error) {
    throw mapOracleError(error, 'load the AI Agent Review trip summary');
  }
}

export async function getTripSummaryMarkdownByTripId(rawTripId, env = process.env) {
  const id = tripId(rawTripId);
  try {
    const rows = await runOracleSql(`SELECT routing.trip_routing_id, routing.trip_id, summary.trip_summary_markdown, summary.trip_summary_llm
FROM fleetflowuser.ff_trip_routing routing
JOIN fleetflowuser.ff_trip_summary summary ON summary.trip_id = routing.trip_id
WHERE routing.trip_id = :tripId`, env, { binds: { tripId: id } });
    const record = rows[0];
    if (!record?.trip_routing_id || !record?.trip_id || !record?.trip_summary_markdown) throw new TripRoutingError('No AI Agent Review summary is available for this Fleet Knowledge evidence trip.', { code: 'TRIP_SUMMARY_NOT_FOUND', statusCode: 404 });
    return {
      tripRoutingId: positiveInteger(record.trip_routing_id, 'Trip Routing identifier'),
      tripId: tripId(record.trip_id),
      markdown: stripDdsAgentAttribution(text(record.trip_summary_markdown, 'AI Agent Review trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true })),
      formattedMarkdown: record.trip_summary_llm ? stripDdsAgentAttribution(text(record.trip_summary_llm, 'saved AI Agent Review approval summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true })) : undefined,
    };
  } catch (error) {
    throw mapOracleError(error, 'load the Fleet Knowledge evidence Markdown');
  }
}

export async function saveTripSummaryLlm(rawTripId, rawReportMarkdown, env = process.env) {
  const id = tripId(rawTripId);
  const reportMarkdown = stripDdsAgentAttribution(text(rawReportMarkdown, 'Grok trip approval report', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true }));
  try {
    const rows = await runOracleSql([
      { sql: `UPDATE fleetflowuser.ff_trip_summary
SET trip_summary_llm = COALESCE(trip_summary_llm, :markdown),
    updated_at = systimestamp
WHERE trip_id = :tripId`, binds: { markdown: clob(reportMarkdown), tripId: id } },
      { sql: `SELECT trip_summary_llm
FROM fleetflowuser.ff_trip_summary
WHERE trip_id = :tripId`, binds: { tripId: id } },
    ], env);
    const record = rows[0];
    if (!record?.trip_summary_llm) throw new TripRoutingError('No AI Agent Review summary is available for this Trip Routing record.', { code: 'TRIP_SUMMARY_NOT_FOUND', statusCode: 404 });
    return text(record.trip_summary_llm, 'saved Grok trip approval report', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true });
  } catch (error) {
    throw mapOracleError(error, 'save the Grok trip approval report');
  }
}

export async function askFleetKnowledge(rawQuestion, queryEmbedding, env = process.env) {
  const question = text(rawQuestion, 'fleet knowledge question', { maxLength: MAX_FLEET_KNOWLEDGE_QUESTION_LENGTH });
  const serializedEmbedding = embeddingJson(queryEmbedding, 'fleet knowledge query embedding');
  const exactTripId = requestedFleetTripId(question);
  const exactRoutingId = requestedFleetRoutingId(question);
  const exactBinds = exactTripId ? { tripId: exactTripId } : { routingId: exactRoutingId };
  const exactFilter = exactTripId
    ? 'UPPER(summary.trip_id) = UPPER(:tripId)'
    : exactRoutingId
      ? 'routing.trip_routing_id = :routingId'
      : '';
  try {
    const exactRows = exactFilter ? await runOracleSql(`SELECT routing.trip_routing_id,
       summary.trip_id,
       summary.trip_summary_markdown,
       1 AS relevance
FROM fleetflowuser.ff_trip_summary summary
JOIN fleetflowuser.ff_trip_routing routing ON routing.trip_id = summary.trip_id
WHERE ${exactFilter}
  AND summary.trip_summary_markdown IS NOT NULL`, env, { binds: exactBinds }) : [];
    // A direct Trip Routing or FleetFlow trip reference must never be answered
    // from a neighbouring semantic result. It is resolved from its saved
    // Markdown (or the routing record below) without requiring a vector.
    const rows = exactFilter ? [] : await runOracleSql(`WITH query_embedding AS (
  SELECT TO_VECTOR(:embedding, 1024, FLOAT32) AS embedding
  FROM dual
)
SELECT routing.trip_routing_id,
       summary.trip_id,
       summary.trip_summary_markdown,
       ROUND(1 - VECTOR_DISTANCE(summary.trip_summary_embedding, query_embedding.embedding, COSINE), 4) AS relevance
FROM fleetflowuser.ff_trip_summary summary
JOIN fleetflowuser.ff_trip_routing routing ON routing.trip_id = summary.trip_id
CROSS JOIN query_embedding
WHERE summary.trip_summary_embedding IS NOT NULL
ORDER BY VECTOR_DISTANCE(summary.trip_summary_embedding, query_embedding.embedding, COSINE)
FETCH APPROX FIRST 3 ROWS ONLY`, env, { binds: { embedding: clob(serializedEmbedding) } });
    const sources = [...exactRows, ...rows].map((record) => ({
      tripId: tripId(record.trip_id),
      tripRoutingId: positiveInteger(record.trip_routing_id, 'Trip Routing identifier'),
      relevance: Number(record.relevance ?? 0),
      markdown: stripDdsAgentAttribution(text(record.trip_summary_markdown, 'stored trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true })),
    }));
    if (!exactRows.length && exactFilter) {
      const routingRows = await runOracleSql(`SELECT trip_routing_id,
       trip_id,
       source_location,
       destination,
       customer_name,
       driver_name,
       equipment_name,
       equipment_quantity,
       status,
       selected_route,
       approver_comments,
       ai_recommendation_md
FROM fleetflowuser.ff_trip_routing
WHERE ${exactTripId ? 'UPPER(trip_id) = UPPER(:tripId)' : 'trip_routing_id = :routingId'}`, env, { binds: exactBinds });
      routingRows.forEach((record) => {
        const routingTripId = tripId(record.trip_id);
        const routingDetails = [
          '# Trip Routing record',
          `- **Trip ID:** ${routingTripId}`,
          `- **Status:** ${String(record.status ?? 'UNKNOWN')}`,
          `- **Origin:** ${String(record.source_location ?? 'Unavailable')}`,
          `- **Destination:** ${String(record.destination ?? 'Unavailable')}`,
          `- **Customer:** ${String(record.customer_name ?? 'Unavailable')}`,
          `- **Driver:** ${String(record.driver_name ?? 'Unavailable')}`,
          `- **Equipment:** ${String(record.equipment_name ?? 'Unavailable')}`,
          `- **Equipment quantity:** ${String(record.equipment_quantity ?? 'Unavailable')}`,
          `- **Selected route:** ${String(record.selected_route ?? 'Not selected')}`,
          `- **Approver comments:** ${String(record.approver_comments ?? 'Not available because this trip is not approved.')}`,
          '',
          'This trip has no approved AI Agent Review Markdown or trip-summary vector yet. Treat the routing fields above as unapproved Trip Routing evidence.',
        ];
        if (record.ai_recommendation_md) routingDetails.push('', '## Stored route recommendation', String(record.ai_recommendation_md));
        sources.push({ tripId: routingTripId, tripRoutingId: positiveInteger(record.trip_routing_id, 'Trip Routing identifier'), relevance: 1, markdown: routingDetails.join('\n') });
      });
    }
    if (!sources.length && exactRoutingId) return { answer: `No Trip Routing record was found for #${exactRoutingId}.`, citations: [], profileName: FLEET_RAG_PROFILE };
    if (!sources.length && exactTripId) return { answer: `No Trip Routing record was found for ${exactTripId}.`, citations: [], profileName: FLEET_RAG_PROFILE };
    if (!sources.length) return { answer: 'No approved AI Agent Review summaries are available for this question yet.', citations: [], profileName: FLEET_RAG_PROFILE };

    const evidence = sources.map((source, index) => `### Source ${index + 1}: Trip #${source.tripRoutingId}\n${source.markdown}`).join('\n\n');
    const prompt = [
      'You are the FleetFlow Fleet Knowledge Chatbot.',
      'Answer the user only from the retrieved FleetFlow evidence below. Do not invent facts or use general knowledge.',
      'Approved AI Agent Review Markdown is authoritative for approved trips. If an exact Trip Routing record is supplied without an approved report, answer from its routing fields, clearly state that it is not approved, and do not claim that live or vectorized approval evidence exists.',
      'If the evidence is insufficient, say so plainly. Return concise Markdown and end with a `Sources` section listing only the Trip Routing numbers in the `#<number>` format. Never expose internal FF-RND trip identifiers in the answer.',
      '',
      `User question: ${question}`,
      '',
      'Retrieved trip summaries:',
      evidence,
    ].join('\n');
    const answerRows = await runOracleSql(`SELECT fleetflowuser.ff_knowledge_answer(:prompt) AS answer
FROM dual`, env, { binds: { prompt: clob(prompt) } });
    const answer = text(answerRows[0]?.answer, 'fleet knowledge answer', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true });
    return {
      answer: replaceKnowledgeTripIdsWithRoutingNumbers(answer, sources),
      citations: sources.map(({ tripId: sourceTripId, tripRoutingId, relevance }) => ({ tripId: sourceTripId, tripRoutingId, relevance })),
      profileName: FLEET_RAG_PROFILE,
    };
  } catch (error) {
    throw mapOracleError(error, 'answer the fleet knowledge question');
  }
}

// This generation step deliberately accepts evidence that has already been
// retrieved by the caller. The DDS gateway uses it only after Oracle has
// filtered the sources in the signed-in operator's security context.
export async function generateFleetKnowledgeAnswer(rawQuestion, rawSources, env = process.env) {
  const question = text(rawQuestion, 'fleet knowledge question', { maxLength: MAX_FLEET_KNOWLEDGE_QUESTION_LENGTH });
  if (!Array.isArray(rawSources) || !rawSources.length || rawSources.length > 3) {
    throw new TripRoutingError('FleetFlow received invalid Fleet Knowledge evidence.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  }
  const sources = rawSources.map((source) => ({
    tripId: tripId(source?.tripId),
    tripRoutingId: positiveInteger(source?.tripRoutingId, 'Trip Routing identifier'),
    relevance: Number.isFinite(Number(source?.relevance)) ? Number(source.relevance) : 0,
    markdown: stripDdsAgentAttribution(text(source?.markdown, 'stored trip summary', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true })),
  }));
  const evidence = sources.map((source, index) => `### Source ${index + 1}: Trip #${source.tripRoutingId}\n${source.markdown}`).join('\n\n');
  const prompt = [
    'You are the FleetFlow Fleet Knowledge Chatbot.',
    'Answer the user only from the retrieved FleetFlow evidence below. Do not invent facts or use general knowledge.',
    'Approved AI Agent Review Markdown is authoritative for approved trips. If an exact Trip Routing record is supplied without an approved report, answer from its routing fields, clearly state that it is not approved, and do not claim that live or vectorized approval evidence exists.',
    'If the evidence is insufficient, say so plainly. Return concise Markdown and end with a `Sources` section listing only the Trip Routing numbers in the `#<number>` format. Never expose internal FF-RND trip identifiers in the answer.',
    '',
    `User question: ${question}`,
    '',
    'Retrieved trip summaries:',
    evidence,
  ].join('\n');
  try {
    const answerRows = await runOracleSql(`SELECT fleetflowuser.ff_knowledge_answer(:prompt) AS answer
FROM dual`, env, { binds: { prompt: clob(prompt) } });
    const answer = text(answerRows[0]?.answer, 'fleet knowledge answer', { maxLength: MAX_AI_AGENT_REVIEW_SUMMARY_LENGTH, multiline: true });
    return {
      answer: replaceKnowledgeTripIdsWithRoutingNumbers(answer, sources),
      profileName: FLEET_RAG_PROFILE,
    };
  } catch (error) {
    throw mapOracleError(error, 'answer the fleet knowledge question');
  }
}

export async function getApprovedTripSummariesMissingMarkdown(env = process.env) {
  try {
    const rows = await runOracleSql(`SELECT routing.trip_routing_id,
       routing.trip_id,
       routing.source_location,
       routing.destination,
       routing.customer_name,
       routing.driver_name,
       routing.equipment_name,
       routing.equipment_quantity,
       TO_CHAR(routing.shipment_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"') AS shipment_at,
       routing.selected_route,
       routing.approver_comments,
       routing.approved_by,
       TO_CHAR(routing.approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS approved_at,
       DBMS_LOB.SUBSTR(routing.ai_recommendation_md, 30000, 1) AS recommendation_markdown
FROM fleetflowuser.ff_trip_routing routing
LEFT JOIN fleetflowuser.ff_trip_summary summary ON summary.trip_id = routing.trip_id
WHERE routing.status = 'APPROVED'
  AND (summary.trip_id IS NULL OR summary.trip_summary_markdown IS NULL)
ORDER BY routing.approved_at, routing.trip_routing_id
FETCH FIRST 100 ROWS ONLY`, env);
    return rows.map((record) => {
      const id = tripId(record.trip_id);
      const routingId = positiveInteger(record.trip_routing_id, 'Trip Routing identifier');
      const comments = String(record.approver_comments ?? 'Approved in FleetFlow.').trim() || 'Approved in FleetFlow.';
      const recommendation = String(record.recommendation_markdown ?? '').trim();
      const markdown = [
        '# FleetFlow Trip Approval Summary',
        '## Approved trip',
        `- **Trip Routing:** #${routingId}`,
        `- **Trip ID:** ${id}`,
        `- **Route:** ${String(record.source_location)} → ${String(record.destination)}`,
        `- **Customer:** ${String(record.customer_name)}`,
        `- **Driver:** ${String(record.driver_name)}`,
        `- **Equipment:** ${String(record.equipment_name)} · Quantity ${String(record.equipment_quantity)}`,
        `- **Shipment:** ${String(record.shipment_at)}`,
        `- **Approved route:** ${String(record.selected_route ?? 'Not recorded')}`,
        `- **Approved by:** ${String(record.approved_by ?? 'FleetFlow Dispatcher')}`,
        `- **Approved at:** ${String(record.approved_at ?? 'Not recorded')}`,
        '## Best route recommendation',
        recommendation || '_The original recommendation Markdown was unavailable; the approved routing fields above remain authoritative._',
        '## Approver comments',
        comments,
      ].join('\n');
      return { tripRoutingId: routingId, tripId: id, approverComments: comments, markdown };
    });
  } catch (error) {
    throw mapOracleError(error, 'load approved Trip Routing records missing route Markdown');
  }
}

export async function getTripSummariesMissingEmbeddings(env = process.env) {
  try {
    const rows = await runOracleSql(`SELECT summary.trip_id, routing.trip_routing_id, routing.approved_by
FROM fleetflowuser.ff_trip_summary summary
JOIN fleetflowuser.ff_trip_routing routing ON routing.trip_id = summary.trip_id
WHERE summary.trip_summary_embedding IS NULL
ORDER BY summary.updated_at, summary.created_at, routing.trip_routing_id
FETCH FIRST 100 ROWS ONLY`, env);
    return rows.map((record) => ({
      tripId: tripId(record.trip_id),
      approvedBy: record.approved_by ? String(record.approved_by) : undefined,
      tripRoutingId: positiveInteger(record.trip_routing_id, 'Trip Routing identifier'),
    }));
  } catch (error) {
    throw mapOracleError(error, 'load AI Agent Review summaries for indexing');
  }
}

export async function saveTripSummaryEmbedding(rawTripId, embedding, env = process.env) {
  const id = tripId(rawTripId);
  const serializedEmbedding = embeddingJson(embedding, 'AI Agent Review embedding');
  try {
    await runOracleSql([
      { sql: `UPDATE fleetflowuser.ff_trip_summary
SET trip_summary_embedding = TO_VECTOR(:embedding, 1024, FLOAT32),
    updated_at = systimestamp
WHERE trip_id = :tripId`, binds: { embedding: clob(serializedEmbedding), tripId: id } },
      `SELECT 1 AS saved FROM dual`
    ], env);
  } catch (error) {
    throw mapOracleError(error, 'save the AI Agent Review embedding');
  }
}

function positiveInteger(value, label, { maximum = Number.MAX_SAFE_INTEGER } = {}) {
  const integer = Number(value);
  if (!Number.isSafeInteger(integer) || integer < 1 || integer > maximum) throw new TripRoutingError(`FleetFlow received an invalid ${label}.`, { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return integer;
}

function routingStatus(value) {
  const normalized = text(value, 'Trip Routing status', { maxLength: 32 }).toUpperCase();
  if (!ROUTING_STATUSES.includes(normalized)) throw new TripRoutingError('FleetFlow received an invalid Trip Routing status.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return normalized;
}

function equipmentTimeSensitivityValue(value) {
  const normalized = text(value, 'equipment time sensitivity', { maxLength: 1 }).toUpperCase();
  if (!['Y', 'N'].includes(normalized)) throw new TripRoutingError('FleetFlow received an invalid equipment time sensitivity.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return normalized;
}

function tripRoutingIds(values) {
  if (!Array.isArray(values)) throw new TripRoutingError('FleetFlow received invalid Trip Routing identifiers.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  const ids = [...new Set(values.map((value) => positiveInteger(value, 'Trip Routing identifier')))];
  if (!ids.length || ids.length > BULK_RECORD_LIMIT) throw new TripRoutingError(`Select from 1 to ${BULK_RECORD_LIMIT} Trip Routing records.`, { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return ids;
}

function bulkChanges(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TripRoutingError('FleetFlow received invalid Trip Routing changes.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  const changes = {};
  if (Object.hasOwn(value, 'source')) changes.source = text(value.source, 'source location');
  if (Object.hasOwn(value, 'destination')) changes.destination = text(value.destination, 'destination location');
  if (Object.hasOwn(value, 'routeCustomerId')) changes.routeCustomerId = positiveInteger(value.routeCustomerId, 'route customer');
  if (Object.hasOwn(value, 'routeDriverId')) changes.routeDriverId = positiveInteger(value.routeDriverId, 'route driver');
  if (Object.hasOwn(value, 'equipmentId')) changes.equipmentId = positiveInteger(value.equipmentId, 'equipment');
  if (Object.hasOwn(value, 'equipmentQuantity')) changes.equipmentQuantity = positiveInteger(value.equipmentQuantity, 'equipment quantity', { maximum: 10 });
  if (Object.hasOwn(value, 'equipmentTimeSensitive')) changes.equipmentTimeSensitive = equipmentTimeSensitivityValue(value.equipmentTimeSensitive);
  if (Object.hasOwn(value, 'shipmentAt')) changes.shipmentAt = shipmentTimestamp(value.shipmentAt);
  if (Object.hasOwn(value, 'status')) changes.status = routingStatus(value.status);
  if (!Object.keys(changes).length) throw new TripRoutingError('Choose at least one Trip Routing field to update.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return changes;
}

function shipmentTimestamp(value) {
  const parsed = new Date(String(value ?? ''));
  if (Number.isNaN(parsed.getTime())) throw new TripRoutingError('FleetFlow received an invalid shipment timestamp.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return parsed.toISOString().replace('Z', '+00:00');
}

async function getTripRoutingDatasetByFilter({ filter, sourceQuery }, env = process.env) {
  try {
    const records = await runOracleSql(`SELECT routing.*, summary.trip_summary_markdown, summary.trip_summary_llm
FROM (
  SELECT ${ROUTING_RECORD_COLUMNS}
  FROM fleetflowuser.ff_trip_routing
  WHERE ${filter}
  ORDER BY recommendation_updated_at DESC NULLS LAST, shipment_at DESC, trip_routing_id DESC
  FETCH FIRST 50 ROWS ONLY
) routing
LEFT JOIN fleetflowuser.ff_trip_summary summary ON summary.trip_id = routing.trip_id
ORDER BY routing.updated_at DESC NULLS LAST, routing.shipment_at DESC, routing.trip_routing_id DESC`, env);
    const mappedRecords = records.map((record) => routingRecord([record]));
    return {
      records: mappedRecords,
      rowCount: mappedRecords.length,
      source: `Oracle Autonomous AI Database · ${sourceQuery}`,
      sourceQuery,
      fetchedAt: new Date().toISOString(),
    };
  } catch (error) {
    throw mapOracleError(error, 'load Trip Routing records');
  }
}

export async function getTripRoutingDataset(env = process.env) {
  return getTripRoutingDatasetByFilter({
    filter: TRIP_ROUTING_PAGE_FILTERS.routeSelected,
    sourceQuery: 'FLEETFLOWUSER.FF_TRIP_ROUTING (status is NEW or RECOMMENDED) LEFT JOIN FLEETFLOWUSER.FF_TRIP_SUMMARY ON trip_id',
  }, env);
}

export async function getApprovedShipmentOrderDataset(env = process.env) {
  return getTripRoutingDatasetByFilter({
    filter: TRIP_ROUTING_PAGE_FILTERS.shipmentOrders,
    sourceQuery: 'FLEETFLOWUSER.FF_TRIP_ROUTING (status is APPROVED, CONFIRMED, or HOLD) LEFT JOIN FLEETFLOWUSER.FF_TRIP_SUMMARY ON trip_id',
  }, env);
}

export async function getShipmentOrderPage({ status, search, page = 0, pageSize = 5 }, env = process.env) {
  const pageNumber = Number(page);
  const size = Number(pageSize);
  if (!['APPROVED', 'CONFIRMED', 'HOLD'].includes(status) || !Number.isSafeInteger(pageNumber)
      || pageNumber < 0 || pageNumber > 1_000_000 || !Number.isInteger(size) || size < 1 || size > 50
      || (search !== undefined && typeof search !== 'string')) {
    throw new TripRoutingError('Invalid Shipment Orders page, status or search.', { statusCode: 400, code: 'TRIP_ROUTING_INVALID_INPUT' });
  }
  const term = text(search, 'shipment search', { required: false, maxLength: 160 }).toLowerCase() || null;
  const searchable = ['TO_CHAR(trip_routing_id)', 'trip_id', 'source_location', 'destination', 'customer_name',
    'driver_name', 'equipment_name', 'selected_route', 'status'];
  const filter = `status = :status AND ${CURRENT_CUSTOMER_SCOPE}
    AND (:term IS NULL OR ${searchable.map(column => `INSTR(LOWER(${column}), :term) > 0`).join(' OR ')})`;
  const sourceQuery = 'Operator-scoped Shipment Orders from FLEETFLOWUSER.FF_TRIP_ROUTING';
  try {
    const rows = await runOracleSql({
      sql: `WITH paged AS (
        SELECT ${ROUTING_RECORD_COLUMNS}, COUNT(*) OVER () AS total_count,
               recommendation_updated_at AS updated_sort, routing.shipment_at AS shipment_sort
          FROM fleetflowuser.ff_trip_routing routing
         WHERE ${filter}
         ORDER BY recommendation_updated_at DESC NULLS LAST, shipment_at DESC, trip_routing_id DESC
         OFFSET :offset ROWS FETCH NEXT :pageSize ROWS ONLY
      )
      SELECT paged.*, summary.trip_summary_markdown, summary.trip_summary_llm
        FROM paged LEFT JOIN fleetflowuser.ff_trip_summary summary ON summary.trip_id = paged.trip_id
       ORDER BY paged.updated_sort DESC NULLS LAST, paged.shipment_sort DESC, paged.trip_routing_id DESC`,
      binds: { status, term, offset: pageNumber * size, pageSize: size },
    }, env);
    const totalCount = rows.length ? Number(rows[0].total_count) : pageNumber === 0 ? 0
      : Number((await runOracleSql({
        sql: `SELECT COUNT(*) AS total_count FROM fleetflowuser.ff_trip_routing routing WHERE ${filter}`,
        binds: { status, term },
      }, env))[0]?.total_count ?? 0);
    const records = rows.map(row => routingRecord([row]));
    return { records, rowCount: records.length, totalCount, page: pageNumber, pageSize: size,
      source: 'Oracle Autonomous AI Database · Deep Data Security', sourceQuery, fetchedAt: new Date().toISOString() };
  } catch (error) {
    throw mapOracleError(error, 'load the Shipment Orders page');
  }
}

export async function confirmShipmentOrder(rawTripRoutingId, env = process.env, expectedRevision) {
  const tripRoutingId = positiveInteger(rawTripRoutingId, 'Trip Routing identifier');
  const revision = expectedRoutingRevision(expectedRevision);
  const query = [
    { sql: `DECLARE
  v_rows number;
BEGIN
  UPDATE fleetflowuser.ff_trip_routing routing
  SET status = 'CONFIRMED',
      recommendation_updated_at = systimestamp
  WHERE trip_routing_id = :routingId
    AND status = 'APPROVED' AND ${MATCH_ROUTING_REVISION} AND ${CURRENT_CUSTOMER_SCOPE};
  v_rows := sql%rowcount;
  IF v_rows <> 1 THEN raise_application_error(-20089, 'Only a dispatch-approved shipment can be confirmed.'); END IF;
END;`, binds: { routingId: tripRoutingId, expectedRevision: revision } },
    selectRoutingRecordByIdSql(tripRoutingId)
  ];
  try {
    return routingRecord(await runOracleSql(query, env));
  } catch (error) {
    throw mapOracleError(error, 'confirm the shipment order');
  }
}

export async function holdShipmentOrder(rawTripRoutingId, env = process.env, expectedRevision) {
  const tripRoutingId = positiveInteger(rawTripRoutingId, 'Trip Routing identifier');
  const revision = expectedRoutingRevision(expectedRevision);
  const query = [
    { sql: `DECLARE
  v_rows number;
BEGIN
  UPDATE fleetflowuser.ff_trip_routing routing
  SET status = 'HOLD',
      recommendation_updated_at = systimestamp
  WHERE trip_routing_id = :routingId
    AND status = 'APPROVED' AND ${MATCH_ROUTING_REVISION} AND ${CURRENT_CUSTOMER_SCOPE};
  v_rows := sql%rowcount;
  IF v_rows <> 1 THEN raise_application_error(-20089, 'Only a dispatch-approved shipment can be placed on hold.'); END IF;
END;`, binds: { routingId: tripRoutingId, expectedRevision: revision } },
    selectRoutingRecordByIdSql(tripRoutingId)
  ];
  try {
    return routingRecord(await runOracleSql(query, env));
  } catch (error) {
    throw mapOracleError(error, 'place the shipment order on hold');
  }
}

const HOME_ROUTE_PAGE_SIZE = 25;
const HOME_DRAFT_COLUMNS = ROUTING_RECORD_COLUMNS.replace('approver_comments, approver_comment, ', '');

export async function getOperatorHomeRoutes(rawPage, env = process.env) {
  const page = dispatchQueuePage(rawPage);
  const rows = await runOracleSql({
    sql: `SELECT ${HOME_DRAFT_COLUMNS}
      FROM fleetflowuser.ff_trip_routing routing
     WHERE ${CURRENT_CUSTOMER_SCOPE} AND status = 'NEW'
     ORDER BY COALESCE(routing.recommendation_updated_at, routing.shipment_at), routing.trip_routing_id
     OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`,
    binds: { offset: page * HOME_ROUTE_PAGE_SIZE, limit: HOME_ROUTE_PAGE_SIZE + 1 },
  }, env);
  return {
    operatorRoutes: rows.slice(0, HOME_ROUTE_PAGE_SIZE).map(row => routingRecord([row])),
    operatorRoutesHasMore: rows.length > HOME_ROUTE_PAGE_SIZE,
  };
}

export async function getExecutiveDashboard(env = process.env, { operatorScoped = false } = {}) {
  // The status and dimension aggregates stay in Oracle. The same projection
  // serves the executive view and the operator Home with its explicit scope.
  const scope = operatorScoped ? CURRENT_CUSTOMER_SCOPE : '1 = 1';
  try {
    const [statusRows, laneRows, equipmentRows, timeSensitiveRows] = await Promise.all([
      runOracleSql(`SELECT NVL(status, 'NEW') AS status, COUNT(*) AS shipment_order_count
FROM fleetflowuser.ff_trip_routing routing
WHERE ${scope}
GROUP BY NVL(status, 'NEW')`, env),
      runOracleSql(`SELECT source_location, destination, COUNT(*) AS shipment_count,
  SUM(CASE WHEN status IN ('APPROVED', 'CONFIRMED') THEN 1 ELSE 0 END) AS approved_count
FROM fleetflowuser.ff_trip_routing routing
WHERE ${scope}
GROUP BY source_location, destination
ORDER BY shipment_count DESC, source_location, destination
FETCH FIRST 5 ROWS ONLY`, env),
      runOracleSql(`SELECT equipment_name, SUM(equipment_quantity) AS units_shipped, COUNT(*) AS shipment_order_count
FROM fleetflowuser.ff_trip_routing routing
WHERE ${scope} AND status IN ('APPROVED', 'CONFIRMED')
GROUP BY equipment_name
ORDER BY units_shipped DESC, equipment_name
FETCH FIRST 5 ROWS ONLY`, env),
      runOracleSql(`SELECT ${ROUTING_RECORD_COLUMNS}
FROM fleetflowuser.ff_trip_routing routing
WHERE ${scope} AND equipment_time_sensitive = 'Y'
  AND status = 'NEW'
ORDER BY recommendation_updated_at DESC NULLS LAST, shipment_at DESC, trip_routing_id DESC
FETCH FIRST 6 ROWS ONLY`, env),
    ]);
    const shipmentOrderCounts = statusRows.reduce((counts, row) => ({ ...counts, [String(row.status ?? 'NEW')]: Number(row.shipment_order_count ?? 0) }), {});
    const approvedShipmentOrders = (shipmentOrderCounts.APPROVED ?? 0) + (shipmentOrderCounts.CONFIRMED ?? 0);
    const pendingShipmentOrders = Object.entries(shipmentOrderCounts)
      .filter(([status]) => status !== 'APPROVED' && status !== 'CONFIRMED' && (!operatorScoped || status !== 'HOLD'))
      .reduce((count, [, shipmentOrderCount]) => count + Number(shipmentOrderCount), 0);
    return {
      pendingShipmentOrders,
      approvedShipmentOrders,
      ...(operatorScoped ? {
        newTrips: shipmentOrderCounts.NEW ?? 0,
        approvedUnconfirmedTrips: shipmentOrderCounts.APPROVED ?? 0,
        confirmedTrips: shipmentOrderCounts.CONFIRMED ?? 0,
        heldTrips: shipmentOrderCounts.HOLD ?? 0,
        ...await getOperatorHomeRoutes(0, env),
      } : {}),
      priorityLanes: laneRows.map((row) => {
        const shipmentCount = Number(row.shipment_count ?? 0);
        const approvedCount = Number(row.approved_count ?? 0);
        return {
          source: String(row.source_location),
          destination: String(row.destination),
          shipmentCount,
          approvedCount,
          approvalRate: shipmentCount ? Math.round(approvedCount / shipmentCount * 1_000) / 10 : 0,
        };
      }),
      topEquipment: equipmentRows.map((row) => ({ equipmentName: String(row.equipment_name), unitsShipped: Number(row.units_shipped ?? 0), shipmentOrderCount: Number(row.shipment_order_count ?? 0) })),
      timeSensitiveRoutes: timeSensitiveRows.map((row) => routingRecord([row])),
      source: operatorScoped ? 'Oracle AI Database · Deep Data Security · FLEETFLOWUSER.FF_TRIP_ROUTING (operator-scoped)' : 'Oracle Autonomous AI Database · FLEETFLOWUSER.FF_TRIP_ROUTING',
      fetchedAt: new Date().toISOString(),
    };
  } catch (error) {
    throw mapOracleError(error, 'load the Executive Dashboard');
  }
}

function dispatchQueuePage(value) {
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page < 0 || page > 10_000) throw new TripRoutingError('FleetFlow received an invalid Dispatch Queue page.', { code: 'TRIP_ROUTING_INVALID_INPUT', statusCode: 400 });
  return page;
}

export async function getControlTowerDispatchQueue(rawPage = 0, env = process.env) {
  const page = dispatchQueuePage(rawPage);
  const pageSize = 3;
  const offset = page * pageSize;
  try {
    const rows = await runOracleSql(`SELECT ${ROUTING_RECORD_COLUMNS}, COUNT(*) OVER () AS total_count
FROM fleetflowuser.ff_trip_routing
WHERE status = '${CONTROL_TOWER_DISPATCH_STATUS}'
ORDER BY CASE WHEN equipment_time_sensitive = 'Y' THEN 0 ELSE 1 END,
  recommendation_updated_at DESC NULLS LAST, shipment_at DESC, trip_routing_id DESC
OFFSET :offset ROWS FETCH NEXT :pageSize ROWS ONLY`, env, { binds: { offset, pageSize } });
    const records = rows.map((record) => routingRecord([record]));
    return {
      records,
      page,
      pageSize,
      totalCount: records.length ? Number(rows[0].total_count) : 0,
      source: 'Oracle Autonomous AI Database · FLEETFLOWUSER.FF_TRIP_ROUTING (status = NEW; time-sensitive first)',
      fetchedAt: new Date().toISOString(),
    };
  } catch (error) {
    throw mapOracleError(error, 'load the Control Tower Dispatch Queue');
  }
}

// This administration dataset is intentionally sourced from the route-customer
// master, rather than Azure CRM.  The counts make the consequence of an
// operator reassignment clear: non-confirmed trips follow the customer while
// confirmed shipment orders retain their historical operator attribution.
export async function getRouteCustomerOperatorDataset(env = process.env) {
  try {
    const records = (await runOracleSql(routeCustomerOperatorSelect(), env)).map(routeCustomerOperatorRecord);
    return {
      records,
      rowCount: records.length,
      source: 'Oracle Autonomous AI Database · FLEETFLOWUSER.FF_ROUTE_CUSTOMERS',
      sourceQuery: 'FF_ROUTE_CUSTOMERS joined to FF_TRIP_ROUTING for non-Confirmed and Confirmed trip counts',
      fetchedAt: new Date().toISOString(),
    };
  } catch (error) {
    throw mapOracleError(error, 'load route customer operator assignments');
  }
}

export async function updateRouteCustomerOperator(rawRouteCustomerId, rawOperatorName, env = process.env) {
  const routeCustomerId = positiveInteger(rawRouteCustomerId, 'route customer');
  const operatorName = routeCustomerOperator(rawOperatorName);
  const query = [
    { sql: `DECLARE
  v_rows NUMBER;
BEGIN
  UPDATE fleetflowuser.ff_route_customers
     SET operator_name = :operatorName
   WHERE route_customer_id = :routeCustomerId;
  v_rows := SQL%ROWCOUNT;
  IF v_rows <> 1 THEN
    raise_application_error(-20084, 'Route customer was not found.');
  END IF;
END;`, binds: { operatorName, routeCustomerId } },
    { sql: routeCustomerOperatorSelect('WHERE customer.route_customer_id = :routeCustomerId'), binds: { routeCustomerId } },
  ];
  try {
    return { record: routeCustomerOperatorRecord((await runOracleSql(query, env))[0]) };
  } catch (error) {
    throw mapOracleError(error, 'update the route customer operator assignment');
  }
}

export async function getTripRoutingReferenceOptions(env = process.env) {
  try {
    const rows = await runOracleSql(`SELECT 'CUSTOMER' AS option_type, TO_CHAR(route_customer_id) AS option_id, customer_name AS option_name, CAST(NULL AS VARCHAR2(1)) AS time_sensitive FROM fleetflowuser.ff_route_customers
UNION ALL
SELECT 'DRIVER' AS option_type, TO_CHAR(route_driver_id) AS option_id, driver_name AS option_name, CAST(NULL AS VARCHAR2(1)) AS time_sensitive FROM fleetflowuser.ff_route_drivers
UNION ALL
SELECT 'EQUIPMENT' AS option_type, TO_CHAR(equipment_id) AS option_id, equipment_name AS option_name, time_sensitive FROM fleetflowuser.ff_equipments
ORDER BY option_type, option_name`, env);
    return rows.reduce((options, row) => {
      const option = { id: Number(row.option_id), name: String(row.option_name), timeSensitive: row.time_sensitive ? String(row.time_sensitive) : undefined };
      if (row.option_type === 'CUSTOMER') options.customers.push(option);
      else if (row.option_type === 'DRIVER') options.drivers.push(option);
      else options.equipments.push(option);
      return options;
    }, { customers: [], drivers: [], equipments: [] });
  } catch (error) {
    throw mapOracleError(error, 'load Trip Routing reference data');
  }
}

export async function getAuthorizedTripEvidenceKeys(rawTripId, env = process.env, { forApproval = false } = {}) {
  const id = tripId(rawTripId);
  const approvalColumns = forApproval
    ? `, r.trip_routing_id, r.equipment_quantity, ${ROUTING_REVISION_SQL.replace('recommendation_updated_at', 'r.recommendation_updated_at')} AS routing_revision`
    : '';
  const [record] = await runOracleSql({
    sql: `SELECT r.trip_id, r.source_location, r.destination, c.customer_name, r.driver_name,
                 r.route_customer_id, r.route_driver_id,
                 r.equipment_name, r.equipment_time_sensitive${approvalColumns}
      FROM fleetflowuser.ff_trip_routing r
      JOIN fleetflowuser.ff_route_customers c ON c.route_customer_id = r.route_customer_id
     WHERE r.trip_id = :tripId AND LOWER(c.operator_name) = ${DDS_ACTOR}`,
    binds: { tripId: id },
  }, env);
  if (!record) throw new TripRoutingError('Trip evidence is unavailable for this operator.', { code: 'TRIP_EVIDENCE_NOT_FOUND', statusCode: 404 });
  return record;
}

export async function withAuthorizedTripEvidence(rawTripId, read, env = process.env, options) {
  const keys = await getAuthorizedTripEvidenceKeys(rawTripId, env, options);
  const evidence = await read(keys);
  // An external query can take long enough for the trip to be reassigned or
  // edited. Discard evidence drawn from keys that are no longer current.
  const current = await getAuthorizedTripEvidenceKeys(rawTripId, env, options);
  if (Object.keys(keys).some(key => keys[key] !== current[key])) throw routingConflict();
  return evidence;
}

export async function getControlTowerTripAssignment(rawTripId, env = process.env, { allowFixture = false } = {}) {
  const id = tripId(rawTripId);
  try {
    const record = await getAuthorizedTripEvidenceKeys(id, env);
    return {
      tripId: id,
      customerName: String(record.customer_name),
      driverName: String(record.driver_name),
      equipmentName: String(record.equipment_name),
      equipmentTimeSensitive: String(record.equipment_time_sensitive ?? 'N'),
    };
  } catch (error) {
    if (!allowFixture || error.code !== 'TRIP_EVIDENCE_NOT_FOUND') throw error;
  }
  // The caller enables the synthetic assignment only for known demo trips.
  try {
    const rows = await runOracleSql(`SELECT random_customer.customer_name, random_driver.driver_name, random_equipment.equipment_name, random_equipment.time_sensitive AS equipment_time_sensitive
FROM (SELECT customer_name FROM (SELECT customer_name FROM FLEETFLOWUSER.ff_route_customers ORDER BY dbms_random.value) WHERE rownum = 1) random_customer
CROSS JOIN (SELECT driver_name FROM (SELECT driver_name FROM FLEETFLOWUSER.ff_route_drivers ORDER BY dbms_random.value) WHERE rownum = 1) random_driver
CROSS JOIN (SELECT equipment_name, time_sensitive FROM (SELECT equipment_name, time_sensitive FROM FLEETFLOWUSER.ff_equipments ORDER BY dbms_random.value) WHERE rownum = 1) random_equipment`, env);
    const record = rows[0];
    if (!record?.customer_name || !record?.driver_name || !record?.equipment_name) throw new TripRoutingError('FleetFlow could not select the Oracle trip assignment.', { code: 'TRIP_ROUTING_RESPONSE_INVALID', statusCode: 502 });
    return {
      tripId: id,
      customerName: String(record.customer_name),
      driverName: String(record.driver_name),
      equipmentName: String(record.equipment_name),
      equipmentTimeSensitive: String(record.equipment_time_sensitive ?? 'N'),
    };
  } catch (error) {
    throw mapOracleError(error, 'select the Control Tower trip assignment');
  }
}

export async function updateTripRoutingDetails({ tripRoutingId, source, destination, routeCustomerId, routeDriverId, equipmentId, equipmentQuantity, equipmentTimeSensitive, shipmentAt, status, expectedRevision }, env = process.env) {
  const routingId = positiveInteger(tripRoutingId, 'Trip Routing identifier');
  const sourceLocation = text(source, 'source location');
  const destinationLocation = text(destination, 'destination location');
  const customerId = positiveInteger(routeCustomerId, 'route customer');
  const driverId = positiveInteger(routeDriverId, 'route driver');
  const selectedEquipmentId = positiveInteger(equipmentId, 'equipment');
  const quantity = positiveInteger(equipmentQuantity, 'equipment quantity', { maximum: 10 });
  const selectedTimeSensitivity = equipmentTimeSensitive === undefined ? undefined : equipmentTimeSensitivityValue(equipmentTimeSensitive);
  const timestamp = shipmentAt === undefined ? undefined : shipmentTimestamp(shipmentAt);
  const revision = expectedRoutingRevision(expectedRevision);
  const selectedStatus = status === undefined ? undefined : routingStatus(status);
  const query = [
    { sql: `DECLARE
  v_customer_name fleetflowuser.ff_route_customers.customer_name%TYPE;
  v_operator_name fleetflowuser.ff_route_customers.operator_name%TYPE;
  v_driver_name fleetflowuser.ff_route_drivers.driver_name%TYPE;
  v_equipment_name fleetflowuser.ff_equipments.equipment_name%TYPE;
  v_time_sensitive fleetflowuser.ff_equipments.time_sensitive%TYPE;
  v_rows number;
BEGIN
  SELECT customer_name, operator_name INTO v_customer_name, v_operator_name FROM fleetflowuser.ff_route_customers
  WHERE route_customer_id = :customerId AND LOWER(operator_name) = ${DDS_ACTOR};
  SELECT driver_name INTO v_driver_name FROM fleetflowuser.ff_route_drivers WHERE route_driver_id = :driverId;
  SELECT equipment_name, time_sensitive INTO v_equipment_name, v_time_sensitive FROM fleetflowuser.ff_equipments WHERE equipment_id = :selectedEquipmentId;
  UPDATE fleetflowuser.ff_trip_routing routing
  SET source_location =  :sourceLocation, destination =  :destinationLocation, route_customer_id = :customerId, customer_name = v_customer_name, operator_name = v_operator_name, route_driver_id = :driverId, driver_name = v_driver_name, equipment_id = :selectedEquipmentId, equipment_name = v_equipment_name, equipment_time_sensitive = NVL(:timeSensitive, v_time_sensitive), equipment_quantity = :quantity, shipment_at = ${timestamp ? `TO_TIMESTAMP_TZ(:shipmentAt, 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM')` : 'shipment_at'}, status = NVL(:status, status), recommendation_updated_at = systimestamp
  WHERE trip_routing_id = :routingId AND ${DRAFT_STATUS} AND ${MATCH_ROUTING_REVISION} AND ${CURRENT_CUSTOMER_SCOPE};
  v_rows := sql%rowcount;
  IF v_rows <> 1 THEN raise_application_error(-20089, 'The trip changed or is no longer a draft.'); END IF;
END;`, binds: { routingId, customerId, driverId, selectedEquipmentId, quantity, sourceLocation, destinationLocation, timeSensitive: selectedTimeSensitivity ?? null, status: selectedStatus ?? null, ...(timestamp ? { shipmentAt: timestamp } : {}), expectedRevision: revision } },
    selectRoutingRecordByIdSql(routingId)
  ];
  try {
    return routingRecord(await runOracleSql(query, env));
  } catch (error) {
    throw mapOracleError(error, 'update the Trip Routing record');
  }
}

export async function generateTripRoutingRecords({ count = 10 } = {}, env = process.env) {
  const recordCount = positiveInteger(count, 'generated record count', { maximum: BULK_RECORD_LIMIT });
  const tripPrefix = `FF-RND-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}-`;
  const query = [
    { sql: `DECLARE
  v_trip_id fleetflowuser.ff_trip_routing.trip_id%TYPE;
  v_source fleetflowuser.ff_shipping_locations.origin_region%TYPE;
  v_destination fleetflowuser.ff_shipping_locations.destination_region%TYPE;
  v_customer_id fleetflowuser.ff_route_customers.route_customer_id%TYPE;
  v_customer_name fleetflowuser.ff_route_customers.customer_name%TYPE;
  v_operator_name fleetflowuser.ff_route_customers.operator_name%TYPE;
  v_driver_id fleetflowuser.ff_route_drivers.route_driver_id%TYPE;
  v_driver_name fleetflowuser.ff_route_drivers.driver_name%TYPE;
  v_equipment_id fleetflowuser.ff_equipments.equipment_id%TYPE;
  v_equipment_name fleetflowuser.ff_equipments.equipment_name%TYPE;
BEGIN
  FOR i IN 1..:recordCount LOOP
    SELECT origin_region, destination_region INTO v_source, v_destination
    FROM (SELECT origin_region, destination_region FROM fleetflowuser.ff_shipping_locations ORDER BY dbms_random.value)
    WHERE rownum = 1;
    SELECT route_customer_id, customer_name, operator_name INTO v_customer_id, v_customer_name, v_operator_name
    FROM (SELECT route_customer_id, customer_name, operator_name FROM fleetflowuser.ff_route_customers ORDER BY dbms_random.value)
    WHERE rownum = 1;
    SELECT route_driver_id, driver_name INTO v_driver_id, v_driver_name
    FROM (SELECT route_driver_id, driver_name FROM fleetflowuser.ff_route_drivers ORDER BY dbms_random.value)
    WHERE rownum = 1;
    SELECT equipment_id, equipment_name INTO v_equipment_id, v_equipment_name
    FROM (SELECT equipment_id, equipment_name FROM fleetflowuser.ff_equipments ORDER BY dbms_random.value)
    WHERE rownum = 1;
    LOOP
      v_trip_id := :tripPrefix || dbms_random.string('U', 10);
      BEGIN
        INSERT INTO fleetflowuser.ff_trip_routing (trip_id, source_location, destination, route_customer_id, customer_name, operator_name, route_driver_id, driver_name, equipment_id, equipment_name, equipment_time_sensitive, equipment_quantity, shipment_at, ai_recommendation_md, status, recommendation_updated_at)
        VALUES (v_trip_id, v_source, v_destination, v_customer_id, v_customer_name, v_operator_name, v_driver_id, v_driver_name, v_equipment_id, v_equipment_name, CASE WHEN dbms_random.value(0, 1) < .5 THEN 'Y' ELSE 'N' END, trunc(dbms_random.value(1, 11)), systimestamp + numtodsinterval(trunc(dbms_random.value(10, 13)), 'HOUR'), empty_clob(), 'NEW', systimestamp);
        EXIT;
      EXCEPTION
        WHEN dup_val_on_index THEN NULL;
      END;
    END LOOP;
  END LOOP;
END;`, binds: { recordCount, tripPrefix } },
    { sql: `SELECT ${ROUTING_RECORD_COLUMNS}
FROM fleetflowuser.ff_trip_routing
WHERE trip_id LIKE :tripPattern
ORDER BY trip_routing_id`, binds: { tripPattern: tripPrefix + '%' } },
  ];
  try {
    return (await runOracleSql(query, env)).map((record) => routingRecord([record]));
  } catch (error) {
    throw mapOracleError(error, 'generate Trip Routing records');
  }
}

export async function updateTripRoutingRecords({ tripRoutingIds: rawIds, changes: rawChanges, expectedRevisions }, env = process.env) {
  const ids = tripRoutingIds(rawIds);
  const changes = bulkChanges(rawChanges);
  const selectedRows = bulkSelection(ids, expectedRevisions);
  const setters = {
    source: 'source_location = :source',
    destination: 'destination = :destination',
    routeCustomerId: `route_customer_id = :routeCustomerId,
      customer_name = (SELECT customer_name FROM fleetflowuser.ff_route_customers WHERE route_customer_id = :routeCustomerId),
      operator_name = (SELECT operator_name FROM fleetflowuser.ff_route_customers WHERE route_customer_id = :routeCustomerId)`,
    routeDriverId: `route_driver_id = :routeDriverId,
      driver_name = (SELECT driver_name FROM fleetflowuser.ff_route_drivers WHERE route_driver_id = :routeDriverId)`,
    equipmentId: `equipment_id = :equipmentId,
      equipment_name = (SELECT equipment_name FROM fleetflowuser.ff_equipments WHERE equipment_id = :equipmentId)`,
    equipmentTimeSensitive: 'equipment_time_sensitive = :equipmentTimeSensitive',
    equipmentQuantity: 'equipment_quantity = :equipmentQuantity',
    shipmentAt: `shipment_at = TO_TIMESTAMP_TZ(:shipmentAt, 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM')`,
    status: 'status = :status',
  };
  const assignments = Object.keys(changes).map(field => setters[field]);
  if (changes.equipmentId !== undefined && changes.equipmentTimeSensitive === undefined) {
    assignments.push('equipment_time_sensitive = (SELECT time_sensitive FROM fleetflowuser.ff_equipments WHERE equipment_id = :equipmentId)');
  }
  assignments.push('recommendation_updated_at = systimestamp');
  const targetCustomerScope = changes.routeCustomerId === undefined ? '' : `
     AND EXISTS (SELECT 1 FROM fleetflowuser.ff_route_customers target
                  WHERE target.route_customer_id = :routeCustomerId AND LOWER(target.operator_name) = ${DDS_ACTOR})`;
  const query = [
    { sql: `BEGIN
  UPDATE fleetflowuser.ff_trip_routing routing SET ${assignments.join(', ')}
   WHERE ${DRAFT_STATUS} AND ${BULK_ELIGIBLE_ROWS} AND ${CURRENT_CUSTOMER_SCOPE}${targetCustomerScope};
  IF SQL%ROWCOUNT <> :expectedRows THEN raise_application_error(-20089, 'One or more trips changed or are no longer drafts.'); END IF;
END;`, binds: { ...changes, selectedRows, expectedRows: ids.length } },
    { sql: `SELECT ${ROUTING_RECORD_COLUMNS}
      FROM fleetflowuser.ff_trip_routing WHERE ${BULK_IDS} ORDER BY trip_routing_id`, binds: { selectedRows } },
  ];
  try {
    return (await runOracleSql(query, env)).map(record => routingRecord([record]));
  } catch (error) {
    throw mapOracleError(error, 'update the selected Trip Routing records');
  }
}

export async function deleteTripRoutingRecords(rawIds, env = process.env, expectedRevisions) {
  const ids = tripRoutingIds(rawIds);
  const selectedRows = bulkSelection(ids, expectedRevisions);
  try {
    await runOracleSql({
      sql: `BEGIN
  DELETE FROM fleetflowuser.ff_trip_routing routing
   WHERE ${DRAFT_STATUS} AND ${BULK_ELIGIBLE_ROWS} AND ${CURRENT_CUSTOMER_SCOPE};
  IF SQL%ROWCOUNT <> :expectedRows THEN raise_application_error(-20089, 'One or more trips changed or are no longer drafts.'); END IF;
END;`,
      binds: { selectedRows, expectedRows: ids.length },
    }, env);
    return { tripRoutingIds: ids, deletedCount: ids.length };
  } catch (error) {
    throw mapOracleError(error, 'delete the selected Trip Routing records');
  }
}
