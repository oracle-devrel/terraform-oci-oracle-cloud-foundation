-- DBA migration for the FleetFlow PDB. Apply after the local roles, tables,
-- AI procedures, Azure integration, and current-customer grants through 033.
-- Direct local DDS users authenticate each Node Thin pool.
-- Set passwords for the two service end users separately through the DBA's
-- secure credential workflow. For example, ALTER END USER FF_VECTOR_INDEXER
-- IDENTIFIED BY "<SET_ORACLE_DDS_PASSWORD_SECURELY>" and the same for FF_DRIVER_ADAPTER.
-- Supply passwords securely and do not put them in this script.
WHENEVER SQLERROR EXIT SQL.SQLCODE ROLLBACK
-- Check existing objects before the first implicitly committed DDL. Run as the
-- target DBA so objects inaccessible to the old application account are visible.
DECLARE
  missing VARCHAR2(4000);
BEGIN
  WITH required(owner, object_name) AS (
    SELECT 'FLEETFLOWUSER', column_value FROM TABLE(sys.odcivarchar2list(
      'FF_ROUTE_CUSTOMERS','FF_ROUTE_DRIVERS','FF_EQUIPMENTS','FF_SHIPPING_LOCATIONS',
      'FF_INVENTORY_AVAILABILITY','FF_TRIP_ROUTING','FF_TRIP_SUMMARY','FLEETFLOW_AGENT_REQUIRE_TRIP_ACCESS',
      'ENQUEUE_REPORT_VECTOR','FLEETFLOW_AGENT_RUN_REVIEW','FLEETFLOW_TRIP_STATUS_AGENT_RUN'))
    -- fleetflow-bootstrap: begin integration
    UNION ALL
    SELECT 'ADMIN', column_value FROM TABLE(sys.odcivarchar2list(
      'FLEETFLOW_CUSTOMER_ACCOUNT_V','FLEETFLOW_SALES_ORDER_V','FLEETFLOW_ORDER_LINE_V',
      'FLEETFLOW_DELIVERY_COMMITMENT_V','FLEETFLOW_CUSTOMER_CONTACTS_JSON','FLEETFLOW_CUSTOMER_ACCOUNT_API'))
    -- fleetflow-bootstrap: end integration
  )
  SELECT LISTAGG(r.owner||'.'||r.object_name, ', ') WITHIN GROUP (ORDER BY r.owner,r.object_name)
    INTO missing FROM required r
   WHERE NOT EXISTS (SELECT 1 FROM dba_objects o
                      WHERE o.owner=r.owner AND o.object_name=r.object_name AND o.status='VALID'
                        AND o.object_type IN ('TABLE','VIEW','MATERIALIZED VIEW','PROCEDURE','FUNCTION','PACKAGE'));
  IF missing IS NOT NULL THEN
    raise_application_error(-20090,'Install or repair required FleetFlow objects before migration 034: '||missing);
  END IF;
END;
/


CREATE ROLE IF NOT EXISTS ff_dds_runtime_exec;
CREATE ROLE IF NOT EXISTS ff_dds_maintenance_exec;
CREATE ROLE IF NOT EXISTS ff_dds_index_exec;
CREATE DATA ROLE IF NOT EXISTS ff_dds_maintenance;
CREATE DATA ROLE IF NOT EXISTS ff_dds_indexer;
CREATE END USER IF NOT EXISTS ff_vector_indexer;
CREATE END USER IF NOT EXISTS ff_driver_adapter;
CREATE DATA ROLE IF NOT EXISTS ff_dds_driver_lookup;
CREATE ROLE IF NOT EXISTS ff_dds_driver_exec;
CREATE ROLE IF NOT EXISTS ff_dds_service_logon;
GRANT CREATE SESSION TO ff_dds_service_logon;

CREATE OR REPLACE PROCEDURE fleetflowuser.ff_transfer_customer_operator(
  p_customer NUMBER, p_operator VARCHAR2
) AUTHID DEFINER AS
  l_actor VARCHAR2(128);
BEGIN
  SELECT LOWER(TRIM(BOTH '"' FROM CAST(ORA_END_USER_CONTEXT.username AS VARCHAR2(128)))) INTO l_actor FROM dual;
  IF l_actor IS NULL OR p_operator IS NULL OR p_operator NOT IN ('operator1@mail.com','operator2@mail.com') THEN
    raise_application_error(-20085, 'Invalid customer transfer.');
  END IF;
  UPDATE fleetflowuser.ff_route_customers SET operator_name = p_operator
   WHERE route_customer_id = p_customer AND LOWER(operator_name) = l_actor;
  IF SQL%ROWCOUNT <> 1 THEN
    raise_application_error(-20085, 'The route customer is not assigned to the signed-in operator.');
  END IF;
