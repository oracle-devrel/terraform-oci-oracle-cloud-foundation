-- Adds the immutable-at-approval Deep Data Security agent snapshot to Trip Routing.
-- Safe to rerun as FLEETFLOWUSER.
DECLARE
  l_exists NUMBER;
  PROCEDURE add_column_if_missing(p_name VARCHAR2, p_definition VARCHAR2) IS
  BEGIN
    SELECT COUNT(*) INTO l_exists
    FROM user_tab_columns
    WHERE table_name = 'FF_TRIP_ROUTING'
      AND column_name = p_name;
    IF l_exists = 0 THEN
      EXECUTE IMMEDIATE 'ALTER TABLE ff_trip_routing ADD (' || p_definition || ')';
    END IF;
  END;
BEGIN
  add_column_if_missing('DDS_AGENT_ID', 'dds_agent_id NUMBER');
  add_column_if_missing('DDS_AGENT_NAME', 'dds_agent_name VARCHAR2(200 CHAR)');
  add_column_if_missing('DDS_AGENT_USERNAME', 'dds_agent_username VARCHAR2(200 CHAR)');
  add_column_if_missing('DDS_AGENT_SELECTED_AT', 'dds_agent_selected_at TIMESTAMP WITH TIME ZONE');
END;
/

COMMIT;
