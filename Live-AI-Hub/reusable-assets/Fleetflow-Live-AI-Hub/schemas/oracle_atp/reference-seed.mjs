import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function csvRecords(filename) {
  const [header, ...rows] = readFileSync(resolve(filename), 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (!header || !rows.length) throw new Error(`Route-routing seed file ${filename} is empty.`);
  return rows.map((row) => row.split(',').map((value) => value.trim())).filter((row) => row.some(Boolean));
}

function oracleLiteral(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 200) throw new Error('Route-routing CSV contains an invalid reference value.');
  return `'${text.replaceAll("'", "''")}'`;
}

export function referenceSeedSql(sourceDirectory = 'database/oracle_atp') {
  const customers = csvRecords(resolve(sourceDirectory, 'customers.csv')).map(([name]) => name);
  const drivers = csvRecords(resolve(sourceDirectory, 'drivers.csv')).map(([name]) => name);
  const equipments = csvRecords(resolve(sourceDirectory, 'equipments.csv')).map(([name, timeSensitive]) => ({ name, timeSensitive: String(timeSensitive ?? '').toUpperCase() }));
  if (!customers.length || !drivers.length || !equipments.length || equipments.some(({ timeSensitive }) => !['Y', 'N'].includes(timeSensitive))) throw new Error('Route-routing CSV data is incomplete.');
  return [
    ...customers.map((name) => `MERGE INTO ff_route_customers target USING (SELECT ${oracleLiteral(name)} AS customer_name FROM dual) source ON (target.customer_name = source.customer_name) WHEN NOT MATCHED THEN INSERT (customer_name, operator_name) VALUES (source.customer_name, CASE WHEN dbms_random.value < 0.5 THEN 'operator1@mail.com' ELSE 'operator2@mail.com' END);`),
    ...drivers.map((name) => `MERGE INTO ff_route_drivers target USING (SELECT ${oracleLiteral(name)} AS driver_name FROM dual) source ON (target.driver_name = source.driver_name) WHEN NOT MATCHED THEN INSERT (driver_name) VALUES (source.driver_name);`),
    ...equipments.map(({ name, timeSensitive }) => `MERGE INTO ff_equipments target USING (SELECT ${oracleLiteral(name)} AS equipment_name, ${oracleLiteral(timeSensitive)} AS time_sensitive FROM dual) source ON (target.equipment_name = source.equipment_name) WHEN NOT MATCHED THEN INSERT (equipment_name, time_sensitive) VALUES (source.equipment_name, source.time_sensitive);`),
    'commit;',
  ].join('\n');
}
