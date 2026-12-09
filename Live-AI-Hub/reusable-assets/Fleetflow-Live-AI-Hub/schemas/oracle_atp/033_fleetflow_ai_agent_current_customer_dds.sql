-- Oracle Deep Data Security grants for the FleetFlow AI Agent team.
--
-- Run as ADMIN after deploying 013_fleetflow_ai_agent.sql and after the local
-- end-user roles in 025_fleetflow_dds_local_direct_logon.sql exist. OCI IAM
-- deployments must map the equivalent IAM data role before this script runs.
--
-- The grants use current FF_ROUTE_CUSTOMERS.OPERATOR_NAME. They intentionally
-- do not use FF_TRIP_ROUTING.OPERATOR_NAME because that column is retained as
-- historical attribution and confirmed trips can retain an earlier operator.

WHENEVER SQLERROR EXIT SQL.SQLCODE

CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_trip_routing_operator
  AS SELECT
  ON fleetflowuser.ff_trip_routing
  WHERE EXISTS (
    SELECT 1
      FROM fleetflowuser.ff_route_customers customer
     WHERE customer.route_customer_id = fleetflowuser.ff_trip_routing.route_customer_id
       AND LOWER(customer.operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
  )
  TO fleetflow_dds_employee_role;

CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_route_customer_operator
  AS SELECT (route_customer_id, customer_name, operator_name)
  ON fleetflowuser.ff_route_customers
  WHERE LOWER(operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
  TO fleetflow_dds_employee_role;

CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_trip_summary_operator
  AS SELECT
  ON fleetflowuser.ff_trip_summary
  WHERE EXISTS (
    SELECT 1
      FROM fleetflowuser.ff_trip_routing routing
      JOIN fleetflowuser.ff_route_customers customer
        ON customer.route_customer_id = routing.route_customer_id
     WHERE routing.trip_id = fleetflowuser.ff_trip_summary.trip_id
       AND LOWER(customer.operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
  )
  TO fleetflow_dds_employee_role;

CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_ai_review_context_operator
  AS SELECT (review_id, trip_id, context_json, created_by_username, created_at)
  ON fleetflowuser.ff_ai_agent_review_context
  WHERE EXISTS (
    SELECT 1
      FROM fleetflowuser.ff_trip_routing routing
      JOIN fleetflowuser.ff_route_customers customer
        ON customer.route_customer_id = routing.route_customer_id
     WHERE routing.trip_id = fleetflowuser.ff_ai_agent_review_context.trip_id
       AND LOWER(customer.operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
  )
  TO fleetflow_dds_employee_role;

BEGIN
  EXECUTE IMMEDIATE 'SET USE DATA GRANTS ONLY ON fleetflowuser.ff_trip_routing ENABLED';
  EXECUTE IMMEDIATE 'SET USE DATA GRANTS ONLY ON fleetflowuser.ff_route_customers ENABLED';
  EXECUTE IMMEDIATE 'SET USE DATA GRANTS ONLY ON fleetflowuser.ff_trip_summary ENABLED';
  EXECUTE IMMEDIATE 'SET USE DATA GRANTS ONLY ON fleetflowuser.ff_ai_agent_review_context ENABLED';
END;
/

-- Direct local users invoke only the two application entry points. Tool
-- functions remain private to DBMS_CLOUD_AI_AGENT and are independently
-- guarded by fleetflow_agent_require_trip_access.  OCI IAM-only targets do
-- not create these optional local end users, so retain a successful, explicit
-- data-grant deployment and report the skipped local-only grants instead.
DECLARE
  PROCEDURE grant_local_entry_points(p_username IN VARCHAR2) IS
    l_user_count NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_user_count
      FROM dba_users
     WHERE username = p_username;
    IF l_user_count = 1 THEN
      EXECUTE IMMEDIATE 'GRANT EXECUTE ON fleetflowuser.fleetflow_agent_run_review TO "' || REPLACE(p_username, '"', '""') || '"';
      EXECUTE IMMEDIATE 'GRANT EXECUTE ON fleetflowuser.fleetflow_trip_status_agent_run TO "' || REPLACE(p_username, '"', '""') || '"';
    ELSE
      dbms_output.put_line('FLEETFLOW_DDS_LOCAL_ENTRY_GRANTS_SKIPPED=' || p_username || ' (end user does not exist)');
    END IF;
  END;
BEGIN
  grant_local_entry_points('operator1@mail.com');
  grant_local_entry_points('operator2@mail.com');
END;
/
