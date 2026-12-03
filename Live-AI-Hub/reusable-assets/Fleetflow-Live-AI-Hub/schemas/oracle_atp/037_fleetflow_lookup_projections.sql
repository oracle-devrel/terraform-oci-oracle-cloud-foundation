-- Run as an approved DBA after 034. Existing shared-board routines are retained.
WHENEVER SQLERROR EXIT SQL.SQLCODE ROLLBACK

CREATE OR REPLACE PROCEDURE admin.ff_dds_customer_subscription_by_name(p_name VARCHAR2)
AUTHID DEFINER AS
  c SYS_REFCURSOR;
BEGIN
  IF TRIM(p_name) IS NULL OR LENGTH(p_name) > 240 THEN
    raise_application_error(-20088, 'Invalid customer evidence lookup.');
  END IF;
  OPEN c FOR SELECT "customer_id", "name", "region_code", "status"
    FROM admin.fleetflow_customer_account_v
    WHERE LOWER(TRIM("name")) = LOWER(TRIM(p_name))
    ORDER BY "customer_id"
    FETCH FIRST 100 ROWS ONLY;
  dbms_sql.return_result(c);
END;
/

CREATE OR REPLACE PROCEDURE fleetflowuser.ff_dds_latest_driver_status(p_driver VARCHAR2)
AUTHID DEFINER AS
  c SYS_REFCURSOR;
BEGIN
  IF TRIM(p_driver) IS NULL OR LENGTH(p_driver) > 240 THEN
    raise_application_error(-20088, 'Invalid driver evidence lookup.');
  END IF;
  OPEN c FOR
    SELECT event_at, payload_driver_name, payload_duty_status,
           payload_compliance_status, payload_hours_remaining
      FROM driver_statuses@MONGODB_ATLAS_LINK_CO2
      WHERE LOWER(TRIM(payload_driver_name)) = LOWER(TRIM(p_driver))
      ORDER BY event_at DESC NULLS LAST
      FETCH FIRST 1 ROW ONLY;
  dbms_sql.return_result(c);
END;
/

GRANT EXECUTE ON admin.ff_dds_customer_subscription_by_name TO ff_dds_runtime_exec;
GRANT EXECUTE ON fleetflowuser.ff_dds_latest_driver_status TO ff_dds_runtime_exec, ff_dds_driver_exec;

CREATE OR REPLACE PROCEDURE fleetflowuser.ff_dds_fleet_overview
AUTHID DEFINER AS
  c SYS_REFCURSOR;
BEGIN
  OPEN c FOR
    SELECT 'count' AS category, 'vehiclePositions' AS label, COUNT(*) AS row_count
      FROM vehicle_positions@MONGODB_ATLAS_LINK_CO2
    UNION ALL
    SELECT 'count', 'iotTelemetry', COUNT(*) FROM iot_telemetry_events@MONGODB_ATLAS_LINK_CO2
    UNION ALL
    SELECT 'event', NVL(payload_event_type, 'Unspecified'), COUNT(*)
      FROM trip_events@MONGODB_ATLAS_LINK_CO2 GROUP BY NVL(payload_event_type, 'Unspecified')
    UNION ALL
    SELECT 'duty', NVL(payload_duty_status, 'Unspecified'), COUNT(*)
      FROM driver_statuses@MONGODB_ATLAS_LINK_CO2 GROUP BY NVL(payload_duty_status, 'Unspecified');
  dbms_sql.return_result(c);
END;
/
GRANT EXECUTE ON fleetflowuser.ff_dds_fleet_overview TO ff_dds_runtime_exec;
