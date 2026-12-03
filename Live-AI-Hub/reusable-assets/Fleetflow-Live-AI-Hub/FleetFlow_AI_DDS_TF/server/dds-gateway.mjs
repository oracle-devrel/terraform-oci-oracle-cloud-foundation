import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeRequest, problem, publicFailure, requireFleetFlowOrigin } from './http-response.mjs';
import { browserPolicy, summarizeCspReports } from './browser-policy.mjs';
import { sharedDatasetAccess } from './shared-dataset-access.mjs';
import { issueApprovalEvidence } from './approval-evidence.mjs';
import { buildLiveOperationalEvidence, linkedEvidenceIds, tripEvidenceLookups } from './trip-evidence.mjs';
import { mountFrontend } from './frontend.mjs';
import { shutdownServer, ShutdownTimeoutError } from './shutdown.mjs';
import { configureOracle, configureLocalOracle, executeOracleStatements, runWithIdentity } from './end-user-oracle.mjs';
import { handleFleetFlowRequest, embedKnowledgeQuestion, startFleetKnowledgeIndexScheduler } from './server.mjs';
import { runFleetFlowAiAgentReview, runFleetFlowTripStatusAgent, selectAiPolicyUnavailable } from './fleetflow-ai-agent.mjs';
import { ROUTING_REVISION_SQL, TripRoutingError, requestedFleetRoutingId, stripDdsAgentAttribution, getApprovedShipmentOrderDataset, getShipmentOrderPage, getExecutiveDashboard, getOperatorHomeRoutes, confirmShipmentOrder, holdShipmentOrder, generateFleetKnowledgeAnswer, withAuthorizedTripEvidence } from './trip-routing.mjs';

const require = createRequire(import.meta.url);
const dotenv = require('dotenv');
dotenv.config({ path: process.env.DDS_ENV_FILE || resolve(process.cwd(), '.env') });

const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const rateLimit = require('express-rate-limit');
const oracledb = require('oracledb');
const { createLocalJWKSet, jwtVerify } = await import('jose');

const here = dirname(fileURLToPath(import.meta.url));
let databaseToken;
let databaseTokenRequest;
let providerMetadataPromise;
let jwks;
let jwksExpiresAt = 0;
function configured(value) {
  const text = String(value ?? '').trim();
  return text && !/^<?(?:your_|replace_|<)/i.test(text) ? text : '';
}

function required(name) {
  const value = configured(process.env[name]);
  if (!value) throw new Error(`Missing required Deep Data Security environment variable: ${name}`);
  return value;
}

function optional(name) { return configured(process.env[name]) || undefined; }
function withoutTrailingSlash(value) { return value.replace(/\/+$/, ''); }
function enabled(name) { return /^(?:1|true|yes)$/i.test(optional(name) || ''); }

function configuredLimit(name, fallback, maximum) {
  const value = Number(optional(name) ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`${name} must be between 1 and ${maximum}.`);
  return value;
}

function isLoopback(host) {
  return ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(host.toLowerCase());
}

export function loadConfig() {
  const port = Number(optional('PORT') || '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port number.');
  const nodeEnv = optional('NODE_ENV') || 'development';
  const isProduction = nodeEnv === 'production';
  if (optional('FLEETFLOW_INSTANCE_COUNT') && Number(optional('FLEETFLOW_INSTANCE_COUNT')) !== 1) {
    throw new Error('FleetFlow requires one application instance per deployment because DDS sessions and pools are process-local.');
  }
  const listenHost = optional('FLEETFLOW_BIND_HOST') || '127.0.0.1';
  const origin = new URL(optional('APP_ORIGIN') || `http://localhost:${port}`);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('APP_ORIGIN must be an HTTP or HTTPS origin without credentials or a path.');
  }
  const protectedDeployment = isProduction || !isLoopback(listenHost) || !isLoopback(origin.hostname);
  const authDisabled = enabled('FLEETFLOW_DDS_AUTH_DISABLED');
  const demoFixtures = authDisabled || enabled('FLEETFLOW_DEMO_FIXTURES');
  if (demoFixtures && protectedDeployment) throw new Error('FleetFlow demo and authentication bypass modes require a non-production loopback listener.');
  const requestedAuthMode = (optional('FLEETFLOW_DDS_AUTH_MODE') || (authDisabled ? 'bypass' : 'local-direct')).toLowerCase();
  if (!['oci', 'local-direct', 'bypass'].includes(requestedAuthMode)) throw new Error('FLEETFLOW_DDS_AUTH_MODE must be oci, local-direct, or bypass.');
  if (authDisabled && requestedAuthMode !== 'bypass') throw new Error('FLEETFLOW_DDS_AUTH_DISABLED cannot be combined with a non-bypass FLEETFLOW_DDS_AUTH_MODE.');
  if (!authDisabled && requestedAuthMode === 'bypass') throw new Error('FLEETFLOW_DDS_AUTH_MODE=bypass requires FLEETFLOW_DDS_AUTH_DISABLED=true.');
  if (protectedDeployment && origin.protocol !== 'https:') throw new Error('Protected FleetFlow deployments require an HTTPS APP_ORIGIN.');
  const appOrigin = origin.origin;
  const sessionSecret = required('SESSION_SECRET');
  if (sessionSecret.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters.');
  const usesOciAuthentication = requestedAuthMode === 'oci';
  const usesLocalDirectAuthentication = requestedAuthMode === 'local-direct';
  const catalogPolicy = optional('FLEETFLOW_SHARED_DATASET_ACCESS');
  if (protectedDeployment && !catalogPolicy) throw new Error('Protected FleetFlow deployments require an explicit FLEETFLOW_SHARED_DATASET_ACCESS policy.');
  if (protectedDeployment && !enabled('FLEETFLOW_DURABLE_APPROVAL_RECEIPTS')) throw new Error('Protected FleetFlow deployments require FLEETFLOW_DURABLE_APPROVAL_RECEIPTS=true.');
  const canAccessSharedDataset = sharedDatasetAccess(catalogPolicy, {
    allowLocalOperators: !protectedDeployment && usesLocalDirectAuthentication,
  });
  const iamDomainUrl = withoutTrailingSlash(usesOciAuthentication ? required('IAM_DOMAIN_URL') : optional('IAM_DOMAIN_URL') || 'https://authentication-disabled.invalid');
  if (usesOciAuthentication && !iamDomainUrl.startsWith('https://')) throw new Error('IAM_DOMAIN_URL must use HTTPS.');
  const localEndUsers = (optional('FLEETFLOW_DDS_LOCAL_USERS') || 'operator1@mail.com,operator2@mail.com')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (usesLocalDirectAuthentication && (!localEndUsers.length || localEndUsers.some((value) => !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value)))) {
    throw new Error('FLEETFLOW_DDS_LOCAL_USERS must be a comma-separated list of valid email addresses.');
  }
  const dbConnectString = optional('FLEETFLOW_ORACLE_DB_CONNECT') || optional('DB_CONNECT_STRING');
  if (!authDisabled && !dbConnectString) throw new Error('The FleetFlow database service is required.');
  const dbConfigDir = optional('FLEETFLOW_ORACLE_TNS_ADMIN') || optional('DB_CONFIG_DIR');
  const walletLocation = optional('FLEETFLOW_ORACLE_WALLET_LOCATION') || optional('FLEETFLOW_ORACLE_TNS_ADMIN') || optional('DB_WALLET_LOCATION') || dbConfigDir;
  const useFleetPool = optional('FLEETFLOW_DDS_POOL_USER') || optional('FLEETFLOW_DDS_POOL_PASSWORD');
  linkedEvidenceIds(optional('FLEETFLOW_LINKED_EVIDENCE_IDS'));
  const cspMode = optional('FLEETFLOW_CSP_MODE') || (protectedDeployment ? 'enforce' : 'report-only');
  if (!['report-only', 'enforce'].includes(cspMode)) throw new Error('FLEETFLOW_CSP_MODE must be report-only or enforce.');
  const cspConnectOrigins = (optional('FLEETFLOW_CSP_CONNECT_ORIGINS') ?? '').split(',').map(value => value.trim()).filter(Boolean);
  for (const value of cspConnectOrigins) {
    const origin = new URL(value);
    if (origin.protocol !== 'https:' || origin.origin !== value) throw new Error('FLEETFLOW_CSP_CONNECT_ORIGINS requires HTTPS origins without a path.');
  }
  return Object.freeze({
    nodeEnv,
    isProduction,
    protectedDeployment,
    selectAiTeamsEnabled: enabled('FLEETFLOW_SELECT_AI_TEAMS_ENABLED'),
    listenHost,
    authMode: requestedAuthMode,
    authDisabled,
    demoFixtures,
    logRequests: optional('FLEETFLOW_REQUEST_LOGS') ? enabled('FLEETFLOW_REQUEST_LOGS') : nodeEnv === 'production',
    cspMode,
    cspConnectOrigins,
    usesOciAuthentication,
    usesLocalDirectAuthentication,
    canAccessSharedDataset,
    localEndUsers: Object.freeze([...new Set(localEndUsers)]),
    port,
    appOrigin,
    sessionSecret,
    iamDomainUrl,
    oauthClientId: usesOciAuthentication ? required('OAUTH_CLIENT_ID') : optional('OAUTH_CLIENT_ID'),
    oauthClientSecret: usesOciAuthentication ? required('OAUTH_CLIENT_SECRET') : optional('OAUTH_CLIENT_SECRET'),
    oauthRedirectUri: optional('OAUTH_REDIRECT_URI') || `${appOrigin}/auth/callback`,
    oauthPostLogoutRedirectUri: optional('OAUTH_POST_LOGOUT_REDIRECT_URI'),
    oidcScopes: usesOciAuthentication ? required('OIDC_SCOPES') : optional('OIDC_SCOPES'),
    dbResourceScope: usesOciAuthentication ? required('DB_RESOURCE_SCOPE') : optional('DB_RESOURCE_SCOPE'),
    dbConnectString,
    dbConfigDir,
    dbWalletLocation: walletLocation,
    dbWalletPassword: optional('FLEETFLOW_ORACLE_WALLET_PASSWORD') || optional('DB_WALLET_PASSWORD'),
    dbPoolUser: optional(useFleetPool ? 'FLEETFLOW_DDS_POOL_USER' : 'DB_POOL_USER'),
    dbPoolPassword: optional(useFleetPool ? 'FLEETFLOW_DDS_POOL_PASSWORD' : 'DB_POOL_PASSWORD'),
    indexerPassword: optional('FLEETFLOW_INDEXER_PASSWORD') || optional('DDS_LOCAL_USER_PASSWORD'),
    driverAdapterPassword: optional('FLEETFLOW_DRIVER_ADAPTER_PASSWORD') || optional('DDS_LOCAL_USER_PASSWORD'),
    localSessionLimit: configuredLimit('FLEETFLOW_DDS_SESSION_LIMIT', 12, 100),
    localSessionsPerOperator: configuredLimit('FLEETFLOW_DDS_SESSIONS_PER_OPERATOR', 6, 100),
    localLoginConcurrency: configuredLimit('FLEETFLOW_DDS_LOGIN_CONCURRENCY', 3, 20),
  });
}

