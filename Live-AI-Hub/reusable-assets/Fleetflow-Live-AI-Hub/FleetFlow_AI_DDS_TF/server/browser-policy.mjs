const cdn = 'https://js.arcgis.com';
const maps = [cdn, 'https://*.arcgis.com', 'https://*.arcgisonline.com', 'https://*.esri.com'];

export function browserPolicy(config = {}) {
  const mode = config.cspMode ?? 'report-only';
  return {
    reportOnly: mode !== 'enforce',
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'wasm-unsafe-eval'", cdn],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'", "'unsafe-inline'", cdn, 'https://fonts.googleapis.com'],
      styleSrcAttr: ["'unsafe-inline'"],
      connectSrc: ["'self'", ...maps, 'https://api.bigdatacloud.net', 'https://api.open-meteo.com', ...(config.cspConnectOrigins ?? [])],
      imgSrc: ["'self'", 'data:', 'blob:', ...maps],
      fontSrc: ["'self'", 'data:', cdn, 'https://fonts.gstatic.com'],
      workerSrc: ["'self'", 'blob:'],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'self'"],
      reportUri: ['/security/csp-report'],
      upgradeInsecureRequests: null,
    },
  };
}

export function summarizeCspReports(payload) {
  const reports = Array.isArray(payload) ? payload.filter(item => item?.type === 'csp-violation').slice(0, 8).map(item => item.body)
    : [payload?.['csp-report']];
  return reports.flatMap(report => {
    const directive = report?.effectiveDirective ?? report?.['effective-directive'];
    if (typeof directive !== 'string' || !/^[a-z-]{1,40}$/.test(directive)) return [];
    const blocked = report.blockedURL ?? report['blocked-uri'];
    const kind = typeof blocked !== 'string' ? 'unknown'
      : ['inline', 'eval', 'wasm-eval'].includes(blocked) ? blocked
      : /^https?:\/\//i.test(blocked) ? 'network' : 'other';
    return [{ directive, kind, disposition: report.disposition === 'enforce' ? 'enforce' : 'report' }];
  });
}
