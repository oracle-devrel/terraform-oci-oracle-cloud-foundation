-- Set each new local end-user password separately through the approved DBA workflow.
-- FleetFlow direct logon policy for locally managed Oracle Deep Data Security users.
-- Run this script as ADMIN against the same LogisticsDB service after
-- 024_fleetflow_dds_employee_schema.sql has run as FLEETFLOWUSER.
--

WHENEVER SQLERROR EXIT SQL.SQLCODE


CREATE END USER IF NOT EXISTS "operator1@mail.com";
CREATE END USER IF NOT EXISTS "operator2@mail.com";

CREATE ROLE IF NOT EXISTS fleetflow_dds_direct_logon_role;
GRANT CREATE SESSION TO fleetflow_dds_direct_logon_role;

CREATE DATA ROLE IF NOT EXISTS fleetflow_dds_employee_role;
CREATE DATA ROLE IF NOT EXISTS fleetflow_dds_manager_role;

-- A local end user must receive a conventional connection privilege through
-- a data role before it can create a direct, password-authenticated session.
GRANT fleetflow_dds_direct_logon_role TO fleetflow_dds_employee_role;

GRANT DATA ROLE fleetflow_dds_employee_role TO "operator1@mail.com";
GRANT DATA ROLE fleetflow_dds_employee_role TO "operator2@mail.com";
GRANT DATA ROLE fleetflow_dds_manager_role TO "operator2@mail.com";

CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_employee_self
  AS SELECT (employee_id, first_name, last_name, email, job_code, department_id, phone_number)
  ON fleetflowuser.employees
  WHERE LOWER(email) = LOWER(ORA_END_USER_CONTEXT.username)
  TO fleetflow_dds_employee_role;

CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_manager_team
  AS SELECT (employee_id, first_name, last_name, email, job_code, department_id, phone_number)
  ON fleetflowuser.employees
  WHERE LOWER(manager_email) = LOWER(ORA_END_USER_CONTEXT.username)
  TO fleetflow_dds_manager_role;

-- Every local operator can read only Trip Routing rows assigned to their
-- matching FF_ROUTE_CUSTOMERS.OPERATOR_NAME. This is the same end-user
-- identity the FleetFlow gateway authenticates for the Dispatch Queue.
-- fleetflow-bootstrap: begin superseded
CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_trip_routing_operator
  AS SELECT
  ON fleetflowuser.ff_trip_routing
  WHERE LOWER(operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
  TO fleetflow_dds_employee_role;
-- fleetflow-bootstrap: end superseded

-- An operator may administer only route customers currently assigned to that
-- same identity. Changing OPERATOR_NAME transfers the customer to the other
-- operator, so it disappears from the current operator's scoped result set.
CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_route_customer_operator
  AS SELECT (route_customer_id, customer_name, operator_name)
  ON fleetflowuser.ff_route_customers
  WHERE LOWER(operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
  TO fleetflow_dds_employee_role;

CREATE OR REPLACE DATA GRANT fleetflowuser.ff_dds_route_customer_operator_update
  AS UPDATE (operator_name)
  ON fleetflowuser.ff_route_customers
  WHERE LOWER(operator_name) = LOWER(ORA_END_USER_CONTEXT.username)
  TO fleetflow_dds_employee_role;

-- Reject access that is not explicitly authorized by a FleetFlow DDS data grant.
-- Run through dynamic SQL because SQLcl otherwise interprets leading SET as a
-- client command rather than sending the Oracle DDS statement to the server.
BEGIN
  EXECUTE IMMEDIATE 'SET USE DATA GRANTS ONLY ON fleetflowuser.employees ENABLED';
  EXECUTE IMMEDIATE 'SET USE DATA GRANTS ONLY ON fleetflowuser.ff_trip_routing ENABLED';
  EXECUTE IMMEDIATE 'SET USE DATA GRANTS ONLY ON fleetflowuser.ff_route_customers ENABLED';
END;
/
-- Retire the previous demo identities after the replacement users and grants
-- exist. DROP ... IF EXISTS keeps a fresh installation rerunnable.
DROP END USER IF EXISTS "agent1@mail.com";
DROP END USER IF EXISTS "agent2@mail.com";

