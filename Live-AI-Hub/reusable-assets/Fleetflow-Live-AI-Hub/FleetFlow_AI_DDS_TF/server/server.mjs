import { problem, publicFailure } from './http-response.mjs';
import { sharedDatasetPermission } from './shared-dataset-access.mjs';
import { createIndexingCoordinator } from './indexing-coordinator.mjs';
import { getCatalogPage } from './catalog.mjs';
import { buildLiveOperationalEvidence } from './trip-evidence.mjs';
import { approvalReportFromEvidence, approvalRouteChoices, issueApprovalEvidence } from './approval-evidence.mjs';
import { runWithIdentity } from './end-user-oracle.mjs';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { calculateRoadTransportCost, getSummary, trips, recommendations, audit, submitApproval, validateApproval, copilotAnswer, tenant } from './domain.mjs';
import { deleteCustomerAccounts, getCrmDataset, randomizeCustomerAccountNames, updateCustomerAccount } from './crm.mjs';
import { deleteRiskFeatures, getDatabricksDataset, getRiskFeatureRouteEvidence, updateRiskFeature } from './databricks.mjs';
import { getDriverAdapterStatus, getFleetOverview, getMongoDataset } from './mongo.mjs';
import { getOmsDataset } from './oms.mjs';
import { getShippingDataset } from './shipping.mjs';
import { createOperatingLocation, deleteOperatingLocation, getOperatingLocations, updateOperatingLocation } from './operating-locations.mjs';
import { TripRoutingError, approveTripRouting, deleteTripRoutingRecords, enqueueTripSummaryVectorIndex, generateTripRoutingRecords, getApprovedTripSummariesMissingMarkdown, getCommittedApprovalAudit, getControlTowerTripAssignment, getExecutiveDashboard, getRouteCustomerOperatorDataset, getTripRoutingDataset, getTripRoutingRecommendationRevision, getTripRoutingReferenceOptions, getTripSummariesMissingEmbeddings, getTripSummaryMarkdown, getTripSummaryMarkdownByTripId, saveTripRoutingRecommendation, saveTripSummaryLlm, saveTripSummaryMarkdown, updateRouteCustomerOperator, updateTripRoutingDetails, updateTripRoutingRecords, withAuthorizedTripEvidence } from './trip-routing.mjs';
import { InvalidExecutiveDashboardCacheError, readExecutiveDashboardCache, saveExecutiveDashboardCache } from './executive-dashboard-cache.mjs';

const require = createRequire(import.meta.url);
const apiPrefix = '/ords/fleetflow/api/v1';
const ociEndpoint = configuredValue(process.env.LLM_ENDPOINT);
const routeAdvisorModel = configuredValue(process.env.ROUTE_ADVISOR_MODEL) || configuredValue(process.env.LLM_MODEL_ID) || configuredValue(process.env.COHERE_MODEL);
const routeAdvisorApiFormat = (configuredValue(process.env.ROUTE_ADVISOR_API_FORMAT) || (/^xai\.grok-/i.test(routeAdvisorModel) ? 'GENERIC' : 'COHEREV2')).toUpperCase();
const grokReportModel = configuredValue(process.env.GROK_REPORT_MODEL) || 'xai.grok-4.20-reasoning';
const tripSummaryEmbeddingModel = configuredValue(process.env.EMBED_MODEL) || 'cohere.embed-english-v3.0';
const tripSummaryEmbeddingDimensions = 1_024;
const ociCompartmentId = configuredValue(process.env.OCI_COMPARTMENT_ID);
const ociEnabled = String(process.env.LLM_POST_PROCESS || 'true').toLowerCase() !== 'false';
const fleetKnowledgeIndexIntervalMs = Math.max(30_000, Number(process.env.FLEET_KNOWLEDGE_INDEX_INTERVAL_MS) || 60_000);
let ociInferenceClient;
const indexing = createIndexingCoordinator();
const routeAdvisorInstructions = `You are the FleetFlow route advisor. Recommend exactly one route from the supplied routeOptions: Primary, Alternative 1, or Alternative 2. Consider every route option's liveWeatherImpact before its service drive time or distance. operationalAllowanceMinutes is a conservative weather-risk advisory, separate from ArcGIS service drive time; never present it as a service ETA. A HIGH weather risk or a barrier is a material drawback even if the route is shortest. Do not assume a route avoids weather that is not represented in its supplied samples.

Use the liveOperationalEvidence in the supplied context as part of the recommendation: route risk from Databricks, customer subscription from Azure SQL, and driver duty/compliance status from MongoDB. A suspended, expired, or unmatched subscription requires renewal or verification before dispatch. An unavailable or non-compliant driver requires an alternate-driver recommendation. A route-risk record is lane-level evidence unless the context says it applies to a particular route; do not claim that it distinguishes alternatives when it does not. Clearly state an unavailable live source instead of inventing a value. Treat selectedRouteId as the operator's current choice and explicitly state whether to retain it or switch to the recommended route.

Return concise Markdown in this structure:
**Recommendation:** <route name>

**Why this route:** <clear reason that compares weather, time, distance, and barriers>

## Live operational evidence
- **Route risk (Databricks):** <risk level/confidence or unavailable>
- **Customer subscription (Azure SQL):** <status or unavailable>
- **Driver status (MongoDB):** <availability, duty/compliance, hours remaining, or unavailable>
- **Operator-selected route:** <retain or change, with reason>

## Route comparison
Use a separate bullet for every supplied route. Each bullet must start with the route name in bold, followed by short labelled values for Live weather, Drive time, Distance, Road condition and transport cost, and Barrier impact.
Never use a Markdown or HTML table. The answer is rendered in a narrow control-tower side panel and must remain easy to scan without horizontal scrolling.
Include all supplied options, using each option's actual weather risk, weather allowance, drive time, distance, roadCondition, ratePerKm, and estimatedTransportCost.

## Trade-offs against the recommendation
- <first non-recommended route>: <+/-N min versus recommended> and <+/-N km versus recommended>; explain the weather or barrier reason.
- <second non-recommended route>: <+/-N min versus recommended> and <+/-N km versus recommended>; explain the weather or barrier reason.

Use + for extra time/distance and - for less time/distance relative to the recommended route. State uncertainty rather than inventing facts.`;

