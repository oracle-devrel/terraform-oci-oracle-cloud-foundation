// 50 deterministic documents per FleetFlow execution collection. Requires 001_transport_setup.js.
db = db.getSiblingDB('fleetflow_execution');
const pad = (value, width) => String(value).padStart(width, '0');
const at = (i) => new Date(Date.UTC(2026, 8, 5, 8, i, 0));
const fs = require('fs');
const path = require('path');
const driverCsvPath = [process.env.FLEETFLOW_DRIVER_ROSTER_FILE, path.resolve(process.cwd(), 'database/oracle_atp/drivers.csv'), path.resolve(process.cwd(), '../oracle_atp/drivers.csv')].find((candidate) => candidate && fs.existsSync(candidate));
if (!driverCsvPath) throw new Error('drivers.csv was not found. Set FLEETFLOW_DRIVER_ROSTER_FILE or run from the FleetFlow project root.');
const [, ...driverRows] = fs.readFileSync(driverCsvPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
const driverNames = driverRows.map((row) => row.trim()).filter(Boolean);
if (!driverNames.length) throw new Error('drivers.csv does not contain any driver names.');
const key = (i) => ({
  customer_id: `CUST-ACME-${pad(i, 3)}`,
  order_id: `ORD-${pad(i, 4)}`,
  trip_id: `TRIP-${pad(i, 4)}`,
  event_at: at(i),
  source_version: `mongo-v${i}`
});
const upsertAll = (collection, prefix, payload) => db[collection].bulkWrite(
  Array.from({ length: 50 }, (_, x) => x + 1).map((i) => ({
    updateOne: {
      filter: { event_id: `${prefix}-${pad(i, 4)}` },
      update: { $set: { event_id: `${prefix}-${pad(i, 4)}`, ...key(i), payload: payload(i) } }, upsert: true
    }
  }))
);
upsertAll('vehicle_positions', 'POS', (i) => ({ latitude: 39.0 + i / 100, longitude: -94.0 - i / 100, speed_kph: 55 + (i % 10), gps_quality: 'HIGH', vehicle_id: `VEH-${pad(i, 4)}` }));
upsertAll('trip_events', 'EVT', (i) => ({ event_type: i % 4 === 0 ? 'DELAY_RISK' : 'MILESTONE', eta_minutes: 180 + i, dwell_minutes: i % 4 === 0 ? 75 : 20, quality_status: 'VALID' }));
upsertAll('driver_statuses', 'DRV', (i) => ({ driver_name: driverNames[(i - 1) % driverNames.length], duty_status: i % 5 === 0 ? 'BREAK' : 'DRIVING', hours_remaining: 8 - (i % 5), compliance_status: 'VALID' }));
upsertAll('iot_telemetry_events', 'IOT', (i) => ({ device_id: `IOT-${pad(i, 4)}`, temperature_c: i % 2 === 0 ? 3.5 : 21.0, door_open: false, battery_percent: 70 + (i % 30), quality_status: 'VALID' }));
printjson({ vehicle_positions: db.vehicle_positions.countDocuments(), trip_events: db.trip_events.countDocuments(), driver_statuses: db.driver_statuses.countDocuments(), iot_telemetry_events: db.iot_telemetry_events.countDocuments() });
