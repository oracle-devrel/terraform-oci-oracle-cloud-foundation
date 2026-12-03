// Use Node's environment-file precedence before loading any application module.
import { existsSync } from 'node:fs';

const settingsFile = process.env.DDS_ENV_FILE || '.env';
if (process.env.DDS_ENV_FILE || existsSync(settingsFile)) process.loadEnvFile(settingsFile);
const { start } = await import('./dds-gateway.mjs');
start().catch(error => {
  console.error('Unable to start FleetFlow:', error.message);
  process.exitCode = 1;
});
