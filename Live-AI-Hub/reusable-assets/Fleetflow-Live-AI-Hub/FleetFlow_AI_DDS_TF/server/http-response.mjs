import { randomUUID } from 'node:crypto';
import { STATUS_CODES } from 'node:http';

export function initializeRequest({ logRequests, demoFixtures, canAccessSharedDataset }) {
  return (req, res, next) => {
    const correlationId = randomUUID();
    res.locals.correlationId = correlationId;
    res.locals.demoFixtures = demoFixtures;
    res.locals.canAccessSharedDataset = canAccessSharedDataset;
    res.setHeader('x-correlation-id', correlationId);
    if (/^\/(?:api|auth|ords)(?:\/|$)/.test(req.path)) res.setHeader('cache-control', 'no-store');
    const json = res.json.bind(res);
    res.json = payload => {
      if (res.statusCode < 400) return json(payload);
      res.type('application/problem+json');
      return json(problem(res.statusCode, typeof payload === 'object' ? payload : undefined, correlationId));
    };
    const start = performance.now();
    if (logRequests) {
      res.once('finish', () => console.info(JSON.stringify({
        event: 'http.request', correlationId, method: req.method, status: res.statusCode,
        durationMs: Math.round(performance.now() - start),
      })));
    }
    next();
  };
}

export function requireFleetFlowOrigin(appOrigin) {
  return (req, res, next) => {
    const logout = /^\/auth\/logout\/?$/i.test(req.path);
    const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !logout;
    if (readOnly || !/^\/(?:api|auth)(?:\/|$)/i.test(req.path)) return next();

    const origin = req.get('origin');
    const site = req.get('sec-fetch-site');
    const requestOrigin = `${req.protocol}://${req.get('host')}`;
    const trustedOrigin = origin === requestOrigin || origin === appOrigin;
    if (site === 'cross-site' || (origin !== undefined ? !trustedOrigin : site === 'same-site')) {
      return res.status(403).json({ title: 'This action must come from the FleetFlow site.', code: 'CROSS_ORIGIN_REQUEST' });
    }
    return next();
  };
}

export function problem(status, body = {}, correlationId) {
  return { type: 'about:blank', title: STATUS_CODES[status] ?? 'Request failed', ...body, status, correlationId };
}

export function publicFailure(error) {
  const invalidBody = error.type === 'entity.parse.failed';
  const tooLarge = error.type === 'entity.too.large';
  const candidate = Number(error.statusCode ?? error.status);
  const upstreamTimeout = ['NJS-040', 'NJS-123', 'DPI-1067', 'DPI-1080', 'ORA-01013'].includes(error.code);
  const status = invalidBody || error instanceof URIError ? 400
    : tooLarge ? 413
    : Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate
    : upstreamTimeout ? 504
    : 500;
  const code = invalidBody ? 'INVALID_JSON' : tooLarge ? 'REQUEST_TOO_LARGE'
    : upstreamTimeout ? 'UPSTREAM_TIMEOUT'
    : /^[A-Z][A-Z_0-9]{1,64}$/.test(error.code ?? '') ? error.code : undefined;
  const title = invalidBody ? 'Malformed JSON.' : tooLarge ? 'The JSON request exceeds the allowed size.'
    : status === 504 ? 'The upstream service timed out. Try again.'
    : status === 503 ? 'The service is temporarily unavailable. Try again.'
    : status >= 500 ? 'The request could not be completed.'
    : code ? error.message : STATUS_CODES[status];
  return { status, code, title };
}
