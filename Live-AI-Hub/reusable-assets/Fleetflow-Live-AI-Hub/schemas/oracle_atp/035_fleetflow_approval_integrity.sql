-- DBA deployment after 034. Validate in staging before enabling
-- FLEETFLOW_DURABLE_APPROVAL_RECEIPTS in the application.
WHENEVER SQLERROR EXIT SQL.SQLCODE ROLLBACK

BEGIN
  EXECUTE IMMEDIATE q'[
    CREATE TABLE fleetflowuser.ff_trip_approval_receipt (
      operator_name VARCHAR2(128 CHAR) NOT NULL,
      receipt_key VARCHAR2(64 CHAR) NOT NULL,
      request_hash VARCHAR2(64 CHAR) NOT NULL,
      trip_routing_id NUMBER NOT NULL REFERENCES fleetflowuser.ff_trip_routing(trip_routing_id) ON DELETE CASCADE,
      result_json CLOB NOT NULL CHECK (result_json IS JSON),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
      CONSTRAINT ff_trip_approval_receipt_pk PRIMARY KEY (operator_name, receipt_key)
    )
  ]';
EXCEPTION
  WHEN OTHERS THEN
    IF SQLCODE <> -955 THEN RAISE; END IF;
END;
/

CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_approval_receipt
  AS SELECT, INSERT ON fleetflowuser.ff_trip_approval_receipt
  WHERE operator_name = LOWER(TRIM(BOTH '"' FROM CAST(ORA_END_USER_CONTEXT.username AS VARCHAR2(128))))
    AND EXISTS (
      SELECT 1 FROM fleetflowuser.ff_trip_routing t
      JOIN fleetflowuser.ff_route_customers c ON c.route_customer_id = t.route_customer_id
      WHERE t.trip_routing_id = fleetflowuser.ff_trip_approval_receipt.trip_routing_id
        AND LOWER(c.operator_name) = LOWER(TRIM(BOTH '"' FROM CAST(ORA_END_USER_CONTEXT.username AS VARCHAR2(128))))
    )
  TO fleetflow_dds_employee_role;

BEGIN
  EXECUTE IMMEDIATE 'SET USE DATA GRANTS ONLY ON fleetflowuser.ff_trip_approval_receipt ENABLED';
END;
/

CREATE OR REPLACE TRIGGER fleetflowuser.ff_routing_dds_state_guard
BEFORE INSERT OR UPDATE OR DELETE ON fleetflowuser.ff_trip_routing
FOR EACH ROW
DECLARE
  l_actor VARCHAR2(128);
  l_previous VARCHAR2(32) := NVL(:OLD.status, 'NEW');
  l_next VARCHAR2(32) := NVL(:NEW.status, 'NEW');
BEGIN
  SELECT CAST(ORA_END_USER_CONTEXT.username AS VARCHAR2(128)) INTO l_actor FROM dual;
  IF l_actor IS NOT NULL THEN
    IF INSERTING AND l_next NOT IN ('NEW', 'RECOMMENDED') THEN
      raise_application_error(-20089, 'New trips must start in a draft state.');
    ELSIF DELETING AND l_previous NOT IN ('NEW', 'RECOMMENDED') THEN
      raise_application_error(-20089, 'Only draft trips may be deleted.');
    ELSIF UPDATING AND l_previous <> l_next AND NOT (
      (l_previous IN ('NEW', 'RECOMMENDED') AND l_next IN ('NEW', 'RECOMMENDED', 'APPROVED'))
      OR (l_previous = 'APPROVED' AND l_next IN ('CONFIRMED', 'HOLD'))
    ) THEN
      raise_application_error(-20089, 'This shipment transition is not allowed.');
    ELSIF UPDATING AND l_previous NOT IN ('NEW', 'RECOMMENDED') AND (
       UPDATING('SOURCE_LOCATION') OR UPDATING('DESTINATION')
       OR UPDATING('ROUTE_CUSTOMER_ID') OR UPDATING('ROUTE_DRIVER_ID')
       OR UPDATING('EQUIPMENT_ID') OR UPDATING('EQUIPMENT_QUANTITY')
       OR UPDATING('SHIPMENT_AT') OR UPDATING('SELECTED_ROUTE')
       OR UPDATING('APPROVED_BY') OR UPDATING('APPROVED_AT')
    ) THEN
      raise_application_error(-20089, 'Only a draft trip may be edited.');
    END IF;
  END IF;
  IF UPDATING THEN
    :NEW.recommendation_updated_at := SYSTIMESTAMP;
  END IF;
END;
/

DECLARE
  l_enabled NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_enabled
  FROM all_objects WHERE owner = 'FLEETFLOWUSER' AND object_name = 'FF_ROUTING_DDS_STATE_GUARD'
    AND object_type = 'TRIGGER' AND status = 'VALID';
  IF l_enabled <> 1 THEN
    raise_application_error(-20092, 'FleetFlow shipment state trigger did not compile.');
  END IF;
END;
/