END;
/

CREATE OR REPLACE PROCEDURE fleetflowuser.ff_enqueue_own_vector(p_trip_id VARCHAR2)
AUTHID DEFINER AS
  l_customer NUMBER;
BEGIN
  l_customer := fleetflowuser.fleetflow_agent_require_trip_access(p_trip_id);
  fleetflowuser.enqueue_report_vector(p_trip_id);
END;
/

CREATE OR REPLACE FUNCTION fleetflowuser.ff_knowledge_answer(p_prompt CLOB)
RETURN CLOB AUTHID DEFINER AS
BEGIN
  RETURN dbms_cloud_ai.generate(prompt => p_prompt, profile_name => 'fleetflow_fleet_knowledge_profile', action => 'chat');
END;
/

-- ADMIN owns the Azure projections and their private link. Preserve their
-- result columns and keep remote link resolution within the owner's routine.
-- fleetflow-bootstrap: begin integration
CREATE OR REPLACE PROCEDURE admin.ff_dds_read_azure_view(p_dataset VARCHAR2, p_customer VARCHAR2)
AUTHID DEFINER AS
  c SYS_REFCURSOR;
BEGIN
  CASE p_dataset
    WHEN 'FLEETFLOW_CUSTOMER_ACCOUNT_V' THEN
      IF p_customer IS NULL THEN OPEN c FOR SELECT * FROM admin.fleetflow_customer_account_v;
      ELSE OPEN c FOR SELECT * FROM admin.fleetflow_customer_account_v WHERE "customer_id"=p_customer;
      END IF;
    WHEN 'CUSTOMER_IDS' THEN OPEN c FOR SELECT "customer_id" FROM admin.fleetflow_customer_account_v ORDER BY "customer_id" FETCH FIRST 100 ROWS ONLY;
    WHEN 'FLEETFLOW_SALES_ORDER_V' THEN OPEN c FOR SELECT * FROM admin.fleetflow_sales_order_v;
    WHEN 'FLEETFLOW_ORDER_LINE_V' THEN OPEN c FOR SELECT * FROM admin.fleetflow_order_line_v;
    WHEN 'FLEETFLOW_DELIVERY_COMMITMENT_V' THEN OPEN c FOR SELECT * FROM admin.fleetflow_delivery_commitment_v;
    ELSE raise_application_error(-20088,'Unknown FleetFlow Azure dataset.');
  END CASE;
  dbms_sql.return_result(c);
END;
/
-- fleetflow-bootstrap: end integration

-- Data links are resolved by their owner. Only fixed datasets are accepted.
CREATE OR REPLACE PROCEDURE fleetflowuser.ff_read_linked_dataset(p_kind VARCHAR2, p_lane VARCHAR2)
AUTHID DEFINER AS
  c SYS_REFCURSOR;
BEGIN
  CASE p_kind
    WHEN 'vehicle-positions' THEN OPEN c FOR 'select * from vehicle_positions@MONGODB_ATLAS_LINK_CO2';
    WHEN 'trip-events' THEN OPEN c FOR 'select * from trip_events@MONGODB_ATLAS_LINK_CO2';
    WHEN 'iot-telemetry' THEN OPEN c FOR 'select * from iot_telemetry_events@MONGODB_ATLAS_LINK_CO2';
    WHEN 'cost-kpis' THEN OPEN c FOR 'select * from LOGI_GOLD.COST_KPI_FACT@DBX_ICEBERG_CATALOG_JC';
    WHEN 'risk-features' THEN OPEN c FOR 'select * from LOGI_GOLD.ETA_RISK_FEATURE@DBX_ICEBERG_CATALOG_JC';
    WHEN 'route-risk' THEN OPEN c FOR
      q'[select trip_or_lane_id, risk_level, confidence from LOGI_GOLD.ETA_RISK_FEATURE@DBX_ICEBERG_CATALOG_JC
         where lower(trim(trip_or_lane_id)) = lower(trim(:lane))
         order by period_end desc, case upper(risk_level) when 'HIGH' then 3 when 'MEDIUM' then 2 when 'LOW' then 1 else 0 end desc,
                  confidence desc fetch first 1 rows only]' USING p_lane;
    ELSE raise_application_error(-20088,'Unknown FleetFlow dataset.');
  END CASE;
  dbms_sql.return_result(c);
