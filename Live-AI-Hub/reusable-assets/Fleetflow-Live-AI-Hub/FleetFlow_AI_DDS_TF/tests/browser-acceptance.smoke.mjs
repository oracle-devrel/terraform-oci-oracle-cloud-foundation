import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createApp } from '../server/dds-gateway.mjs';
import { configureLocalOracle } from '../server/end-user-oracle.mjs';

function chromeProtocol(chrome) {
  let input = '';
  let id = 0;
  const pending = new Map();
  chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
    input += chunk;
    for (let end = input.indexOf('\0'); end !== -1; end = input.indexOf('\0')) {
      const message = JSON.parse(input.slice(0, end));
      input = input.slice(end + 1);
      const reply = pending.get(message.id);
      if (!reply) continue;
      pending.delete(message.id);
      if (message.error) reply.reject(new Error(message.error.message));
      else reply.resolve(message.result);
    }
  });
  function stop(error) {
    for (const reply of pending.values()) reply.reject(error);
    pending.clear();
  }
  chrome.once('error', stop);
  chrome.once('exit', () => stop(new Error('Chrome stopped during the test.')));
  return function send(method, params, sessionId) {
    const request = { id: ++id, method, params, sessionId };
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    chrome.stdio[3].write(`${JSON.stringify(request)}\0`, error => {
      if (error) { pending.delete(request.id); reply.reject(error); }
    });
    return reply.promise;
  };
}

const revision = '20261124200000000000000';
const operator = 'fixture@example.test';

function configureFixture() {
  const shipments = Array.from({ length: 61 }, (_, index) => ({
    trip_routing_id: index + 1, trip_id: `FF-RND-BROWSER-${index + 1}`, routing_revision: revision,
    source_location: 'Depot', destination: 'Warehouse', customer_name: index === 60 ? 'Older customer' : 'Fixture customer',
    driver_name: 'Assigned driver', equipment_name: 'Trailer', equipment_quantity: 1, status: 'APPROVED',
    shipment_at: '2026-11-24T20:00:00Z', trip_summary_markdown: '## Fixture shipment details',
  }));
  configureLocalOracle(async identity => {
    assert.equal(identity.endUserName, operator);
    return { async getConnection() {
      return {
        async execute(sql, binds = {}) {
          if (sql.includes('COUNT(*) OVER () AS "total_count"') && sql.includes("AND status = 'NEW'")) {
            return { rows: [{ ...shipments[0], trip_routing_id: 62, trip_id: 'FF-RND-BROWSER-62', status: 'NEW', total_count: 1 }] };
          }
          if (sql.startsWith('WITH paged')) {
            const rows = shipments.filter(shipment => shipment.status === binds.status && (!binds.term || shipment.customer_name.toLowerCase().includes(binds.term)));
            return { rows: rows.slice(binds.offset, binds.offset + binds.pageSize).map(row => ({ ...row, total_count: rows.length })) };
          }
          if (sql.includes('ff_dds_read_azure_view')) {
            const rows = Array.from({ length: 12 }, (_, index) => ({ customer_id: `fixture-${String(index + 1).padStart(2, '0')}`, name: index === 11 ? 'Catalog target' : 'Fixture customer' }));
            return { rows };
          }
          if (sql.includes("SET status = 'HOLD'")) {
            assert.equal(binds.expectedRevision, revision);
            assert.equal(shipments[binds.routingId - 1].status, 'APPROVED');
            shipments[binds.routingId - 1].status = 'HOLD';
          } else if (binds.routingId) return { rows: [shipments[binds.routingId - 1]] };
          return { rows: [] };
        },
        async close() {},
      };
    } };
  });
}

test('signed-in browser reaches shipment, CRM and Control Tower workflows under enforced CSP', { timeout: 45_000 }, async t => {
  configureFixture();
  const app = createApp({
    appOrigin: 'http://localhost', authMode: 'local-direct', usesLocalDirectAuthentication: true,
    localEndUsers: [operator], sessionSecret: 'browser fixture session secret', cspMode: 'enforce',
  }, async () => 'fixture-pool');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(origin);
  assert.match(page.headers.get('content-security-policy'), /script-src-attr 'none'/);
  assert.match(await page.text(), /\/assets\/.*\.js/, 'Run the production build before the browser acceptance test.');

  const profile = await mkdtemp(join(tmpdir(), 'fleetflow-browser-'));
  const executable = process.env.FLEETFLOW_CHROME || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');
  const chrome = spawn(executable, ['--headless=new', '--remote-debugging-pipe', '--no-first-run', '--disable-background-networking', `--user-data-dir=${profile}`], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
      const closed = once(chrome, 'exit');
      chrome.kill('SIGTERM');
      await closed;
    }
    await rm(profile, { recursive: true, force: true });
  });
  const send = chromeProtocol(chrome);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const browser = (method, params) => send(method, params, sessionId);
  async function evaluate(expression) {
    const { result, exceptionDetails } = await browser('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(result.description || exceptionDetails.text);
    return result.value;
  }
  async function wait(expression) {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await pause(75);
    }
    assert.fail(`Browser did not show ${expression}.`);
  }
  const select = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = async selector => { await wait(`${select(selector)} && !${select(selector)}.disabled`); await evaluate(`${select(selector)}.click()`); };
  const type = async (selector, text) => {
    await wait(select(selector));
    await evaluate(`${select(selector)}.focus()`);
    await browser('Input.insertText', { text });
  };
  const shows = text => wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
  await browser('Page.navigate', { url: origin });
  await type('input[autocomplete=username]', operator);
  await type('input[autocomplete=current-password]', 'fixture password');
  await click('.dds-local-login-form button[type=submit]');
  await click('.route-dispatcher-navigation .navigation-parent');
  await click('.navigation-item-shipping-orders');
  await shows('Showing 1–5 of 61');
  await click('nav[aria-label^="Dispatch Approved"] button:last-child');
  await shows('Showing 6–10 of 61');
  await type('input[aria-label="Search shipment orders"]', 'Older customer');
  await shows('FF-RND-BROWSER-61');
  await click('.shipment-order-actions button:first-child');
  await shows('Fixture shipment details');
  await click('button[aria-label="Close trip details"]');
  await click('.shipment-hold-action');
  await shows('Shipment Order #61 is on hold.');
  await wait("[...document.querySelectorAll('tr')].some(row => row.textContent.includes('FF-RND-BROWSER-61') && row.textContent.includes('HOLD'))");
  await click('.administration-navigation > .navigation-parent');
  await click('.crm-navigation .navigation-parent');
  await click('.navigation-item-customer-accounts');
  await shows('Showing 1–10 of 12');
  const catalogSearch = 'input[aria-label="Search Customer Account records"]';
  await type(catalogSearch, 'Catalog');
  await shows('Catalog target');
  assert.equal(await evaluate(`document.activeElement === ${select(catalogSearch)}`), true);

  await browser('Network.enable', {});
  await browser('Network.setBlockedURLs', { urls: ['https://*'] });
  await click('.navigation-item-control-tower');
  await wait("document.querySelector('.dispatch-queue-panel .dispatch-trip-id')?.textContent === 'Trip #62'");
  await wait("document.querySelector('#fleetflow-route-agent .route-agent-trip-title')?.textContent.includes('Trip #62')");
  await click('.route-agent-details-button');
  await wait('document.querySelector("#fleetflow-route-agent").open');
  await click('button[aria-label="Close agent details"]');
});
