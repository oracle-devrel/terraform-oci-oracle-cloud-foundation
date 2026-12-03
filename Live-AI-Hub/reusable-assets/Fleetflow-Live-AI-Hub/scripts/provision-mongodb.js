const fleetflowPath = require('path');

try {
  db = connect(process.env.FLEETFLOW_MONGODB_URI);
  const source = process.env.FLEETFLOW_SCHEMA_SOURCE;
  load(fleetflowPath.join(source, 'mongodb/001_transport_setup.js'));
  if (process.env.FLEETFLOW_SEED_SOURCE_DATA === 'true') {
    process.env.FLEETFLOW_DRIVER_ROSTER_FILE = fleetflowPath.join(source, 'oracle_atp/drivers.csv');
    load(fleetflowPath.join(source, 'mongodb/002_transport_seed.js'));
  }
  print('Verified FleetFlow collections, indexes and view in fleetflow_execution.');
} catch (error) {
  const code = error.code === undefined ? '' : ` (code ${error.code})`;
  print(`MongoDB schema provisioning failed${code}. Check the connection and schema permissions.`);
  quit(1);
}