END;
/

CREATE OR REPLACE PROCEDURE fleetflowuser.ff_read_driver_statuses AUTHID DEFINER AS
  c SYS_REFCURSOR;
BEGIN
  OPEN c FOR 'select * from driver_statuses@MONGODB_ATLAS_LINK_CO2';
  dbms_sql.return_result(c);
END;
/

CREATE OR REPLACE PROCEDURE fleetflowuser.ff_update_risk(p_id VARCHAR2, p_changes CLOB)
AUTHID DEFINER AS
  c SYS_REFCURSOR;
  j JSON_OBJECT_T := JSON_OBJECT_T.parse(p_changes);
BEGIN
  EXECUTE IMMEDIATE q'[update LOGI_GOLD.ETA_RISK_FEATURE@DBX_ICEBERG_CATALOG_JC
    set trip_or_lane_id=:lane, period_start=to_date(:s,'YYYY-MM-DD'), period_end=to_date(:e,'YYYY-MM-DD'),
        feature_code=:code, feature_definition=:definition, value=:v, unit=:u, confidence=:c,
        model_version=:model, risk_level=:risk, freshness_status=:fresh, quality_status=:quality, lineage_json=:lineage
    where feature_id=:id]' USING j.get_string('tripOrLaneId'), j.get_string('periodStart'), j.get_string('periodEnd'),
       j.get_string('featureCode'), j.get_string('featureDefinition'), j.get_number('value'), j.get_string('unit'),
       j.get_number('confidence'), j.get_string('modelVersion'), j.get_string('riskLevel'),
       j.get_string('freshnessStatus'), j.get_string('qualityStatus'), j.get_string('lineageJson'), p_id;
  OPEN c FOR 'select * from LOGI_GOLD.ETA_RISK_FEATURE@DBX_ICEBERG_CATALOG_JC where feature_id=:id' USING p_id;
  dbms_sql.return_result(c);
END;
/

CREATE OR REPLACE PROCEDURE fleetflowuser.ff_delete_risks(p_ids CLOB)
AUTHID DEFINER AS
  c SYS_REFCURSOR;
  ids JSON_ARRAY_T := JSON_ARRAY_T.parse(p_ids);
  deleted JSON_ARRAY_T := JSON_ARRAY_T();
  serialized CLOB;
  id VARCHAR2(128);
BEGIN
  IF ids.get_size NOT BETWEEN 1 AND 500 THEN raise_application_error(-20089,'Invalid risk selection.'); END IF;
  FOR i IN 0 .. ids.get_size - 1 LOOP
    id := ids.get_string(i);
    EXECUTE IMMEDIATE 'delete from LOGI_GOLD.ETA_RISK_FEATURE@DBX_ICEBERG_CATALOG_JC where feature_id=:id' USING id;
    IF SQL%ROWCOUNT > 0 THEN deleted.append(id); END IF;
  END LOOP;
  serialized := deleted.to_clob();
  OPEN c FOR SELECT feature_id FROM JSON_TABLE(serialized, '$[*]' COLUMNS(feature_id VARCHAR2(128) PATH '$'));
  dbms_sql.return_result(c);
END;
/