function encodeBase64Url(value) { return Buffer.from(value).toString('base64url'); }
function newRandomValue() { return encodeBase64Url(randomBytes(32)); }
function codeChallenge(verifier) { return createHash('sha256').update(verifier).digest('base64url'); }

async function getProviderMetadata(config) {
  if (!providerMetadataPromise) {
    providerMetadataPromise = (async () => {
      const response = await fetch(`${config.iamDomainUrl}/.well-known/openid-configuration`);
      if (!response.ok) throw new Error(`Unable to load OCI IAM discovery document (${response.status}).`);
      const metadata = await response.json();
      for (const property of ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
        if (!metadata[property]) throw new Error(`OCI IAM discovery document is missing ${property}.`);
      }
      return metadata;
    })().catch(error => { providerMetadataPromise = undefined; throw error; });
  }
  return providerMetadataPromise;
}

async function getJwks(metadata) {
  if (jwks && Date.now() < jwksExpiresAt) return jwks;
  const response = await fetch(metadata.jwks_uri);
  if (!response.ok) throw new Error(`Unable to load OCI IAM signing keys (${response.status}).`);
  const payload = await response.json();
  if (!Array.isArray(payload.keys) || !payload.keys.length) throw new Error('OCI IAM signing-key response did not contain JWKs.');
  // Oracle IAM may publish optional key_ops that WebCrypto rejects when the
  // same key lists signing verification and RSA encryption operations.
  jwks = createLocalJWKSet({ keys: payload.keys.map(({ key_ops: _ignored, ...key }) => key) });
  jwksExpiresAt = Date.now() + 60 * 60 * 1000;
  return jwks;
}

async function createAuthorizationUrl(config, expressSession) {
  const metadata = await getProviderMetadata(config);
  const state = newRandomValue();
  const nonce = newRandomValue();
  const verifier = newRandomValue();
  expressSession.oauth = { state, nonce, verifier, createdAt: Date.now() };
  const params = new URLSearchParams({
    client_id: config.oauthClientId,
    response_type: 'code',
    redirect_uri: config.oauthRedirectUri,
    scope: config.oidcScopes,
    state,
    nonce,
    code_challenge: codeChallenge(verifier),
    code_challenge_method: 'S256',
  });
  return `${metadata.authorization_endpoint}?${params.toString()}`;
}

async function exchangeAuthorizationCode(config, code, oauthSession) {
  const metadata = await getProviderMetadata(config);
  const credentials = Buffer.from(`${config.oauthClientId}:${config.oauthClientSecret}`).toString('base64');
  const response = await fetch(metadata.token_endpoint, {
    method: 'POST',
    headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: config.oauthRedirectUri, code_verifier: oauthSession.verifier }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token || !payload.id_token) throw new Error(`OCI IAM token exchange failed (${response.status}).`);
  return payload;
}

async function validateIdToken(config, idToken, nonce) {
  const metadata = await getProviderMetadata(config);
  const result = await jwtVerify(idToken, await getJwks(metadata), { issuer: metadata.issuer, audience: config.oauthClientId });
  if (result.payload.nonce !== nonce) throw new Error('OCI IAM ID token nonce did not match the login request.');
  return result.payload;
}

function makeUserProfile(claims) {
  const username = claims.preferred_username || claims['user.name'] || claims.email || claims.sub;
  return { subject: claims.sub, username, displayName: claims.name || username, email: claims.email || null };
}

