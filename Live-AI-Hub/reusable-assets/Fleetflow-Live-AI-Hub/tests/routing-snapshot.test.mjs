import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRoutingSnapshot, snapshotRestoreDecision } from '../scripts/routing-snapshot.mjs';

function fixture() {
  return {
    format: 'fleetflow-routing-snapshot-v1',
    customers: [{ ROUTE_CUSTOMER_ID: 1, CUSTOMER_NAME: 'Example Customer', OPERATOR_NAME: 'operator1@mail.com' }],
    drivers: [{ ROUTE_DRIVER_ID: 2, DRIVER_NAME: 'Example Driver' }],
    equipment: [{ EQUIPMENT_ID: 3, EQUIPMENT_NAME: 'Example Equipment', TIME_SENSITIVE: 'N' }],
    routes: [{ TRIP_ID: 'EXAMPLE-1', ROUTE_CUSTOMER_ID: 1, CUSTOMER_NAME: 'Example Customer', OPERATOR_NAME: 'operator1@mail.com', ROUTE_DRIVER_ID: 2, DRIVER_NAME: 'Example Driver', EQUIPMENT_ID: 3, EQUIPMENT_NAME: 'Example Equipment' }],
    summaries: [{ TRIP_ID: 'EXAMPLE-1', TRIP_SUMMARY_MARKDOWN: 'Example summary' }],
  };
}
function withFile(value, run, mode = 0o600) {
  const dir = mkdtempSync(join(tmpdir(), 'fleetflow-snapshot-test-'));
  try {
    const file = join(dir, 'snapshot.json');
    writeFileSync(file, JSON.stringify(value), { mode });
    chmodSync(file, mode);
    return run(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('accepts an owner-only snapshot with consistent routing references', () => {
  withFile(fixture(), file => assert.equal(readRoutingSnapshot(file).routes.length, 1));
});
test('rejects snapshots containing vectors, including null-valued vector fields', () => {
  const value = fixture(); value.summaries[0].TRIP_SUMMARY_EMBEDDING = null;
  withFile(value, file => assert.throws(() => readRoutingSnapshot(file), /must not contain vector/));
});
test('rejects snapshots that change operator scope or contain orphan summaries', () => {
  const value = fixture(); value.routes[0].OPERATOR_NAME = 'operator2@mail.com';
  withFile(value, file => assert.throws(() => readRoutingSnapshot(file), /operator does not match/));
  const orphan = fixture(); orphan.summaries[0].TRIP_ID = 'MISSING';
  withFile(orphan, file => assert.throws(() => readRoutingSnapshot(file), /orphan/));
});
test('rejects snapshot files readable by other users', () => {
  withFile(fixture(), file => assert.throws(() => readRoutingSnapshot(file), /readable only by its owner/), 0o644);
});

test('restores only into empty routing tables and preserves complete existing data', () => {
  const value = fixture();
  assert.equal(snapshotRestoreDecision(value, [], []), 'restore');
  assert.equal(snapshotRestoreDecision(value, ['EXAMPLE-1', 'EXTRA'], ['EXAMPLE-1']), 'preserve');
  assert.throws(() => snapshotRestoreDecision(value, ['EXAMPLE-1'], []), /no data was overwritten/);
  assert.throws(() => snapshotRestoreDecision(value, ['UNRELATED'], []), /no data was overwritten/);
});
