import oracledb from 'oracledb';
import { CrmSourceError, runOracleTransaction } from './crm.mjs';
import { selectAiRoutineRights, selectAiTeams, teamRoutines, unverifiedSelectAiRoutines } from './select-ai-policy.mjs';

const MAX_CONTEXT_LENGTH = 60_000;
const DEFAULT_TRIP_STATUS_AGENT_TIMEOUT_MS = 300_000;

export class FleetFlowAiAgentError extends Error {
  constructor(message, { code = 'FLEETFLOW_AI_AGENT_UNAVAILABLE', statusCode = 503 } = {}) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function selectAiPolicyUnavailable() {
  return new FleetFlowAiAgentError('Select AI is unavailable until Oracle tool grants are verified.', {
    code: 'FLEETFLOW_SELECT_AI_POLICY_UNVERIFIED',
  });
}

function tripId(value) {
  const normalized = String(value ?? '').trim();
  if (!normalized || normalized.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(normalized)) {
    throw new FleetFlowAiAgentError('FleetFlow received an invalid trip identifier for AI Agent Review.', { code: 'FLEETFLOW_AI_AGENT_INVALID_INPUT', statusCode: 400 });
  }
  return normalized;
}

function evidenceDocument(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FleetFlowAiAgentError('FleetFlow AI Agent Review requires a structured live-evidence document.', { code: 'FLEETFLOW_AI_AGENT_INVALID_INPUT', statusCode: 400 });
  }
  let serialized;
  try { serialized = JSON.stringify(value); } catch { throw new FleetFlowAiAgentError('FleetFlow could not serialize the live review evidence.', { code: 'FLEETFLOW_AI_AGENT_INVALID_INPUT', statusCode: 400 }); }
  if (!serialized || serialized.length > MAX_CONTEXT_LENGTH) {
    throw new FleetFlowAiAgentError(`FleetFlow AI Agent Review evidence must be at most ${MAX_CONTEXT_LENGTH} characters.`, { code: 'FLEETFLOW_AI_AGENT_INVALID_INPUT', statusCode: 400 });
  }
  return serialized;
}

function response(rows, expectedTripId) {
  const raw = rows?.[0]?.agent_review;
  let result;
  try { result = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { throw new FleetFlowAiAgentError('Fleet Flow AI Agent returned an unreadable review.', { code: 'FLEETFLOW_AI_AGENT_RESPONSE_INVALID', statusCode: 502 }); }
  if (!result || result.status !== 'COMPLETED' || result.tripId !== expectedTripId || typeof result.agentReview !== 'string') {
    throw new FleetFlowAiAgentError('Fleet Flow AI Agent did not complete the requested trip review.', { code: 'FLEETFLOW_AI_AGENT_RESPONSE_INVALID', statusCode: 502 });
  }
  return { status: result.status, tripId: result.tripId, reviewId: String(result.reviewId), answer: result.agentReview };
}

function teamResponse(rows, expectedTripId) {
  const answer = rows?.[0]?.agent_markdown;
  if (typeof answer !== 'string' || !answer.trim()) {
    throw new FleetFlowAiAgentError('FleetFlow Trip Status Agent returned an empty Markdown report.', { code: 'FLEETFLOW_AI_AGENT_RESPONSE_INVALID', statusCode: 502 });
  }
  return { status: 'COMPLETED', tripId: expectedTripId, answer: answer.trim() };
}

async function executeAgentRequest(request, env, executor) {
  if (executor) return executor(request);
  const review = request.kind === 'review';
  const team = selectAiTeams[request.kind];
  const routine = 'fleetflowuser.' + team.entry.toLowerCase();
  const sql = review
    ? `SELECT ${routine}(:tripId, :liveContext) AS "agent_review" FROM dual`
    : `SELECT ${routine}(:tripId) AS "agent_markdown" FROM dual`;
  const binds = { tripId: request.tripId };
  if (review) binds.liveContext = { dir: oracledb.BIND_IN, type: oracledb.CLOB, val: request.liveContext };
  const routines = teamRoutines(team);
  const rows = await runOracleTransaction(async execute => {
    const rights = await execute(selectAiRoutineRights(routines));
    if (unverifiedSelectAiRoutines(rights, routines).length) return undefined;
    return execute({ sql, binds });
  }, env, { timeoutMs: request.timeoutMs });
  if (!rows) throw selectAiPolicyUnavailable();
  return rows;
}

export async function runFleetFlowTripStatusAgent({ tripId: rawTripId }, env = process.env, { executor } = {}) {
  const id = tripId(rawTripId);
  const timeoutMs = Number(env.FLEETFLOW_AI_AGENT_SQL_TIMEOUT_MS) || DEFAULT_TRIP_STATUS_AGENT_TIMEOUT_MS;
  try {
    return teamResponse(await executeAgentRequest({
      kind: 'trip-status',
      tripId: id,
      timeoutMs,
    }, env, executor), id);
  } catch (error) {
    if (error instanceof FleetFlowAiAgentError) throw error;
    if (error instanceof CrmSourceError) {
      throw new FleetFlowAiAgentError('FleetFlow Trip Status Agent could not run in Oracle Autonomous Database. Confirm the agent, team, and Select AI profile are enabled.', { code: error.code.replace(/^(?:CRM_|ORACLE_)/, 'FLEETFLOW_AI_AGENT_'), statusCode: error.statusCode });
    }
    throw new FleetFlowAiAgentError('FleetFlow Trip Status Agent could not run the requested trip status report.');
  }
}

/**
 * Executes a route review. A supplied executor receives structured values so
 * a DDS-aware caller can bind the trip ID and CLOB rather than interpolate
 * user evidence into SQL.
 */
export async function runFleetFlowAiAgentReview({ tripId: rawTripId, liveContext }, env = process.env, { executor } = {}) {
  const id = tripId(rawTripId);
  const context = evidenceDocument(liveContext);
  try {
    return response(await executeAgentRequest({
      kind: 'review',
      tripId: id,
      liveContext: context,
      timeoutMs: DEFAULT_TRIP_STATUS_AGENT_TIMEOUT_MS,
    }, env, executor), id);
  } catch (error) {
    if (error instanceof FleetFlowAiAgentError) throw error;
    if (error instanceof CrmSourceError) {
      throw new FleetFlowAiAgentError('Fleet Flow AI Agent could not run in Oracle Autonomous Database. Confirm the Fleet Flow AI Agent deployment and Select AI profile.', { code: error.code.replace(/^(?:CRM_|ORACLE_)/, 'FLEETFLOW_AI_AGENT_'), statusCode: error.statusCode });
    }
    throw new FleetFlowAiAgentError('Fleet Flow AI Agent could not run the requested route review.');
  }
}