function json(res, statusCode, payload, correlationId) {
  res.writeHead(statusCode, { 'content-type': statusCode >= 400 ? 'application/problem+json; charset=utf-8' : 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-correlation-id', 'x-correlation-id': correlationId });
  res.end(JSON.stringify(statusCode >= 400 ? problem(statusCode, payload, correlationId) : payload));
}

const JSON_LIMIT = 64 * 1024;
const AI_JSON_LIMIT = 512 * 1024;

class RequestBodyError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

async function readBody(req, limit = JSON_LIMIT) {
  const tooLarge = () => new RequestBodyError('The JSON request exceeds the allowed size.', 413, 'REQUEST_TOO_LARGE');
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    if (!/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
      throw new RequestBodyError('A JSON Content-Type is required.', 415, 'UNSUPPORTED_MEDIA_TYPE');
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
}

function routePath(url) {
  const path = url.pathname;
  // Vite proxies the local React client's concise /api/<resource> URLs. Map
  // those to the ORDS-compatible routes that this adapter exposes, while
  // continuing to accept an already-prefixed ORDS route for direct callers.
  if (/^\/api\/ords\/fleetflow\/api\/v1(?:\/|$)/.test(path)) return path.slice(4);
  if (/^\/api(?:\/|$)/.test(path)) return `${apiPrefix}${path.slice(4)}`;
  return path;
}

function configuredValue(value) {
  const text = String(value ?? '').trim();
  return text && !/^<?(?:your_|replace_|<)/i.test(text) && !/<[^>]+>/.test(text) ? text : '';
}

function isAgentAdapterAuthorized(value) {
  const token = configuredValue(process.env.FLEETFLOW_MONGODB_AGENT_BEARER_TOKEN);
  const authorization = Buffer.from(String(value ?? ''));
  const expected = Buffer.from(`Bearer ${token}`);
  if (!token || authorization.length !== expected.length) return false;
  return timingSafeEqual(authorization, expected);
}

function aiAgentTripId(value) {
  const tripId = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(tripId)) return '';
  return tripId;
}

function isGrokModel(model) { return /^xai\.grok-/i.test(model); }

function routeAdvisorConfigured() { return Boolean(ociEnabled && ociEndpoint && routeAdvisorModel && ociCompartmentId && /^(?:GENERIC|COHERE|COHEREV2)$/.test(routeAdvisorApiFormat)); }
function ociGrokReportConfigured() { return Boolean(ociEnabled && ociEndpoint && isGrokModel(grokReportModel) && ociCompartmentId); }
function ociEmbeddingConfigured() { return Boolean(ociEnabled && ociEndpoint && ociCompartmentId); }

function weatherSeverity(sample) {
  const condition = String(sample?.condition || '').toLowerCase(), wind = Number(sample?.wind || 0), temperature = Number(sample?.temperature || 99);
  let score = /storm|thunder|snow|ice|blizzard/.test(condition) ? 3 : /rain|shower|sleet/.test(condition) ? 2 : /fog/.test(condition) ? 1 : 0;
  if (wind >= 30) score += 2; else if (wind >= 20) score += 1;
  if (temperature <= 32) score += 1;
  return score >= 3 ? { level: 'HIGH', allowanceMinutes: 30 } : score >= 2 ? { level: 'MEDIUM', allowanceMinutes: 15 } : score >= 1 ? { level: 'LOW', allowanceMinutes: 5 } : { level: 'LOW', allowanceMinutes: 0 };
}

function assessRouteWeather(route) {
  const samples = Array.isArray(route?.weather) ? route.weather : [];
  const observed = samples.map((sample) => ({ city: String(sample.city || 'Route point'), condition: String(sample.condition || 'Unknown'), windMph: Number(sample.wind || 0), temperatureF: Number(sample.temperature || 0), ...weatherSeverity(sample) }));
  const weatherUnavailable = !samples.length || samples.every((sample) => /unavailable|unknown/i.test(String(sample?.condition || '')));
  const severity = observed.reduce((highest, sample) => highest === 'HIGH' || sample.level === highest ? highest : sample.level === 'HIGH' || sample.level === 'MEDIUM' && highest === 'LOW' ? sample.level : highest, 'LOW');
  const affectedLocations = observed.filter((sample) => sample.allowanceMinutes > 0);
  const operationalAllowanceMinutes = Math.min(90, affectedLocations.reduce((total, sample) => total + sample.allowanceMinutes, 0));
  return {
    riskLevel: weatherUnavailable ? 'UNKNOWN' : severity,
    observedLocations: observed,
    affectedLocations,
    operationalAllowanceMinutes,
    serviceDriveTimeMinutes: Number(route?.durationMinutes || 0),
    weatherAdjustedOperationalMinutes: Number(route?.durationMinutes || 0) + operationalAllowanceMinutes,
    note: weatherUnavailable ? 'Live weather was unavailable for this route. Treat weather risk as unknown and verify it before dispatch.' : 'Operational allowance is a conservative weather-risk advisory and does not change the ArcGIS route-service drive time.',
  };
}

function buildRouteAdvisorContext(route) {
  const suppliedRoutes = Array.isArray(route?.advisorRoutes) && route.advisorRoutes.length ? route.advisorRoutes : [route];
  const routeOptions = suppliedRoutes.map((option, index) => {
    const routeId = String(option?.routeId ?? option?.id ?? (index === 0 ? 'primary' : `alternative-${index}`));
    const routeName = String(option?.routeName ?? option?.name ?? (index === 0 ? 'Primary route' : `Alternative ${index}`));
    const weather = Array.isArray(option?.weather) ? option.weather : [];
    const weatherInput = { ...option, weather };
    const transportCost = calculateRoadTransportCost({ distanceKm: option?.distanceKm, barrierCount: option?.barrierCount });
    return {
      routeId,
      routeName,
      distanceKm: Number(option?.distanceKm || 0),
      durationMinutes: Number(option?.durationMinutes || 0),
      barrierCount: Number(option?.barrierCount || 0),
      ...transportCost,
      weather,
      liveWeatherImpact: assessRouteWeather(weatherInput),
    };
  });
  return {
    tripId: route?.tripId,
    origin: route?.origin,
    destination: route?.destination,
    selectedRouteId: route?.selectedRouteId ?? route?.routeId,
    selectedRouteName: route?.selectedRouteName ?? route?.routeName,
    routeOptions,

  };
}

function expandHome(filePath) {
  if (filePath === '~') return homedir();
  return filePath?.startsWith('~/') ? join(homedir(), filePath.slice(2)) : filePath;
}

function parseOciConfig(content) {
  return content.split(/\r?\n/).reduce((values, line) => {
    const trimmed = line.trim(), index = trimmed.indexOf('=');
    if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('[') && index > 0) values[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
    return values;
  }, {});
}

function ociAuthConfig() {
  const configuredType = String(process.env.OCI_AUTH_TYPE || 'config_file').trim();
  const hasConfigPath = configuredType.includes('/') || configuredType.includes('\\');
  return {
    authType: hasConfigPath ? 'config_file' : configuredType.toLowerCase(),
    configFile: expandHome(hasConfigPath ? configuredType : process.env.OCI_CONFIG_FILE || join('~', '.oci', 'config')),
    profile: String(process.env.OCI_PROFILE || 'DEFAULT').trim() || 'DEFAULT',
  };
}

function configFileAuthProvider(common, configFile, profile) {
  const resolvedConfigFile = expandHome(configFile);
  const content = existsSync(resolvedConfigFile) ? readFileSync(resolvedConfigFile, 'utf8') : '';
  if (/^\s*\[[^\]]+\]/m.test(content)) return new common.ConfigFileAuthenticationDetailsProvider(resolvedConfigFile, profile);
  const values = parseOciConfig(content), missing = ['tenancy', 'user', 'fingerprint', 'key_file', 'region'].filter((key) => !values[key]);
  if (missing.length) throw new Error(`OCI config is missing required values: ${missing.join(', ')}`);
  const privateKey = readFileSync(expandHome(values.key_file), 'utf8');
  const region = common.Region.fromRegionId(values.region) || values.region;
  return new common.SimpleAuthenticationDetailsProvider(values.tenancy, values.user, values.fingerprint, privateKey, values.pass_phrase || values.passphrase || null, region);
}

function getOciInferenceClient() {
  if (ociInferenceClient) return ociInferenceClient;
  let common, generativeaiinference;
  try { common = require('oci-common'); generativeaiinference = require('oci-generativeaiinference'); } catch { throw new Error('OCI SDK is unavailable. Run npm install before starting the API.'); }
  const { authType, configFile, profile } = ociAuthConfig();
  const authenticationDetailsProvider = authType === 'instance_principal'
    ? new common.InstancePrincipalsAuthenticationDetailsProviderBuilder().build()
    : authType === 'resource_principal'
      ? new common.ResourcePrincipalAuthenticationDetailsProvider()
      : configFileAuthProvider(common, configFile, profile);
  ociInferenceClient = new generativeaiinference.GenerativeAiInferenceClient({ authenticationDetailsProvider });
  ociInferenceClient.endpoint = ociEndpoint;
  return ociInferenceClient;
}

function ociChatText(chatResult) {
  const response = chatResult?.chatResponse, choices = response?.choices;
  if (Array.isArray(choices)) return choices.map((choice) => choice?.message?.content ?? choice?.message?.text ?? '').flatMap((content) => Array.isArray(content) ? content.map((item) => item?.text ?? item?.content ?? '') : [content]).filter(Boolean).join('\n').trim();
  if (Array.isArray(response?.message?.content)) return response.message.content.map((item) => item?.text ?? '').filter(Boolean).join('\n').trim();
  return typeof response?.text === 'string' ? response.text.trim() : '';
}

async function requestOciRouteAdvisor(route) {
  const client = getOciInferenceClient();
  const response = await client.chat({ chatDetails: {
    compartmentId: ociCompartmentId,
    servingMode: { servingType: 'ON_DEMAND', modelId: routeAdvisorModel },
    chatRequest: {
      apiFormat: routeAdvisorApiFormat, temperature: Number(process.env.LLM_TEMPERATURE || 0), maxTokens: Number(process.env.LLM_MAX_TOKENS || 420),
      messages: [
        { role: 'SYSTEM', content: [{ type: 'TEXT', text: routeAdvisorInstructions }] },
        { role: 'USER', content: [{ type: 'TEXT', text: JSON.stringify(route) }] },
      ],
    },
  } });
  const answer = ociChatText(response?.chatResult);
  if (!answer) throw new Error('OCI Generative AI returned no route recommendation.');
  return { answer, model: routeAdvisorModel, provider: 'OCI Generative AI' };
}

const grokReportInstructions = `You are Grok, a logistics-report editor for FleetFlow. Transform the supplied AI Agent Review Markdown into a polished, executive-ready trip approval report.

Preserve every factual value, customer status, risk level, confidence, driver recommendation, selected route, and approver comment exactly as supplied. Do not invent, omit, recalculate, or reinterpret data. Do not add a disclaimer or mention this instruction.

Return Markdown only. Use a clear report title, a compact executive snapshot, descriptive section headings, concise bullets, and visual callouts using plain Markdown. Keep the sections for Best route recommendation, Route Risk, Customer Subscription, Driver Status Recommendation, Route Comparison, Route to Approve, and Approver Comments. Highlight HIGH risk and suspended or expired subscriptions prominently when present. Never use HTML or Markdown tables.`;

async function requestOciGrokReport(markdown) {
  const client = getOciInferenceClient();
  const response = await client.chat({ chatDetails: {
    compartmentId: ociCompartmentId,
    servingMode: { servingType: 'ON_DEMAND', modelId: grokReportModel },
    chatRequest: {
      apiFormat: 'GENERIC', temperature: Number(process.env.GROK_REPORT_TEMPERATURE || 0.1), maxTokens: Number(process.env.GROK_REPORT_MAX_TOKENS || 4_500),
      messages: [
        { role: 'SYSTEM', content: [{ type: 'TEXT', text: grokReportInstructions }] },
        { role: 'USER', content: [{ type: 'TEXT', text: markdown }] },
      ],
    },
  } });
  const reportMarkdown = ociChatText(response?.chatResult).replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  if (!reportMarkdown) throw new Error('OCI Generative AI returned no formatted trip report.');
  return { reportMarkdown, model: grokReportModel, provider: 'OCI Generative AI · xAI Grok' };
}

async function requestOciTextEmbedding(markdown, inputType) {
  const response = await getOciInferenceClient().embedText({ embedTextDetails: {
    compartmentId: ociCompartmentId,
    servingMode: { servingType: 'ON_DEMAND', modelId: tripSummaryEmbeddingModel },
    inputs: [markdown],
    inputType,
    outputDimensions: tripSummaryEmbeddingDimensions,
    truncate: 'END',
  } });
  const embedding = response?.embedTextResult?.embeddings?.[0];
  if (!Array.isArray(embedding) || embedding.length !== 1_024 || embedding.some((item) => !Number.isFinite(item))) {
    throw new Error('OCI Generative AI returned an invalid text embedding.');
  }
  return embedding;
}

function logApprovalEvent(event, trace, tripRoutingId, outcome, error) {
  const actorId = trace.actor && trace.secret
    ? createHmac('sha256', trace.secret).update('fleetflow:audit:' + trace.actor.trim().toLowerCase()).digest('hex').slice(0, 32)
    : undefined;
  const record = {
    event, correlationId: trace.correlationId, tripRoutingId, outcome, actorId, trigger: trace.trigger,
    decisionId: tripRoutingId === undefined ? undefined : `DEC-${tripRoutingId}`, code: error && publicFailure(error).code,
  };
  (error ? console.warn : console.info)(JSON.stringify(record));
}

function operatorTrace(req, correlationId) {
  return { correlationId, secret: req.app.locals.approvalSecret, actor: req.session?.user?.profile?.username, trigger: 'operator' };
}

async function queueTripSummaryEmbedding({ tripId, tripRoutingId }, trace, background = false) {
  const event = background || trace.trigger === 'manual' ? 'approval.vector_reconciliation' : 'approval.vector_queue';
  try {
    const outcome = await indexing.enqueue(tripId, () => enqueueTripSummaryVectorIndex(tripId, process.env, background));
    logApprovalEvent(event, trace, tripRoutingId, outcome);
    return outcome;
  } catch (error) {
    logApprovalEvent(event, trace, tripRoutingId, 'pending_retry', error);
    return 'pending_retry';
  }
}

async function approveWithAudit(approval, trace) {
  const tripRouting = await approveTripRouting(approval);
  logApprovalEvent('approval.receipt', { ...trace, actor: tripRouting.approvedBy || trace.actor },
    tripRouting.tripRoutingId, tripRouting.replayed ? 'replayed' : 'committed');
  return tripRouting;
}

async function approveAiAgentReview(approval, trace) {
  const tripRouting = await approveWithAudit(approval, trace);
  if (!tripRouting.replayed) await queueTripSummaryEmbedding(tripRouting, { ...trace, actor: tripRouting.approvedBy || trace.actor });
  return { tripRouting, markdownStatus: 'SAVED', embeddingStatus: 'PENDING' };
}

function reviewedApproval(req, body, approval) {
  const tripSummaryMarkdown = approvalReportFromEvidence(
    req.app.locals.approvalSecret, req.session?.user?.profile?.subject, {
      ...approval, approvalProof: body.approvalProof, reviewAnswer: body.reviewAnswer, routeEstimate: body.routeEstimate,
    },
  );
  return { ...approval, tripSummaryMarkdown };
}

async function reindexTripSummaries(background, trace, stopped) {
  let repairedMarkdownCount = 0;
  let indexedCount = 0;
  let deferredCount = 0;
  let failedCount = 0;
  const missingMarkdown = await getApprovedTripSummariesMissingMarkdown();
  for (const summary of missingMarkdown) {
    if (stopped()) break;
    try {
      await saveTripSummaryMarkdown({ tripId: summary.tripId, tripSummaryMarkdown: summary.markdown, approverComments: summary.approverComments });
      repairedMarkdownCount++;
    } catch (error) {
      failedCount++;
      logApprovalEvent('approval.markdown_recovery', trace, summary.tripRoutingId, 'pending_retry', error);
    }
  }
  const summaries = stopped() ? [] : await getTripSummariesMissingEmbeddings();
  for (const summary of summaries) {
    if (stopped()) break;
    const outcome = await queueTripSummaryEmbedding(summary, { ...trace, actor: summary.approvedBy || trace.actor }, background);
    if (outcome === 'queued') indexedCount++;
    else if (outcome === 'pending_retry') failedCount++;
    else deferredCount++;
  }
  return { repairedMarkdownCount, indexedCount, deferredCount, failedCount, embeddingModel: tripSummaryEmbeddingModel, embeddingStatus: 'PENDING' };
}

export function startFleetKnowledgeIndexScheduler(secret) {
  const runScheduledIndexing = () => {
    const trace = { correlationId: randomUUID(), secret, trigger: 'scheduled' };
    const batch = indexing.startBatch(stopped => runWithIdentity({ workload: true }, () => reindexTripSummaries(true, trace, stopped)));
    void batch?.catch(error => logApprovalEvent('approval.vector_cycle', trace, undefined, 'degraded', error));
  };
  const timer = setInterval(runScheduledIndexing, fleetKnowledgeIndexIntervalMs);
  timer.unref();
  runScheduledIndexing();
  return () => {
    clearInterval(timer);
    return indexing.stop();
  };
}

export async function handleFleetFlowRequest(req, res) {
  const correlationId = res.locals?.correlationId || `local-${randomUUID()}`;
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,authorization,x-correlation-id', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS' }); return res.end(); }
  const url = new URL(req.originalUrl, 'http://localhost');
  const path = routePath(url);
  const demoFixtures = res.locals?.demoFixtures === true;
  const demoUnavailable = () => json(res, 404, { title: 'Demonstration data is unavailable', code: 'DEMO_FEATURE_UNAVAILABLE' }, correlationId);
  try {
    const permission = sharedDatasetPermission(req.method, path.slice(apiPrefix.length));
    if (permission && !res.locals?.canAccessSharedDataset?.(req.session?.user, permission)) {
      return json(res, 403, { title: 'This shared dataset is unavailable to the signed-in operator.', code: 'SHARED_DATASET_DENIED' }, correlationId);
    }
    if (req.method === 'GET' && permission && url.searchParams.get('catalogPage') === '1') {
      const controller = new AbortController();
      const abort = () => controller.abort();
      res.once('close', abort);
      try {
        const data = await getCatalogPage(path.slice(apiPrefix.length), url, { signal: controller.signal });
        if (!controller.signal.aborted) return json(res, 200, { ...data, correlationId }, correlationId);
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally { res.off('close', abort); }
      return;
    }
    if (req.method === 'GET' && path === `${apiPrefix}/control-tower/summary`) return json(res, 200, demoFixtures ? { ...getSummary(), dataMode: 'demo' }
      : { dataMode: 'operational', kpis: null, trips: [], sourceHealth: [], tenant: null }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/dashboard/executive/cache`) {
      const cachedDashboard = await readExecutiveDashboardCache(req.session?.user?.profile?.subject);
      if (!cachedDashboard) return json(res, 404, { title: 'Executive Dashboard cache not found', status: 404, code: 'EXECUTIVE_DASHBOARD_CACHE_MISS', correlationId }, correlationId);
      return json(res, 200, { ...cachedDashboard, correlationId }, correlationId);
    }
    if (req.method === 'POST' && path === `${apiPrefix}/dashboard/executive/cache`) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, code: 'EXECUTIVE_DASHBOARD_CACHE_INVALID_INPUT', correlationId }, correlationId);
      try {
        return json(res, 200, { ...await saveExecutiveDashboardCache(body, req.session?.user?.profile?.subject), correlationId }, correlationId);
      } catch (error) {
        if (!(error instanceof InvalidExecutiveDashboardCacheError)) throw error;
        return json(res, 400, { title: 'Invalid Executive Dashboard cache payload', status: 400, code: 'EXECUTIVE_DASHBOARD_CACHE_INVALID_INPUT', correlationId }, correlationId);
      }
    }
    if (req.method === 'GET' && path === `${apiPrefix}/dashboard/executive`) return json(res, 200, { ...await getExecutiveDashboard(), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/crm/customer-accounts`) return json(res, 200, { ...await getCrmDataset('accounts'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/crm/customer-accounts/subscription`) {
      const evidence = await withAuthorizedTripEvidence(url.searchParams.get('tripId'), req.app.locals.tripEvidence.subscription);
      return json(res, 200, { ...evidence, correlationId }, correlationId);
    }
    if (req.method === 'POST' && path === `${apiPrefix}/crm/customer-accounts/randomize-names`) return json(res, 200, { ...await randomizeCustomerAccountNames(), correlationId }, correlationId);
    if (req.method === 'DELETE' && path === `${apiPrefix}/crm/customer-accounts`) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      return json(res, 200, { ...await deleteCustomerAccounts(body.customerIds), correlationId }, correlationId);
    }
    const customerAccountMatch = path.match(new RegExp(`^${apiPrefix}/crm/customer-accounts/([^/]+)$`));
    if (req.method === 'PUT' && customerAccountMatch) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      return json(res, 200, { record: await updateCustomerAccount(decodeURIComponent(customerAccountMatch[1]), body), correlationId }, correlationId);
    }
    if (req.method === 'GET' && path === `${apiPrefix}/crm/sales-orders`) return json(res, 200, { ...await getCrmDataset('sales-orders'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/oms/sales-orders`) return json(res, 200, { ...await getOmsDataset('sales-orders'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/oms/order-lines`) return json(res, 200, { ...await getOmsDataset('order-lines'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/oms/delivery-commitments`) return json(res, 200, { ...await getOmsDataset('delivery-commitments'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/shipping/inventory`) return json(res, 200, { ...await getShippingDataset('inventory'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/shipping/operating-locations`) return json(res, 200, { ...await getOperatingLocations(), correlationId }, correlationId);
    if (req.method === 'POST' && path === `${apiPrefix}/shipping/operating-locations`) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      return json(res, 201, { record: await createOperatingLocation(body), correlationId }, correlationId);
    }
    const operatingLocationMatch = path.match(new RegExp(`^${apiPrefix}/shipping/operating-locations/(\\d+)$`));
    if (req.method === 'PUT' && operatingLocationMatch) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      return json(res, 200, { record: await updateOperatingLocation(Number(operatingLocationMatch[1]), body), correlationId }, correlationId);
    }
    if (req.method === 'DELETE' && operatingLocationMatch) return json(res, 200, { ...await deleteOperatingLocation(Number(operatingLocationMatch[1])), correlationId }, correlationId);
    if (req.method === 'POST' && path === `${apiPrefix}/shipping/route-selected/generate`) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      const records = await generateTripRoutingRecords({ count: body.count ?? 10 });
      return json(res, 201, { records, count: records.length, correlationId }, correlationId);
    }
    if (req.method === 'PATCH' && path === `${apiPrefix}/shipping/route-selected`) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      const records = await updateTripRoutingRecords(body);
      return json(res, 200, { records, updatedCount: records.length, correlationId }, correlationId);
    }
    if (req.method === 'DELETE' && path === `${apiPrefix}/shipping/route-selected`) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      return json(res, 200, { ...await deleteTripRoutingRecords(body.tripRoutingIds, process.env, body.expectedRevisions), correlationId }, correlationId);
    }
    if (req.method === 'GET' && path === `${apiPrefix}/shipping/route-selected`) return json(res, 200, { ...await getTripRoutingDataset(), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/shipping/route-selected/options`) return json(res, 200, { ...await getTripRoutingReferenceOptions(), correlationId }, correlationId);
    const aiAgentReviewApprovalMatch = path.match(new RegExp(`^${apiPrefix}/shipping/route-selected/(\\d+)/ai-agent-approval$`));
    if (req.method === 'POST' && aiAgentReviewApprovalMatch) {
      const body = await readBody(req, AI_JSON_LIMIT);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      if (typeof body.tripId !== 'string' || typeof body.selectedRoute !== 'string' || typeof body.approverComments !== 'string') return json(res, 400, { title: 'AI Agent Review approval data is incomplete', status: 400, code: 'TRIP_ROUTING_INVALID_INPUT', correlationId }, correlationId);
      const approval = await approveAiAgentReview(reviewedApproval(req, body, {
        tripRoutingId: Number(aiAgentReviewApprovalMatch[1]),
        tripId: body.tripId,
        selectedRoute: body.selectedRoute,
        approverComments: body.approverComments,
        expectedRevision: body.expectedRevision,
        idempotencyKey: body.idempotencyKey,
      }), operatorTrace(req, correlationId));
      return json(res, 200, { ...approval, correlationId }, correlationId);
    }
    const fleetKnowledgeEvidenceMatch = path.match(new RegExp(`^${apiPrefix}/shipping/trip-summary/([^/]+)$`));
    if (req.method === 'GET' && fleetKnowledgeEvidenceMatch) return json(res, 200, { ...await getTripSummaryMarkdownByTripId(decodeURIComponent(fleetKnowledgeEvidenceMatch[1])), correlationId }, correlationId);
    const tripSummaryFormatMatch = path.match(new RegExp(`^${apiPrefix}/shipping/route-selected/(\\d+)/trip-summary/format$`));
    if (req.method === 'POST' && tripSummaryFormatMatch) {
      const summary = await getTripSummaryMarkdown(Number(tripSummaryFormatMatch[1]));
      if (summary.formattedMarkdown) return json(res, 200, { tripId: summary.tripId, reportMarkdown: summary.formattedMarkdown, model: 'FLEETFLOW_TRIP_STATUS_AGENT', provider: 'Oracle Autonomous AI Database · FleetFlow Trip Status Agent', cached: true, correlationId }, correlationId);
      if (!ociGrokReportConfigured()) return json(res, 503, { title: 'Grok trip-report formatting is not configured', status: 503, code: 'GROK_REPORT_UNAVAILABLE', detail: 'Configure OCI Generative AI access and GROK_REPORT_MODEL (or use the default xai.grok-4.20-reasoning) on the local API server.', correlationId }, correlationId);
      try {
        const formattedReport = await requestOciGrokReport(summary.markdown);
        const reportMarkdown = await saveTripSummaryLlm(summary.tripId, formattedReport.reportMarkdown);
        return json(res, 200, { tripId: summary.tripId, ...formattedReport, reportMarkdown, cached: false, correlationId }, correlationId);
      } catch (error) {
        return json(res, 502, { title: 'Grok trip-report formatting failed', status: 502, code: 'GROK_REPORT_REQUEST_FAILED', detail: 'OCI Generative AI could not format the AI Agent Review report. Verify xAI Grok model access for the configured OCI principal and retry.', correlationId }, correlationId);
      }
    }
    if (req.method === 'POST' && path === `${apiPrefix}/fleet/knowledge-chat/reindex`) {
      try {
        const trace = { ...operatorTrace(req, correlationId), trigger: 'manual' };
        const batch = indexing.startBatch(stopped => reindexTripSummaries(false, trace, stopped));
        if (!batch) return json(res, 409, { title: 'Fleet Knowledge indexing is already running or shutting down.', code: 'INDEXING_BUSY' }, correlationId);
        return json(res, 200, { ...await batch, correlationId }, correlationId);
      } catch (error) {
        if (error instanceof TripRoutingError) throw error;
        return json(res, 502, { title: 'Fleet Knowledge indexing failed', status: 502, code: 'FLEET_KNOWLEDGE_INDEXING_FAILED', detail: 'FleetFlow could not create and store an AI Agent Review vector. Verify OCI Generative AI access and retry.', correlationId }, correlationId);
      }
    }
    const routeSelectedMatch = path.match(new RegExp(`^${apiPrefix}/shipping/route-selected/(\\d+)$`));
    if (req.method === 'PUT' && routeSelectedMatch) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      const record = await updateTripRoutingDetails({ ...body, tripRoutingId: Number(routeSelectedMatch[1]) });
      return json(res, 200, { record, correlationId }, correlationId);
    }
    if (req.method === 'GET' && path === `${apiPrefix}/kpis/cost-kpi`) return json(res, 200, { ...await getDatabricksDataset('cost-kpis'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/kpis/risk-features`) return json(res, 200, { ...await getDatabricksDataset('risk-features'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/kpis/risk-features/route`) {
      const evidence = await withAuthorizedTripEvidence(url.searchParams.get('tripId'), trip => getRiskFeatureRouteEvidence(trip.source_location, trip.destination));
      return json(res, 200, { ...evidence, correlationId }, correlationId);
    }
    if (req.method === 'DELETE' && path === `${apiPrefix}/kpis/risk-features`) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      return json(res, 200, { ...await deleteRiskFeatures(body.featureIds), correlationId }, correlationId);
    }
    const riskFeatureMatch = path.match(new RegExp(`^${apiPrefix}/kpis/risk-features/([^/]+)$`));
    if (req.method === 'PUT' && riskFeatureMatch) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      return json(res, 200, { record: await updateRiskFeature(decodeURIComponent(riskFeatureMatch[1]), body), correlationId }, correlationId);
    }
    if (req.method === 'GET' && path === `${apiPrefix}/fleet/overview`) return json(res, 200, { ...await getFleetOverview(), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/fleet/customer-operators`) return json(res, 200, { ...await getRouteCustomerOperatorDataset(), correlationId }, correlationId);
    const customerOperatorMatch = path.match(new RegExp(`^${apiPrefix}/fleet/customer-operators/(\\d+)$`));
    if (req.method === 'PUT' && customerOperatorMatch) {
      const body = await readBody(req);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      return json(res, 200, { ...await updateRouteCustomerOperator(Number(customerOperatorMatch[1]), body.operatorName), correlationId }, correlationId);
    }
    if (req.method === 'GET' && path === `${apiPrefix}/fleet/vehicle-positions`) return json(res, 200, { ...await getMongoDataset('vehicle-positions'), correlationId }, correlationId);
    if (req.method === 'POST' && path === `${apiPrefix}/fleet/ai-agent/mongodb-driver-status`) {
      if (!configuredValue(process.env.FLEETFLOW_MONGODB_AGENT_BEARER_TOKEN)) return json(res, 503, { title: 'MongoDB agent adapter is not configured', status: 503, code: 'MONGODB_AGENT_ADAPTER_CONFIGURATION_REQUIRED', correlationId }, correlationId);
      if (!isAgentAdapterAuthorized(req.headers.authorization)) return json(res, 401, { title: 'MongoDB agent adapter authorization failed', status: 401, code: 'MONGODB_AGENT_ADAPTER_UNAUTHORIZED', correlationId }, correlationId);
      if (!configuredValue(process.env.FLEETFLOW_DRIVER_ADAPTER_PASSWORD) && !configuredValue(process.env.DDS_LOCAL_USER_PASSWORD)) return json(res, 503, { title: 'MongoDB agent local database identity is not configured', status: 503, code: 'MONGODB_AGENT_ADAPTER_CONFIGURATION_REQUIRED', correlationId }, correlationId);
      const body = await readBody(req);
      const tripId = aiAgentTripId(body?.tripId);
      const driverName = String(body?.driverName ?? '').trim();
      if (!body || !tripId || !driverName) return json(res, 400, { title: 'Trip ID and driver name are required', status: 400, code: 'MONGODB_AGENT_ADAPTER_INVALID_INPUT', correlationId }, correlationId);
      const driverStatus = await runWithIdentity(
        { endUserName: 'FF_DRIVER_ADAPTER', expiresAt: Date.now() + 60_000 },
        () => getDriverAdapterStatus(driverName),
      );
      return json(res, 200, {
        status: driverStatus.resolution === 'MATCHED' ? 'AVAILABLE' : 'UNAVAILABLE',
        source: 'Oracle Autonomous AI Database · MONGODB_ATLAS_LINK_CO2 → MongoDB Atlas · fleetflow_execution',
        tripId,
        driverStatus,
        fetchedAt: new Date().toISOString(),
        correlationId,
      }, correlationId);
    }
    const driverDispatchStatusMatch = path.match(new RegExp(`^${apiPrefix}/fleet/driver-statuses/driver/([^/]+)$`));
    if (req.method === 'GET' && driverDispatchStatusMatch) {
      const evidence = await withAuthorizedTripEvidence(url.searchParams.get('tripId'), req.app.locals.tripEvidence.driverStatus);
      return json(res, 200, { ...evidence, correlationId }, correlationId);
    }
    const driverStatusWriteMatch = path.match(new RegExp(`^${apiPrefix}/fleet/driver-statuses/([^/]+)$`));
    if ((req.method === 'PUT' || req.method === 'DELETE') && driverStatusWriteMatch) {
      return json(res, 405, { title: 'Driver Status is read-only', detail: 'MongoDB writes are disabled. FleetFlow accesses Driver Status records through the read-only Oracle database-link architecture.', status: 405, code: 'MONGODB_READ_ONLY', correlationId }, correlationId);
    }
    if (req.method === 'GET' && path === `${apiPrefix}/fleet/driver-statuses`) return json(res, 200, { ...await getMongoDataset('driver-statuses'), correlationId }, correlationId);
    if (req.method === 'GET' && path === `${apiPrefix}/fleet/iot-telemetry`) return json(res, 200, { ...await getMongoDataset('iot-telemetry'), correlationId }, correlationId);
    const dispatchAssignmentMatch = path.match(new RegExp(`^${apiPrefix}/trips/([^/]+)/dispatch-assignment$`));
    if (req.method === 'GET' && dispatchAssignmentMatch) {
      const tripId = decodeURIComponent(dispatchAssignmentMatch[1]);
      const assignment = await getControlTowerTripAssignment(tripId, process.env, {
        allowFixture: demoFixtures && trips.some(trip => trip.tripId === tripId),
      });
      return json(res, 200, { ...assignment, correlationId }, correlationId);
    }
    const tripMatch = path.match(new RegExp(`^${apiPrefix}/trips/([^/]+)/(context|options)$`));
    if (req.method === 'GET' && tripMatch) {
      if (!demoFixtures) return demoUnavailable();
      const trip = trips.find((item) => item.tripId === tripMatch[1]);
      if (!trip) return json(res, 404, { title: 'Trip not found', status: 404, correlationId }, correlationId);
      if (tripMatch[2] === 'context') return json(res, 200, { trip, tenant, sourceEnvelope: { sourceTimestamp: '2026-08-31T09:43:11Z', freshnessStatus: 'FRESH', qualityStatus: 'VALID', lineage: ['ATP-TMS', 'MongoDB', 'Azure-OMS'] }, correlationId }, correlationId);
      const recommendation = [...recommendations.values()].find((item) => item.tripId === trip.tripId);
      return json(res, 200, recommendation ? { ...recommendation, correlationId } : { status: 'INSUFFICIENT_DATA', options: [], correlationId }, correlationId);
    }
    const recMatch = path.match(new RegExp(`^${apiPrefix}/recommendations/([^/]+)/approval$`));
    if (req.method === 'POST' && recMatch) {
      if (!demoFixtures) return demoUnavailable();
      const body = await readBody(req, AI_JSON_LIMIT);
      if (!body) return json(res, 400, { title: 'Malformed JSON', status: 400, correlationId }, correlationId);
      if (body.decision === 'APPROVE' && (!body.tripRoutingId || !body.selectedRoute)) return json(res, 400, { title: 'Trip Routing record and selected route are required', status: 400, code: 'TRIP_ROUTING_INVALID_INPUT', correlationId }, correlationId);
      if (body.reviewMode !== undefined && body.reviewMode !== 'AI_AGENT_REVIEW') return json(res, 400, { title: 'Invalid approval review mode', status: 400, code: 'TRIP_ROUTING_INVALID_INPUT', correlationId }, correlationId);
      const recommendationId = recMatch[1];
      if (body.decision !== 'APPROVE') {
        const result = submitApproval(recommendationId, body, correlationId, req.session?.user?.profile?.subject);
        return json(res, result.statusCode, result.body, correlationId);
      }
      const validation = validateApproval(recommendationId, body, correlationId);
      if (validation.error) return json(res, validation.error.statusCode, validation.error.body, correlationId);
      const operation = `recommendation-approval:${recommendationId}`;
      const approval = {
        tripRoutingId: Number(body.tripRoutingId),
        tripId: validation.recommendation.tripId,
        selectedRoute: body.selectedRoute,
        approverComments: body.approverComments ?? body.comment,
        expectedRevision: body.expectedRevision,
        idempotencyKey: body.idempotencyKey,
        receiptContext: [body.revision, body.selectedOptionId, body.reviewMode, body.comment],
        operation,
      };
      const trace = operatorTrace(req, correlationId);
      const saved = body.reviewMode === 'AI_AGENT_REVIEW'
        ? await approveAiAgentReview(reviewedApproval(req, body, approval), trace)
        : { tripRouting: await approveWithAudit(approval, trace) };
      // Derive the public decision identifiers from the committed routing row.
      const decisionKey = saved.tripRouting.tripRoutingId;
      return json(res, saved.tripRouting.replayed ? 200 : 201, {
        approvalDecisionId: `DEC-${decisionKey}`, approvalRequestId: `APR-${recommendationId}`,
        decision: 'APPROVE', status: 'PROPOSED_CHANGE_CREATED', planChangeRequestId: `PCR-${decisionKey}`,
        ...saved, correlationId,
      }, correlationId);
    }
    const auditMatch = path.match(new RegExp(`^${apiPrefix}/audit/([^/]+)$`));
    if (req.method === 'GET' && auditMatch) {
      if (demoFixtures) return json(res, 200, { decisionId: auditMatch[1], events: audit.filter(event => event.actorId === req.session?.user?.profile?.subject), correlationId }, correlationId);
      const events = await getCommittedApprovalAudit(auditMatch[1]);
      return json(res, 200, { decisionId: auditMatch[1], events, correlationId }, correlationId);
    }
    if (req.method === 'POST' && path === `${apiPrefix}/copilot/query`) {
      if (!demoFixtures) return demoUnavailable();
      const body = await readBody(req);
      if (!body?.question) return json(res, 400, { title: 'Question is required', status: 400, correlationId }, correlationId);
      return json(res, 200, { ...copilotAnswer(body.question, body.tripId), correlationId }, correlationId);
    }
    if (req.method === 'POST' && path === `${apiPrefix}/route-advisor`) {
      const body = await readBody(req, AI_JSON_LIMIT);
      if (!body?.route || typeof body.route !== 'object') return json(res, 400, { title: 'Route details are required', status: 400, correlationId }, correlationId);
      if (!routeAdvisorConfigured()) return json(res, 503, { title: 'Route advisor is not configured', status: 503, code: 'ROUTE_ADVISOR_UNAVAILABLE', detail: 'Configure the server-side route advisor model, API format, and OCI access settings before restarting the local API.', correlationId }, correlationId);
      try {
        const route = buildRouteAdvisorContext(body.route);
        const choices = approvalRouteChoices(route.routeOptions);
        const expectedRevision = await getTripRoutingRecommendationRevision(route.tripId, { allowCreate: demoFixtures });
        if (body.route.expectedRevision !== undefined && body.route.expectedRevision !== expectedRevision) {
          return json(res, 409, { title: 'The trip has changed. Refresh the dispatch queue and try again.', code: 'TRIP_ROUTING_CONFLICT' }, correlationId);
        }
        const result = expectedRevision === undefined
          ? await requestOciRouteAdvisor({ ...route, liveOperationalEvidence: buildLiveOperationalEvidence() })
          : await withAuthorizedTripEvidence(route.tripId, async trip => requestOciRouteAdvisor({
            ...route, origin: trip.source_location, destination: trip.destination,
            liveOperationalEvidence: buildLiveOperationalEvidence(await req.app.locals.tripEvidence.operational(trip)),
          }));
        const tripRouting = await saveTripRoutingRecommendation({
          tripId: route.tripId,
          source: route.origin,
          destination: route.destination,
          recommendationMarkdown: result.answer,
          expectedRevision,
        });
        const evidence = issueApprovalEvidence(req.app.locals.approvalSecret, req.session?.user?.profile?.subject,
          tripRouting, result.answer, choices);
        return json(res, 200, { status: 'OK', weatherImpact: route.routeOptions.map(({ routeId, routeName, liveWeatherImpact }) => ({ routeId, routeName, ...liveWeatherImpact })), ...result, tripRouting, ...evidence, correlationId }, correlationId);
      } catch (error) {
        if (error instanceof TripRoutingError) return json(res, error.statusCode, { title: 'Trip Routing persistence failed', status: error.statusCode, code: error.code, detail: error.message, correlationId }, correlationId);
        const throttled = /throttl|service limit/i.test(String(error?.message || ''));
        return json(res, 502, { title: 'Route advisor request failed', status: 502, code: throttled ? 'OCI_ROUTE_ADVISOR_THROTTLED' : 'OCI_ROUTE_ADVISOR_REQUEST_FAILED', detail: throttled ? 'OCI Generative AI has reached the configured route-advisor model service limit. Retry later or request a service-limit increase.' : 'OCI Generative AI could not complete the route-advisor request. Verify the OCI LLM settings and the configured principal permissions.', correlationId }, correlationId);
      }
    }
    return json(res, 404, { title: 'Not found', status: 404, correlationId }, correlationId);
  } catch (error) {
    if (error instanceof RequestBodyError) {
      res.setHeader('connection', 'close');
      return json(res, error.statusCode, { title: error.message, status: error.statusCode, code: error.code, correlationId }, correlationId);
    }
    const { status, code, title: safeTitle } = publicFailure(error);
    const errorCode = String(error?.code || '');
    const title = status === 500 ? 'Internal server error' : /^TRIP_ROUTING_/.test(errorCode) ? 'Trip Routing persistence error' : /^OPERATING_LOCATIONS_/.test(errorCode) ? 'Oracle Operating Locations error' : /^DATABRICKS_/.test(errorCode) ? 'Oracle DB link source error' : /^MONGODB_/.test(errorCode) ? 'MongoDB source error' : /^SHIPPING_|^ORACLE_/.test(errorCode) ? 'Oracle Shipping source error' : /^OMS_|^AZURE_SQL_/.test(errorCode) ? 'Azure SQL OMS source error' : 'CRM source error';
    return json(res, status, { title, status, code: code || 'ERROR', detail: safeTitle, correlationId }, correlationId);
  }
}

export async function embedKnowledgeQuestion(question) {
  if (!ociEmbeddingConfigured()) throw new Error('Fleet Knowledge embedding is not configured.');
  return { embedding: await requestOciTextEmbedding(question, 'SEARCH_QUERY') };
}