function poolAttributes(config) {
  const attributes = {
    poolAlias: 'fleetflow-dds', user: config.dbPoolUser, password: config.dbPoolPassword, connectString: config.dbConnectString,
    poolMin: 1, poolMax: 10, poolIncrement: 1, poolPingInterval: 60, queueTimeout: 10_000, stmtCacheSize: 30,
  };
  if (config.dbConfigDir) attributes.configDir = config.dbConfigDir;
  if (config.dbWalletLocation) attributes.walletLocation = config.dbWalletLocation;
  if (config.dbWalletPassword) attributes.walletPassword = config.dbWalletPassword;
  return attributes;
}

const localPools = new Map();
const servicePools = new Map();
// Reservations cover opening, usable and draining pools.
const localReservations = new Map();
const pendingLocalLogins = new Set();
let closingLocalRuntime = false;

class PoolCapacityError extends Error {}
class PoolCloseError extends Error {}

function logPoolCleanupFailure(error) {
  console.warn('Oracle pool cleanup failed:', error.cause?.code || error.code || error.name);
}

async function createLocalPool(config, username, password) {
  const attributes = {
    ...poolAttributes(config),
    user: quoteDirectLocalCredential(username), password,
    poolMin: 0, poolMax: 4, poolTimeout: 120, queueMax: 16, connectTimeout: 10,
  };
  delete attributes.poolAlias;
  const pool = await oracledb.createPool(attributes);
  try {
    const connection = await pool.getConnection();
    try {
      const result = await connection.execute("SELECT CAST(ORA_END_USER_CONTEXT.username AS VARCHAR2(128)) FROM dual");
      if (String(result.rows[0][0]).replaceAll('"', '').toLowerCase() !== username.toLowerCase()) throw new Error('Unexpected database identity.');
    } finally { await connection.close(); }
    return pool;
  } catch (error) {
    try { await pool.close(0); }
    catch (cause) {
      const failure = new PoolCloseError('Could not close the failed Oracle pool.', { cause });
      failure.pool = pool;
      throw failure;
    }
    throw error;
  }
}

export async function closeLocalPool(key) {
  const entry = localPools.get(key);
  if (!entry) return;
  if (entry.closing) return entry.closing;
  entry.usable = false;
  clearTimeout(entry.timer);
  entry.closing = Promise.resolve().then(async () => {
    try {
      if (entry.pool.status !== oracledb.POOL_STATUS_CLOSED) {
        await entry.pool.close(entry.retry ? 0 : 10);
      }
      localPools.delete(key);
      localReservations.delete(key);
      entry.onClosed?.();
    } catch (cause) {
      entry.retry = (entry.retry ?? 0) + 1;
      if (!closingLocalRuntime && entry.retry <= 3) {
        entry.timer = setTimeout(() => { void closeLocalPool(key).catch(logPoolCleanupFailure); }, 5_000 * entry.retry);
        entry.timer.unref();
      }
      throw new PoolCloseError('Could not drain the Oracle session pool.', { cause });
    }
  }).finally(() => { entry.closing = undefined; });
  return entry.closing;
}

export async function createLocalSessionPool(config, username, password, openPool = createLocalPool) {
  const operatorReservations = [...localReservations.values()].filter(name => name === username).length;
  if (closingLocalRuntime || localReservations.size >= (config.localSessionLimit ?? 12)
      || operatorReservations >= (config.localSessionsPerOperator ?? 6)
      || pendingLocalLogins.size >= (config.localLoginConcurrency ?? 3)) {
    throw new PoolCapacityError('Local database session capacity has been reached.');
  }
  const key = newRandomValue();
  localReservations.set(key, username);
  const opening = Promise.resolve().then(() => openPool(config, username, password));
  pendingLocalLogins.add(opening);
  try {
    const pool = await opening;
    const timer = setTimeout(() => { void closeLocalPool(key).catch(logPoolCleanupFailure); }, 60 * 60 * 1000);
    timer.unref();
    localPools.set(key, { pool, username, timer, usable: true });
    if (closingLocalRuntime) {
      await closeLocalPool(key);
      throw new PoolCapacityError('Local database session capacity has been reached.');
    }
    return key;
  } catch (error) {
    if (error.pool) {
      localPools.set(key, { pool: error.pool, username, usable: false, retry: 1 });
      void closeLocalPool(key).catch(logPoolCleanupFailure);
    }
    if (!(error instanceof PoolCloseError)) localReservations.delete(key);
    throw error;
  } finally {
    pendingLocalLogins.delete(opening);
  }
}

async function localPoolForIdentity(config, identity) {
  if (closingLocalRuntime) throw new Error('The local Oracle runtime is shutting down.');
  if (identity.poolKey) {
    const entry = localPools.get(identity.poolKey);
    if (entry?.usable && entry.username === identity.endUserName) return entry.pool;
    throw new Error('The local database session has expired.');
  }
  const name = identity.workload ? 'FF_VECTOR_INDEXER' : identity.endUserName;
  const password = name === 'FF_VECTOR_INDEXER' ? config.indexerPassword
    : name === 'FF_DRIVER_ADAPTER' ? config.driverAdapterPassword : undefined;
  if (!password) throw new Error('The local Oracle service identity is not configured.');
  if (!servicePools.has(name)) {
    const key = newRandomValue();
    const onClosed = () => { if (servicePools.get(name) === opening) servicePools.delete(name); };
    const opening = createLocalPool(config, name, password).then(pool => {
      localPools.set(key, { pool, username: name, usable: true, onClosed });
      return pool;
    }, error => {
      if (error.pool) {
        localPools.set(key, { pool: error.pool, username: name, usable: false, retry: 1, onClosed });
        void closeLocalPool(key).catch(logPoolCleanupFailure);
      } else onClosed();
      throw error;
    });
    servicePools.set(name, opening);
  }
  return servicePools.get(name);
}

async function closeLocalRuntime() {
  closingLocalRuntime = true;
  await Promise.allSettled([...pendingLocalLogins, ...servicePools.values()]);
  const results = await Promise.allSettled([...localPools.keys()].map(closeLocalPool));
  configureOracle(null);
  if (results.some(result => result.status === 'rejected')) throw new PoolCloseError('One or more Oracle pools did not close.');
}

export async function openOracleRuntime(config = loadConfig()) {
  if (config.usesLocalDirectAuthentication) {
    closingLocalRuntime = false;
    configureLocalOracle(identity => localPoolForIdentity(config, identity));
    return { close: closeLocalRuntime };
  }
  // Deep Data Security works in node-oracledb Thin mode. Do not initialize the
  // Thick client in this process.
  if (!config.dbPoolUser || !config.dbPoolPassword) throw new Error('Configure the DDS pool account on the FleetFlow database.');
  const pool = await oracledb.createPool(poolAttributes(config));
  configureOracle(pool, () => getDatabaseAccessToken(config));
  try {
    const rows = await runWithIdentity({ workload: true }, () => executeOracleStatements(
      "SELECT JSON_VALUE(ORA_END_USER_CONTEXT, '$.username') AS actor FROM dual",
    ));
    if (rows[0]?.actor !== 'FF_VECTOR_INDEXER') throw new Error('FleetFlow indexing identity could not be verified.');
    return pool;
  } catch (error) {
    configureOracle(null);
    await pool.close(0);
    throw error;
  }
}

