DECLARE
  missing VARCHAR2(4000);
  invalid VARCHAR2(4000);
  n NUMBER;
BEGIN
  SELECT LISTAGG(required.column_value, ', ') WITHIN GROUP (ORDER BY required.column_value)
    INTO missing
    FROM TABLE(sys.odcivarchar2list(
      'FF_SHIPMENT', 'FF_LOAD', 'FF_HUB', 'FF_STOP', 'FF_TRIP', 'FF_ROUTE_PLAN',
      'FF_INVENTORY_AVAILABILITY', 'FF_OUTBOUND_SHIPMENT', 'FF_LOCATION_LANE',
      'FF_ROUTE_CUSTOMERS', 'FF_ROUTE_DRIVERS', 'FF_EQUIPMENTS', 'FF_TRIP_ROUTING',
      'FF_TRIP_SUMMARY', 'FF_SHIPPING_LOCATIONS', 'EMPLOYEES', 'FF_DDS_EMPLOYEES_V',
      'FF_TRIP_CONTEXT_DV', 'FF_LOAD_ASSIGNMENT_DV', 'FF_TRANSPORT_API',
      'FF_TRIP_APPROVAL_RECEIPT', 'FF_ROUTING_DDS_STATE_GUARD', 'FF_TRANSFER_CUSTOMER_OPERATOR',
      'FF_TRIP_ROUTING_OPERATOR_BIU', 'FF_ROUTE_CUSTOMERS_OPERATOR_AU',
      'FF_ENQUEUE_OWN_VECTOR', 'FF_READ_DRIVER_STATUSES', 'FF_AI_AGENT_REVIEW_CONTEXT',
      'FLEETFLOW_AGENT_REQUIRE_TRIP_ACCESS', 'FLEETFLOW_AGENT_PURGE_EXPIRED_REVIEW_CONTEXT',
      'FLEETFLOW_AGENT_RUN_REVIEW', 'FLEETFLOW_TRIP_STATUS_AGENT_RUN', 'PROCESS_REPORT_VECTOR'
    )) required
   WHERE NOT EXISTS (
     SELECT 1 FROM dba_objects o
      WHERE o.owner = 'FLEETFLOWUSER' AND o.object_name = required.column_value AND o.status = 'VALID'
   );
  IF missing IS NOT NULL THEN
    dbms_output.put_line('FLEETFLOW_VERIFY missing ' || missing);
    raise_application_error(-20094, 'FleetFlow schema is missing required valid objects.');
  END IF;

  SELECT LISTAGG(object_name || ' (' || object_type || ')', ', ' ON OVERFLOW TRUNCATE)
           WITHIN GROUP (ORDER BY object_name, object_type)
    INTO invalid FROM dba_objects WHERE owner = 'FLEETFLOWUSER' AND status = 'INVALID';
  IF invalid IS NOT NULL THEN
    dbms_output.put_line('FLEETFLOW_VERIFY invalid ' || invalid);
    raise_application_error(-20094, 'FleetFlow contains invalid objects.');
  END IF;

  SELECT COUNT(DISTINCT grant_name) INTO n FROM dba_data_grants
   WHERE grantee = 'FLEETFLOW_DDS_EMPLOYEE_ROLE' AND object_owner = 'FLEETFLOWUSER'
     AND grant_name IN ('FF_DDS_TRIP_ROUTING_OPERATOR', 'FF_DDS_TRIP_OPERATOR_WRITE', 'FF_DDS_APPROVAL_RECEIPT');
  IF n <> 3 THEN
    raise_application_error(-20094, 'Required FleetFlow DDS grants are missing.');
  END IF;
END;
/