-- The operator's trip and summary writes follow current customer ownership.
CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_trip_operator_write AS INSERT, UPDATE, DELETE
  ON fleetflowuser.ff_trip_routing WHERE EXISTS (
    SELECT 1 FROM fleetflowuser.ff_route_customers c
     WHERE c.route_customer_id = fleetflowuser.ff_trip_routing.route_customer_id
       AND LOWER(c.operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
  ) TO fleetflow_dds_employee_role;
CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_summary_operator_write AS INSERT, UPDATE
  ON fleetflowuser.ff_trip_summary WHERE EXISTS (
    SELECT 1 FROM fleetflowuser.ff_trip_routing r JOIN fleetflowuser.ff_route_customers c ON c.route_customer_id=r.route_customer_id
     WHERE r.trip_id=fleetflowuser.ff_trip_summary.trip_id AND LOWER(c.operator_name)=LOWER(ORA_END_USER_CONTEXT.username)
  ) TO fleetflow_dds_employee_role;

GRANT SELECT ON fleetflowuser.ff_route_drivers TO ff_dds_runtime_exec;
GRANT SELECT ON fleetflowuser.ff_equipments TO ff_dds_runtime_exec;
GRANT SELECT ON fleetflowuser.ff_shipping_locations TO ff_dds_runtime_exec;
GRANT SELECT ON fleetflowuser.ff_inventory_availability TO ff_dds_runtime_exec;
GRANT EXECUTE ON fleetflowuser.ff_transfer_customer_operator TO ff_dds_runtime_exec;
GRANT EXECUTE ON fleetflowuser.ff_enqueue_own_vector TO ff_dds_runtime_exec;
GRANT EXECUTE ON fleetflowuser.ff_knowledge_answer TO ff_dds_runtime_exec;
GRANT EXECUTE ON fleetflowuser.ff_read_linked_dataset TO ff_dds_runtime_exec;
GRANT EXECUTE ON fleetflowuser.fleetflow_agent_run_review TO ff_dds_runtime_exec;
GRANT EXECUTE ON fleetflowuser.fleetflow_trip_status_agent_run TO ff_dds_runtime_exec;
-- fleetflow-bootstrap: begin integration
GRANT EXECUTE ON admin.ff_dds_read_azure_view TO ff_dds_runtime_exec;
GRANT EXECUTE ON admin.fleetflow_customer_contacts_json TO ff_dds_runtime_exec;
-- fleetflow-bootstrap: end integration
GRANT ff_dds_runtime_exec TO fleetflow_dds_employee_role;
GRANT EXECUTE ON fleetflowuser.ff_read_driver_statuses TO ff_dds_runtime_exec, ff_dds_driver_exec;
GRANT ff_dds_driver_exec, ff_dds_service_logon TO ff_dds_driver_lookup;
GRANT DATA ROLE ff_dds_driver_lookup TO ff_driver_adapter;

-- Assign ff_dds_maintenance only to authorized users of the administration screens.
GRANT INSERT, UPDATE, DELETE ON fleetflowuser.ff_shipping_locations TO ff_dds_maintenance_exec;
-- fleetflow-bootstrap: begin integration
GRANT EXECUTE ON admin.fleetflow_customer_account_api TO ff_dds_maintenance_exec;
-- fleetflow-bootstrap: end integration
GRANT EXECUTE ON fleetflowuser.ff_update_risk TO ff_dds_maintenance_exec;
GRANT EXECUTE ON fleetflowuser.ff_delete_risks TO ff_dds_maintenance_exec;
GRANT ff_dds_maintenance_exec TO ff_dds_maintenance;

-- Background jobs use a dedicated local identity with its own pool.
-- Grant its role only to this end user so interactive sessions cannot inherit it.
CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_index_routes AS SELECT
 ON fleetflowuser.ff_trip_routing WHERE status IN ('APPROVED','CONFIRMED','HOLD') TO ff_dds_indexer;
CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_index_summaries AS SELECT, INSERT, UPDATE
 ON fleetflowuser.ff_trip_summary WHERE EXISTS (
   SELECT 1 FROM fleetflowuser.ff_trip_routing r WHERE r.trip_id=fleetflowuser.ff_trip_summary.trip_id
     AND r.status IN ('APPROVED','CONFIRMED','HOLD')
 ) TO ff_dds_indexer;
GRANT EXECUTE ON fleetflowuser.enqueue_report_vector TO ff_dds_index_exec;
GRANT ff_dds_index_exec, ff_dds_service_logon TO ff_dds_indexer;
GRANT DATA ROLE ff_dds_indexer TO ff_vector_indexer;

DECLARE
  invalid_count NUMBER;
BEGIN
  SELECT COUNT(*) INTO invalid_count FROM all_objects
   WHERE status='INVALID' AND ((owner='ADMIN' AND object_name='FF_DDS_READ_AZURE_VIEW')
      OR (owner='FLEETFLOWUSER' AND object_name IN
    ('FF_TRANSFER_CUSTOMER_OPERATOR','FF_ENQUEUE_OWN_VECTOR','FF_KNOWLEDGE_ANSWER','FF_READ_LINKED_DATASET','FF_UPDATE_RISK','FF_DELETE_RISKS','FF_READ_DRIVER_STATUSES')));
  IF invalid_count > 0 THEN raise_application_error(-20090,'Review ALL_ERRORS for invalid FleetFlow migration routines.'); END IF;
END;
/