function localDisplayName(username) {
  const knownUsers = {
    'operator1@mail.com': 'Avery Operator 1',
    'operator2@mail.com': 'Morgan Operator 2',
  };
  return knownUsers[username] || username;
}

function quoteDirectLocalCredential(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function getDatabaseAccessToken(config) {
  if (databaseToken && databaseToken.expiresAt > Date.now() + 60_000) return databaseToken.value;
  databaseTokenRequest ??= requestDatabaseAccessToken(config).finally(() => { databaseTokenRequest = undefined; });
  return databaseTokenRequest;
}

async function requestDatabaseAccessToken(config) {
  const now = Date.now();
  const metadata = await getProviderMetadata(config);
  const credentials = Buffer.from(`${config.oauthClientId}:${config.oauthClientSecret}`).toString('base64');
  const response = await fetch(metadata.token_endpoint, {
    method: 'POST', headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: config.dbResourceScope }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    const reason = payload.error_description || payload.error || 'no OAuth error returned';
    throw new Error(`OCI IAM database-token request failed (${response.status}): ${reason}`);
  }
  databaseToken = { value: payload.access_token, expiresAt: now + Number(payload.expires_in || 300) * 1000 };
  return databaseToken.value;
}

const DISPATCH_QUEUE_PAGE_SIZE = 3;
const ROUTE_CUSTOMER_OPERATORS = Object.freeze(['operator1@mail.com', 'operator2@mail.com']);

function dispatchQueuePage(value) {
  const page = Number(value ?? 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 10_000) throw new TripRoutingError('The Dispatch Queue page is invalid.', { statusCode: 400, code: 'TRIP_ROUTING_INVALID_INPUT' });
  return page;
}

function authorizedTripsSql(page) {
  const paged = page !== undefined;
  const pagination = paged ? 'OFFSET :offset ROWS FETCH NEXT :pageSize ROWS ONLY' : '';
  return { sql: `SELECT trip_routing_id AS "trip_routing_id",
       trip_id AS "trip_id",
       source_location AS "source_location",
       destination AS "destination",
       route_customer_id AS "route_customer_id",
       customer_name AS "customer_name",
       operator_name AS "operator_name",
       route_driver_id AS "route_driver_id",
       driver_name AS "driver_name",
       equipment_id AS "equipment_id",
       equipment_name AS "equipment_name",
       equipment_time_sensitive AS "equipment_time_sensitive",
       equipment_quantity AS "equipment_quantity",
       TO_CHAR(shipment_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"') AS "shipment_at",
       selected_route AS "selected_route",
       approver_comments AS "approver_comments",
       approver_comment AS "approver_comment",
       approved_by AS "approved_by",
       TO_CHAR(approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "approved_at",
       dds_agent_id AS "dds_agent_id",
       dds_agent_name AS "dds_agent_name",
       dds_agent_username AS "dds_agent_username",
       TO_CHAR(dds_agent_selected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "dds_agent_selected_at",
       TO_CHAR(recommendation_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "updated_at",
       ${ROUTING_REVISION_SQL} AS "routing_revision",
       trip_status AS "trip_status",
       status AS "status",
       COUNT(*) OVER () AS "total_count"
  FROM fleetflowuser.ff_trip_routing routing
 WHERE EXISTS (SELECT 1 FROM fleetflowuser.ff_route_customers customer
                WHERE customer.route_customer_id = routing.route_customer_id
                  AND LOWER(customer.operator_name) = LOWER(ORA_END_USER_CONTEXT.username))
   ${paged ? "AND status = 'NEW'" : ''}
 ORDER BY CASE WHEN equipment_time_sensitive = 'Y' THEN 0 ELSE 1 END,
          recommendation_updated_at DESC NULLS LAST,
          shipment_at DESC,
          trip_routing_id DESC
 ${pagination}`, binds: paged ? { offset: page * DISPATCH_QUEUE_PAGE_SIZE, pageSize: DISPATCH_QUEUE_PAGE_SIZE } : {} };
}

function authorizedDispatchRecord(row) {
  return {
    tripRoutingId: Number(row.trip_routing_id),
    tripId: String(row.trip_id),
    source: String(row.source_location),
    destination: String(row.destination),
    routeCustomerId: Number(row.route_customer_id),
    customerName: String(row.customer_name),
    operatorName: String(row.operator_name),
    routeDriverId: Number(row.route_driver_id),
    driverName: String(row.driver_name),
    equipmentId: Number(row.equipment_id),
    equipmentName: String(row.equipment_name),
    equipmentTimeSensitive: String(row.equipment_time_sensitive),
    equipmentQuantity: Number(row.equipment_quantity),
    shipmentAt: String(row.shipment_at),
    selectedRoute: row.selected_route ? String(row.selected_route) : undefined,
    approverComments: row.approver_comments ? String(row.approver_comments) : undefined,
    approverComment: row.approver_comment ? String(row.approver_comment) : undefined,
    approvedBy: row.approved_by ? String(row.approved_by) : undefined,
    approvedAt: row.approved_at ? String(row.approved_at) : undefined,
    ddsAgentId: row.dds_agent_id === null || row.dds_agent_id === undefined ? undefined : Number(row.dds_agent_id),
    ddsAgentName: row.dds_agent_name ? String(row.dds_agent_name) : undefined,
    ddsAgentUserName: row.dds_agent_username ? String(row.dds_agent_username) : undefined,
    ddsAgentSelectedAt: row.dds_agent_selected_at ? String(row.dds_agent_selected_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
    revision: String(row.routing_revision),
    tripStatus: row.trip_status ? String(row.trip_status) : undefined,
    status: String(row.status),
  };
}

function requireDds(config) {
  if (config.authDisabled) throw new TripRoutingError('DDS sign-in is required.', { statusCode: 403, code: 'DDS_SIGN_IN_REQUIRED' });
}

function routeCustomerOperatorId(value) {
  const routeCustomerId = Number(value);
  if (!Number.isSafeInteger(routeCustomerId) || routeCustomerId < 1) throw new TripRoutingError('The route customer identifier is invalid.', { statusCode: 400, code: 'TRIP_ROUTING_INVALID_INPUT' });
  return routeCustomerId;
}

function routeCustomerOperatorName(value) {
  const operatorName = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!ROUTE_CUSTOMER_OPERATORS.includes(operatorName)) throw new TripRoutingError('Choose operator1@mail.com or operator2@mail.com.', { statusCode: 400, code: 'TRIP_ROUTING_INVALID_INPUT' });
  return operatorName;
}

function authorizedRouteCustomerOperatorsSql(routeCustomerId) {
  const idFilter = routeCustomerId === undefined ? '' : '\n   AND customer.route_customer_id = :routeCustomerId';
  return { sql: `SELECT customer.route_customer_id AS "route_customer_id",
       customer.customer_name AS "customer_name",
       customer.operator_name AS "operator_name",
       (SELECT COUNT(*)
          FROM fleetflowuser.ff_trip_routing routing
         WHERE routing.route_customer_id = customer.route_customer_id
           AND NVL(UPPER(routing.status), 'NEW') <> 'CONFIRMED') AS "mutable_trip_count",
       (SELECT COUNT(*)
          FROM fleetflowuser.ff_trip_routing routing
         WHERE routing.route_customer_id = customer.route_customer_id
           AND UPPER(routing.status) = 'CONFIRMED') AS "confirmed_trip_count"
  FROM fleetflowuser.ff_route_customers customer
 WHERE LOWER(customer.operator_name) = LOWER(ORA_END_USER_CONTEXT.username)${idFilter}
 ORDER BY LOWER(customer.customer_name), customer.route_customer_id`, binds: idFilter ? { routeCustomerId } : {} };
}

function authorizedRouteCustomerOperatorRecord(row) {
  return {
    routeCustomerId: Number(row.route_customer_id),
    customerName: String(row.customer_name),
    operatorName: String(row.operator_name),
    mutableTripCount: Number(row.mutable_trip_count ?? 0),
    confirmedTripCount: Number(row.confirmed_trip_count ?? 0),
  };
}

async function getAuthorizedRouteCustomerOperators(config, routeCustomerId) {
  requireDds(config);
  const query = authorizedRouteCustomerOperatorsSql(routeCustomerId);
  const rows = await executeOracleStatements(query);
  const records = rows.map(authorizedRouteCustomerOperatorRecord);
  return {
    records,
    rowCount: records.length,
    source: 'Oracle AI Database · Deep Data Security · FLEETFLOWUSER.FF_ROUTE_CUSTOMERS (operator-scoped)',
    sourceQuery: 'FF_ROUTE_CUSTOMERS and matching FF_TRIP_ROUTING counts filtered by the application user',
    fetchedAt: new Date().toISOString(),
  };
}

async function updateAuthorizedRouteCustomerOperator(config, rawRouteCustomerId, rawOperatorName) {
  requireDds(config);
  const routeCustomerId = routeCustomerOperatorId(rawRouteCustomerId);
  const operatorName = routeCustomerOperatorName(rawOperatorName);
  const before = await getAuthorizedRouteCustomerOperators(config, routeCustomerId);
  const current = before.records[0];
  if (!current) throw new TripRoutingError('The route customer is not assigned to the signed-in operator.', { statusCode: 404, code: 'CUSTOMER_OPERATOR_NOT_FOUND' });
  if (current.operatorName === operatorName) return { record: current, removedFromScope: false };
  await executeOracleStatements('BEGIN fleetflowuser.ff_transfer_customer_operator(:customer, :operator); END;',
    { binds: { customer: routeCustomerId, operator: operatorName } });
  // The row now belongs to the selected operator and is intentionally removed
  // from the current operator's DDS-scoped list.
  return { record: { ...current, operatorName, mutableTripCount: 0 }, removedFromScope: true };
}

async function getAuthorizedDispatchQueue(config, rawPage) {
  requireDds(config);
  const page = dispatchQueuePage(rawPage);
  const query = authorizedTripsSql(page);
  const rows = await executeOracleStatements(query);
  const records = rows.map(authorizedDispatchRecord);
  return {
    records,
    page,
    pageSize: DISPATCH_QUEUE_PAGE_SIZE,
    totalCount: records.length ? Number(rows[0].total_count) : 0,
    source: 'Oracle AI Database · Deep Data Security · FLEETFLOWUSER.FF_TRIP_ROUTING (operator-scoped NEW records)',
    fetchedAt: new Date().toISOString(),
  };
}

function shipmentOrderId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new TripRoutingError('The Shipment Order identifier is invalid.', { statusCode: 400, code: 'TRIP_ROUTING_INVALID_INPUT' });
  return id;
}

