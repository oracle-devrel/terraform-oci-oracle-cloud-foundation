import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import express from 'express';

const VERSIONED_ASSET = /-[a-zA-Z0-9_-]{8}\.[a-zA-Z0-9]+$/;

export function mountFrontend(app, dist) {
  const entry = resolve(dist, 'index.html');
  if (!existsSync(entry)) {
    app.get('/', (_req, res) => res.status(503).send('The FleetFlow application has not been built. Run npm run build before npm run start:dds.'));
    return;
  }

  app.use('/assets', express.static(resolve(dist, 'assets'), {
    index: false,
    redirect: false,
    setHeaders(res, path) {
      if (VERSIONED_ASSET.test(basename(path))) res.setHeader('cache-control', 'public, max-age=31536000, immutable');
    },
  }));
  app.get(['/assets', '/assets/{*asset}'], (_req, res) => res.set('cache-control', 'no-store').sendStatus(404));
  app.use(express.static(dist, {
    index: 'index.html',
    setHeaders(res, path) {
      if (path === entry) res.setHeader('cache-control', 'no-cache');
    },
  }));
  app.get('{*splat}', (_req, res) => res.set('cache-control', 'no-cache').sendFile(entry));
}
