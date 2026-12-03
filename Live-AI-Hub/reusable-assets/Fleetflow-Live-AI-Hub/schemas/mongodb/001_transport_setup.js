// FleetFlow MongoDB execution evidence. Run with mongosh against a dedicated database.
const dbName = 'fleetflow_execution';
db = db.getSiblingDB(dbName);

const eventValidator = {
  $jsonSchema: {
    bsonType: 'object', required: ['event_id', 'trip_id', 'customer_id', 'order_id', 'event_at', 'source_version', 'payload'],
    properties: {
      event_id: { bsonType: 'string' }, trip_id: { bsonType: 'string' }, customer_id: { bsonType: 'string' },
      order_id: { bsonType: 'string' }, event_at: { bsonType: 'date' }, source_version: { bsonType: 'string' },
      payload: { bsonType: 'object' }
    }
  }
};

['vehicle_positions', 'trip_events', 'driver_statuses', 'iot_telemetry_events'].forEach((name) => {
  const [existing] = db.getCollectionInfos({ name });
  if (!existing) db.createCollection(name, { validator: eventValidator, validationLevel: 'strict', validationAction: 'error' });
  else if (existing.type !== 'collection') throw new Error(`${name} must be a MongoDB collection.`);
  db[name].createIndex({ trip_id: 1, event_at: -1 }, { name: 'trip_time_ix' });
  db[name].createIndex({ customer_id: 1, order_id: 1 }, { name: 'tenant_order_ix' });
  db[name].createIndex({ event_id: 1 }, { unique: true, name: 'event_id_uk' });
});

// Bounded, read-only shape used by the federation contract.
const [evidenceView] = db.getCollectionInfos({ name: 'v_recent_trip_evidence' });
if (!evidenceView) {
  db.createView('v_recent_trip_evidence', 'trip_events', [
    { $project: { _id: 0, event_id: 1, trip_id: 1, customer_id: 1, order_id: 1, event_at: 1, source_version: 1, payload: 1 } }
  ]);
} else if (evidenceView.type !== 'view' || evidenceView.options.viewOn !== 'trip_events') {
  throw new Error('v_recent_trip_evidence must be a view over trip_events.');
}