async function getAuthorizedShipmentOrders(config, query) {
  requireDds(config);
  if (query.status !== undefined || query.page !== undefined || query.search !== undefined || query.pageSize !== undefined) {
    return getShipmentOrderPage(query);
  }
  return getApprovedShipmentOrderDataset();
}

async function updateAuthorizedShipmentOrder(config, rawTripRoutingId, action, expectedRevision) {
  requireDds(config);
  const id = shipmentOrderId(rawTripRoutingId);
  return action === 'confirm' ? confirmShipmentOrder(id, process.env, expectedRevision) : holdShipmentOrder(id, process.env, expectedRevision);
}

const FLEET_KNOWLEDGE_UNAVAILABLE_MESSAGE = 'This information is not available for the logged-in operator.';
const FLEET_KNOWLEDGE_PROFILE = 'fleetflow_fleet_knowledge_profile';
const FLEET_KNOWLEDGE_TRIP_ID_PATTERN = /\bFF-RND-[A-Za-z0-9]+-[A-Za-z0-9]+\b/i;

function fleetKnowledgeQuestion(value) {
  const question = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (!question || question.length > 1_000 || /\u0000/.test(question)) throw new TripRoutingError('A Fleet Knowledge question of up to 1,000 characters is required.', { statusCode: 400, code: 'FLEET_KNOWLEDGE_INVALID_INPUT' });
  return question;
}

function fleetKnowledgeTripId(value, statusCode = 500) {
  const tripId = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(tripId) || tripId.length > 64) throw new TripRoutingError('The Fleet Knowledge evidence identifier is invalid.', { statusCode, code: 'FLEET_KNOWLEDGE_INVALID_ID' });
  return tripId;
}

function fleetKnowledgeExactTripId(question) {
  const match = question.match(FLEET_KNOWLEDGE_TRIP_ID_PATTERN);
  return match ? fleetKnowledgeTripId(match[0]) : undefined;
}

function fleetKnowledgeText(value, label, { maxLength = 60_000, required = true } = {}) {
  const normalized = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if ((required && !normalized) || normalized.length > maxLength || /\u0000/.test(normalized)) throw new Error(`The authorized Fleet Knowledge ${label} is invalid.`);
  return normalized;
}

function fleetKnowledgeSource(record) {
  const tripId = fleetKnowledgeTripId(record.trip_id);
  const tripRoutingId = shipmentOrderId(record.trip_routing_id);
  const markdown = record.trip_summary_markdown
    ? stripDdsAgentAttribution(fleetKnowledgeText(record.trip_summary_markdown, 'trip summary'))
    : [
      '# Trip Routing record',
      `- **Trip ID:** ${tripId}`,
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
    ].join('\n');
  return { tripId, tripRoutingId, relevance: Number(record.relevance ?? 1), markdown };
}

function fleetKnowledgeExactSql({ tripId, tripRoutingId }) {
  const filter = tripId ? 'UPPER(routing.trip_id) = UPPER(:tripId)' : 'routing.trip_routing_id = :tripRoutingId';
  const binds = tripId ? { tripId } : { tripRoutingId: shipmentOrderId(tripRoutingId) };
  return { sql: `SELECT routing.trip_routing_id AS "trip_routing_id",
       routing.trip_id AS "trip_id",
       routing.source_location AS "source_location",
       routing.destination AS "destination",
       routing.customer_name AS "customer_name",
       routing.driver_name AS "driver_name",
       routing.equipment_name AS "equipment_name",
       routing.equipment_quantity AS "equipment_quantity",
       routing.status AS "status",
       routing.selected_route AS "selected_route",
       routing.approver_comments AS "approver_comments",
       summary.trip_summary_markdown AS "trip_summary_markdown",
       1 AS "relevance"
  FROM fleetflowuser.ff_trip_routing routing
  LEFT JOIN fleetflowuser.ff_trip_summary summary ON summary.trip_id = routing.trip_id
 WHERE ${filter}
   AND EXISTS (
     SELECT 1
       FROM fleetflowuser.ff_route_customers customer
      WHERE customer.route_customer_id = routing.route_customer_id
        AND LOWER(customer.operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
   )
 FETCH FIRST 1 ROW ONLY`, binds };
}

function fleetKnowledgeSemanticSql(embedding) {
  return { sql: `WITH query_embedding AS (
  SELECT TO_VECTOR(:embedding, 1024, FLOAT32) AS embedding
  FROM dual
)
SELECT routing.trip_routing_id AS "trip_routing_id",
       routing.trip_id AS "trip_id",
       summary.trip_summary_markdown AS "trip_summary_markdown",
       ROUND(1 - VECTOR_DISTANCE(summary.trip_summary_embedding, query_embedding.embedding, COSINE), 4) AS "relevance"
  FROM fleetflowuser.ff_trip_summary summary
  JOIN fleetflowuser.ff_trip_routing routing ON routing.trip_id = summary.trip_id
 CROSS JOIN query_embedding
 WHERE summary.trip_summary_embedding IS NOT NULL
   AND EXISTS (
     SELECT 1
       FROM fleetflowuser.ff_route_customers customer
      WHERE customer.route_customer_id = routing.route_customer_id
        AND LOWER(customer.operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
   )
 ORDER BY VECTOR_DISTANCE(summary.trip_summary_embedding, query_embedding.embedding, COSINE)
 FETCH APPROX FIRST 3 ROWS ONLY`, binds: { embedding: { type: oracledb.CLOB, val: JSON.stringify(embedding) } } };
}

async function readAuthorizedFleetKnowledge(config, query) {
  requireDds(config);
  return executeOracleStatements(query);
}

async function getAuthorizedFleetKnowledge(config, rawQuestion) {
  requireDds(config);
  const question = fleetKnowledgeQuestion(rawQuestion);
  const exactTripId = fleetKnowledgeExactTripId(question);
  const exactRoutingId = requestedFleetRoutingId(question);
  const rows = exactTripId || exactRoutingId
    ? await readAuthorizedFleetKnowledge(config, fleetKnowledgeExactSql({ tripId: exactTripId, tripRoutingId: exactRoutingId }))
    : await (async () => {
      const embeddingResponse = await embedKnowledgeQuestion(question);
      if (!Array.isArray(embeddingResponse.embedding) || embeddingResponse.embedding.length !== 1_024 || embeddingResponse.embedding.some((value) => !Number.isFinite(value))) throw new Error('Fleet Knowledge received an invalid semantic query embedding.');
      return readAuthorizedFleetKnowledge(config, fleetKnowledgeSemanticSql(embeddingResponse.embedding));
    })();
  if (!rows.length && (exactTripId || exactRoutingId)) {
    return { answer: FLEET_KNOWLEDGE_UNAVAILABLE_MESSAGE, citations: [], profileName: FLEET_KNOWLEDGE_PROFILE };
  }
  const sources = rows.map(fleetKnowledgeSource);
  if (!sources.length) return { answer: 'No approved Fleet Knowledge evidence is available for the logged-in operator.', citations: [], profileName: FLEET_KNOWLEDGE_PROFILE };
  const answer = await generateFleetKnowledgeAnswer(question, sources);
  return {
    answer: fleetKnowledgeText(answer.answer, 'answer'),
    citations: sources.map(({ tripId, tripRoutingId, relevance }) => ({ tripId, tripRoutingId, relevance })),
    profileName: String(answer.profileName || FLEET_KNOWLEDGE_PROFILE),
  };
}

async function getAuthorizedFleetKnowledgeEvidence(config, rawTripId) {
  const tripId = fleetKnowledgeTripId(rawTripId, 400);
  const rows = await readAuthorizedFleetKnowledge(config, fleetKnowledgeExactSql({ tripId }));
  const record = rows[0];
  if (!record?.trip_summary_markdown) throw new TripRoutingError(FLEET_KNOWLEDGE_UNAVAILABLE_MESSAGE, { statusCode: 404, code: 'FLEET_KNOWLEDGE_NOT_FOUND' });
  return {
    tripRoutingId: shipmentOrderId(record.trip_routing_id),
    tripId: fleetKnowledgeTripId(record.trip_id),
    markdown: stripDdsAgentAttribution(fleetKnowledgeText(record.trip_summary_markdown, 'trip summary')),
  };
}

async function getAuthorizedHomeDashboard(config) {
  requireDds(config);
  return getExecutiveDashboard(process.env, { operatorScoped: true });
}

function requireUser(config) {
  return (req, res, next) => {
    if (config.authDisabled) return next();
    const user = req.session.user;
    if (!user || !user.expiresAt || user.expiresAt <= Date.now()) return res.status(401).json({ title: 'Sign in is required.', status: 401 });
    const identity = config.usesLocalDirectAuthentication && user.localDirect
      ? { endUserName: user.profile.username, poolKey: user.poolKey }
      : { endUserToken: user.accessToken };
    if (!identity.endUserToken && (!identity.endUserName || !identity.poolKey)) return res.sendStatus(401);
    return runWithIdentity({ ...identity, expiresAt: user.expiresAt }, next);
  };
}

export function createApp(config, openSessionPool = createLocalSessionPool, {
  authorize = createAuthorizationUrl, exchange = exchangeAuthorizationCode, validate = validateIdToken,
} = {}) {
  const app = express();
  app.locals.approvalSecret = config.sessionSecret;
  const protectedDeployment = config.protectedDeployment ?? config.isProduction;
  app.locals.tripEvidence = tripEvidenceLookups(protectedDeployment);
  const canAccessSharedDataset = config.canAccessSharedDataset ?? sharedDatasetAccess(undefined, {
    allowLocalOperators: !protectedDeployment && config.usesLocalDirectAuthentication,
  });
  if (protectedDeployment) app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.use(initializeRequest({
    logRequests: config.logRequests,
    demoFixtures: !protectedDeployment && (config.demoFixtures || config.authDisabled),
    canAccessSharedDataset,
  }));
  app.use((req, _res, next) => {
    if (/^\/ords\/fleetflow\/api\/v1(?:\/|$)/.test(req.path)) req.url = '/api' + req.url;
    next();
  });
  app.use(helmet({
    contentSecurityPolicy: browserPolicy(config),
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }));
  app.use(requireFleetFlowOrigin(config.appOrigin));
  app.use(session({
    name: 'fleetflow.dds.sid', secret: config.sessionSecret, resave: false, saveUninitialized: false,
    cookie: { httpOnly: true, secure: protectedDeployment, sameSite: 'lax', maxAge: 60 * 60 * 1000 },
  }));

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
  const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });
  const cspLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
  app.post('/security/csp-report', cspLimiter,
    express.json({ limit: '8kb', type: ['application/csp-report', 'application/reports+json'] }), (req, res) => {
      for (const report of summarizeCspReports(req.body)) {
        console.warn(JSON.stringify({ event: 'csp.violation', correlationId: res.locals.correlationId, ...report }));
      }
      return res.sendStatus(204);
    });
  const authenticate = requireUser(config);
  const localBypassUser = Object.freeze({ subject: 'local-auth-bypass', username: 'LOCAL_OPERATOR', displayName: 'FleetFlow Local Operator', email: null });
  const authenticationStatus = config.authDisabled ? 'temporarily-disabled' : config.usesLocalDirectAuthentication ? 'local-direct-users' : 'oci-iam-required';
  app.get('/health', (_req, res) => res.json({ status: 'ok', mode: config.nodeEnv, authentication: authenticationStatus, deepDataSecurity: config.authDisabled ? 'inactive-authentication-disabled' : config.usesLocalDirectAuthentication ? 'local-dds-pools' : 'pooled-dds' }));
  // Share one short-lived probe result across concurrent health checks.
  let readiness;
  let readinessExpires = 0;
  let lastReadiness;
  app.get('/ready', async (_req, res) => {
    if (config.authDisabled) return res.status(503).json({ status: 'unavailable', oracle: 'disabled' });
    if (!readiness || readinessExpires <= Date.now()) {
      readinessExpires = Number.POSITIVE_INFINITY;
      readiness = Promise.resolve().then(() => runWithIdentity({ workload: true }, () =>
        executeOracleStatements('SELECT 1 AS ready FROM dual', { timeoutMs: 2_000 })
      )).then(rows => rows[0]?.ready === 1, () => false).finally(() => { readinessExpires = Date.now() + 5_000; });
    }
    let deadline;
    const timeout = new Promise(resolve => { deadline = setTimeout(() => resolve(false), 2_500); deadline.unref(); });
    const ready = await Promise.race([readiness, timeout]);
    clearTimeout(deadline);
    if (ready !== lastReadiness) {
      lastReadiness = ready;
      (ready ? console.info : console.warn)(JSON.stringify({
        event: 'readiness.transition', outcome: ready ? 'ready' : 'unavailable',
        correlationId: res.locals.correlationId,
      }));
    }
    return res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'unavailable', oracle: ready ? 'ready' : 'unavailable' });
  });
  app.get('/auth/mode', (_req, res) => res.json({ mode: config.authMode }));

  app.get('/auth/login', authLimiter, async (req, res, next) => {
    if (!config.usesOciAuthentication) return res.redirect('/');
    try {
      const url = await authorize(config, req.session);
      req.session.save((error) => error ? next(error) : res.redirect(url));
    } catch (error) { next(error); }
  });

  app.get('/auth/callback', authLimiter, async (req, res, next) => {
    if (!config.usesOciAuthentication) return res.redirect('/');
    try {
      const { code, state, error } = req.query;
      const transaction = req.session.oauth;
      if (error || typeof code !== 'string' || !code || !transaction || state !== transaction.state
          || Date.now() - transaction.createdAt > 10 * 60 * 1000) {
        return res.status(400).json({ title: 'The OCI sign-in request is invalid or expired. Start sign-in again.', code: 'OCI_SIGN_IN_INVALID' });
      }
      const tokens = await exchange(config, code, transaction);
      const claims = await validate(config, tokens.id_token, transaction.nonce);
      const lifetime = Number(tokens.expires_in ?? 3600);
      const expiresAt = Math.min(Date.now() + lifetime * 1000, Number(claims.exp) * 1000);
      if (!claims.sub || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        return res.status(401).json({ title: 'The OCI sign-in has expired. Start sign-in again.', code: 'OCI_SIGN_IN_INVALID' });
      }
      await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
      req.session.user = { accessToken: tokens.access_token, idToken: tokens.id_token, profile: makeUserProfile(claims), expiresAt };
      req.session.save((saveError) => saveError ? next(saveError) : res.redirect('/'));
    } catch (error) { next(error); }
  });

  app.post('/auth/local/login', authLimiter, express.json({ limit: '4kb' }), async (req, res, next) => {
    if (!config.usesLocalDirectAuthentication) return res.status(404).json({ title: 'Local direct-user login is not enabled.', status: 404 });
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!config.localEndUsers.includes(username) || !password || password.length > 512 || /[\r\n\u0000]/.test(password)) {
      return res.status(401).json({ title: 'The user name or password is invalid.', status: 401 });
    }
    try {
      const poolKey = await openSessionPool(config, username, password);
      const previousKey = req.session.user?.poolKey;
      if (previousKey) void closeLocalPool(previousKey).catch(logPoolCleanupFailure);
      return req.session.regenerate(async (regenerateError) => {
        if (regenerateError) { void closeLocalPool(poolKey).catch(logPoolCleanupFailure); return next(regenerateError); }
        req.session.user = {
          localDirect: true, poolKey, expiresAt: Date.now() + 60 * 60 * 1000,
          profile: {
            subject: `local:${username}`,
            username,
            displayName: localDisplayName(username),
            email: username,
          },
        };
        return req.session.save((saveError) => {
          if (saveError) {
            void closeLocalPool(poolKey).catch(logPoolCleanupFailure);
            return next(saveError);
          }
          return res.json({ user: req.session.user.profile });
        });
      });
    } catch (error) {
      if (error instanceof PoolCapacityError) {
        res.setHeader('retry-after', '30');
        return res.status(429).json({ title: 'Local sign-in is at capacity. Sign out of an unused session or try again shortly.', status: 429, code: 'DDS_SESSION_CAPACITY' });
      }
      console.warn('FleetFlow local direct-user login failed:', error.code || error.name);
      return res.status(401).json({ title: 'The user name or password is invalid.', status: 401 });
    }
  });

  const logout = (req, res, next) => {
    if (!config.usesOciAuthentication) {
      void closeLocalPool(req.session.user?.poolKey).catch(error => console.warn('Oracle pool cleanup failed:', error.message));
      return req.session.destroy((error) => {
        if (error) return next(error);
        res.clearCookie('fleetflow.dds.sid', { path: '/', httpOnly: true, secure: protectedDeployment, sameSite: 'lax' });
        res.redirect('/');
      });
    }
    const idTokenHint = req.session.user?.idToken;
    getProviderMetadata(config).then((metadata) => {
      if (!metadata.end_session_endpoint) return undefined;
      const logoutUrl = new URL(metadata.end_session_endpoint, config.iamDomainUrl);
      if (idTokenHint) logoutUrl.searchParams.set('id_token_hint', idTokenHint);
      if (config.oauthPostLogoutRedirectUri) logoutUrl.searchParams.set('post_logout_redirect_uri', config.oauthPostLogoutRedirectUri);
      return logoutUrl.toString();
    }).catch((error) => {
      console.warn('Unable to load OCI IAM logout metadata; clearing the FleetFlow session locally:', error.message);
      return undefined;
    }).then((identityLogoutUrl) => {
      req.session.destroy((error) => {
        if (error) return next(error);
        res.clearCookie('fleetflow.dds.sid', { path: '/', httpOnly: true, secure: protectedDeployment, sameSite: 'lax' });
        return res.redirect(302, identityLogoutUrl || '/');
      });
    });
  };
  app.get('/auth/logout', logout);
  app.post('/auth/logout', logout);

  app.get('/api/me', authenticate, (req, res) => res.json({ user: config.authDisabled ? localBypassUser : req.session.user.profile }));
  app.post(['/api/employees/show', '/api/ords/fleetflow/api/v1/employees/show'], apiLimiter, authenticate, (_req, res) => {
    res.status(410).json({ status: 410, title: 'The Fleet Agents directory has been retired.' });
  });

  // Retrieve Fleet Knowledge evidence in the authenticated Oracle DDS session.
  app.post(['/api/fleet/knowledge-chat', '/api/ords/fleetflow/api/v1/fleet/knowledge-chat'], apiLimiter, express.json({ limit: '4kb' }), authenticate, async (req, res) => {
    return res.json({ ...await getAuthorizedFleetKnowledge(config, req.body?.question), correlationId: res.locals.correlationId });
  });
  app.get(['/api/shipping/trip-summary/:tripId', '/api/ords/fleetflow/api/v1/shipping/trip-summary/:tripId'], apiLimiter, authenticate, async (req, res) => {
    return res.json({ ...await getAuthorizedFleetKnowledgeEvidence(config, req.params.tripId), correlationId: res.locals.correlationId });
  });

  // Aggregate only rows visible in the operator-scoped Oracle session.
  app.get(['/api/dashboard/home/routes', '/api/ords/fleetflow/api/v1/dashboard/home/routes'], apiLimiter, authenticate, async (req, res) => {
    requireDds(config);
    return res.json(await getOperatorHomeRoutes(req.query.page ?? 0));
  });
  app.get(['/api/dashboard/home', '/api/ords/fleetflow/api/v1/dashboard/home'], apiLimiter, authenticate, async (req, res) => {
    return res.json({ ...await getAuthorizedHomeDashboard(config), correlationId: res.locals.correlationId });
  });

  app.get(['/api/shipping/shipment-orders', '/api/ords/fleetflow/api/v1/shipping/shipment-orders'], apiLimiter, authenticate, async (req, res) => {
    return res.json({ ...await getAuthorizedShipmentOrders(config, req.query), correlationId: res.locals.correlationId });
  });
  app.post(['/api/shipping/shipment-orders/:tripRoutingId/confirm', '/api/ords/fleetflow/api/v1/shipping/shipment-orders/:tripRoutingId/confirm'], apiLimiter, authenticate, express.json({ limit: '4kb' }), async (req, res) => {
    return res.json({ record: await updateAuthorizedShipmentOrder(config, req.params.tripRoutingId, 'confirm', req.body?.expectedRevision), correlationId: res.locals.correlationId });
  });
  app.post(['/api/shipping/shipment-orders/:tripRoutingId/hold', '/api/ords/fleetflow/api/v1/shipping/shipment-orders/:tripRoutingId/hold'], apiLimiter, authenticate, express.json({ limit: '4kb' }), async (req, res) => {
    return res.json({ record: await updateAuthorizedShipmentOrder(config, req.params.tripRoutingId, 'hold', req.body?.expectedRevision), correlationId: res.locals.correlationId });
  });

  // Dispatch routes are queried inside the application user's Deep Data
  // Security session. The database data grant narrows rows by OPERATOR_NAME;
  // only eligible records enter the result and pagination.
  app.get(['/api/control-tower/dispatch-queue', '/api/ords/fleetflow/api/v1/control-tower/dispatch-queue'], apiLimiter, authenticate, async (req, res) => {
    return res.json({ ...await getAuthorizedDispatchQueue(config, req.query.page), correlationId: res.locals.correlationId });
  });

  // Route-customer assignments use the same application-user DDS context as
  // Dispatch Routes. The database data grants limit both reads and updates to
  // the customer rows currently assigned to the signed-in operator.
  app.get(['/api/fleet/customer-operators', '/api/ords/fleetflow/api/v1/fleet/customer-operators'], apiLimiter, authenticate, async (req, res) => {
    return res.json({ ...await getAuthorizedRouteCustomerOperators(config), correlationId: res.locals.correlationId });
  });
  app.put(['/api/fleet/customer-operators/:routeCustomerId', '/api/ords/fleetflow/api/v1/fleet/customer-operators/:routeCustomerId'], apiLimiter, express.json({ limit: '4kb' }), authenticate, async (req, res) => {
    const result = await updateAuthorizedRouteCustomerOperator(config, req.params.routeCustomerId, req.body?.operatorName);
    return res.json({ ...result, correlationId: res.locals.correlationId });
  });

  // Team execution requires a verified target. The Oracle caller's session
  // also checks routine rights before invoking either team.
  function requireSelectAi() {
    requireDds(config);
    if (!config.selectAiTeamsEnabled) throw selectAiPolicyUnavailable();
  }
  app.post(['/api/ai-agent/fleet-flow/review', '/api/ords/fleetflow/api/v1/ai-agent/fleet-flow/review'], apiLimiter, express.json({ limit: '256kb' }), authenticate, async (req, res) => {
    requireSelectAi();
    return res.json(await withAuthorizedTripEvidence(req.body?.tripId, async trip => runFleetFlowAiAgentReview({
      tripId: trip.trip_id, liveContext: buildLiveOperationalEvidence(await app.locals.tripEvidence.operational(trip)),
    })));
  });
  app.post(['/api/ai-agent/fleet-flow/trip-status', '/api/ords/fleetflow/api/v1/ai-agent/fleet-flow/trip-status'], apiLimiter, express.json({ limit: '4kb' }), authenticate, async (req, res) => {
    requireSelectAi();
    const review = await withAuthorizedTripEvidence(req.body?.tripId, async keys => {
      const result = await runFleetFlowTripStatusAgent({ tripId: keys.trip_id });
      const evidence = issueApprovalEvidence(config.sessionSecret, req.session?.user?.profile?.subject, {
        tripId: keys.trip_id, tripRoutingId: keys.trip_routing_id, revision: keys.routing_revision,
        equipmentName: keys.equipment_name, equipmentQuantity: keys.equipment_quantity,
      }, result.answer);
      return { ...result, ...evidence };
    }, process.env, { forApproval: true });
    return res.json({ ...review, correlationId: res.locals.correlationId });
  });

  // Oracle's driver-status tool authenticates with its own bearer credential.
  app.post(['/api/fleet/ai-agent/mongodb-driver-status', '/api/ords/fleetflow/api/v1/fleet/ai-agent/mongodb-driver-status'], apiLimiter, handleFleetFlowRequest);

  // Execute the remaining routes within the same authenticated async scope and pool.
  app.use('/api', apiLimiter, authenticate, handleFleetFlowRequest);

  mountFrontend(app, resolve(here, '..', 'dist'));

  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const failure = publicFailure(error);
    if (failure.status >= 500) console.error(JSON.stringify({
      event: 'http.failure', correlationId: res.locals.correlationId, code: failure.code ?? 'INTERNAL_ERROR',
    }));
    return res.status(failure.status).type('application/problem+json').json(problem(failure.status, failure, res.locals.correlationId));
  });
  return app;
}

export async function start() {
  const config = loadConfig();
  const pool = config.authDisabled ? null : await openOracleRuntime(config);
  const server = createServer(createApp(config));
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  try {
    server.listen(config.port, config.listenHost);
    await once(server, 'listening');
  } catch (error) {
    if (pool) await pool.close(0);
    throw error;
  }
  const stopScheduler = config.authDisabled || (config.usesLocalDirectAuthentication && !config.indexerPassword) ? undefined : startFleetKnowledgeIndexScheduler(config.sessionSecret);
  console.log(`FleetFlow is running at ${config.appOrigin} (${config.authMode}).`);
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    let exitCode = 0;
    try {
      const { forced } = await shutdownServer(server, { stopScheduler, closeOracle: () => pool?.close(10) });
      console.info(JSON.stringify({ event: 'server.shutdown', outcome: forced ? 'http_drain_timeout' : 'drained' }));
    } catch (error) {
      console.error(JSON.stringify({ event: 'server.shutdown', outcome: error instanceof ShutdownTimeoutError ? 'timeout' : 'cleanup_failed' }));
      exitCode = 1;
    }
    process.exit(exitCode);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

