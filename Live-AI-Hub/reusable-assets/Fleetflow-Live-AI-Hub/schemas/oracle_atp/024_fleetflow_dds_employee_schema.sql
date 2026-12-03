-- FleetFlow locally managed Oracle Deep Data Security employee domain.
-- Run this script as FLEETFLOWUSER in the LogisticsDB Autonomous AI Database.
-- The ADMIN deployment that creates end users, data roles, and data grants is
-- in 025_fleetflow_dds_local_direct_logon.sql.

DECLARE
  l_exists NUMBER;
BEGIN
  SELECT COUNT(*) INTO l_exists
  FROM user_tables
  WHERE table_name = 'EMPLOYEES';

  IF l_exists = 0 THEN
    EXECUTE IMMEDIATE q'[
      CREATE TABLE employees (
        employee_id       NUMBER PRIMARY KEY,
        first_name        VARCHAR2(50 CHAR) NOT NULL,
        last_name         VARCHAR2(50 CHAR) NOT NULL,
        email             VARCHAR2(128 CHAR) NOT NULL,
        manager_email     VARCHAR2(128 CHAR),
        job_code          VARCHAR2(32 CHAR) NOT NULL,
        department_id     NUMBER NOT NULL,
        phone_number      VARCHAR2(30 CHAR),
        employee_status   VARCHAR2(16 CHAR) DEFAULT 'ACTIVE' NOT NULL,
        CONSTRAINT employees_email_uk UNIQUE (email),
        CONSTRAINT employees_status_ck CHECK (employee_status IN ('ACTIVE', 'INACTIVE'))
      )
    ]';
  END IF;
END;
/

-- Two deterministic local end-user identities used by the FleetFlow DDS demo.
-- Match on the stable employee ID so reruns rename the previous agent identities.
MERGE INTO employees target
USING (
  SELECT 100 AS employee_id, 'Avery' AS first_name, 'Agent' AS last_name,
         'operator1@mail.com' AS email, 'operator2@mail.com' AS manager_email,
         'DISPATCH_AGENT' AS job_code, 10 AS department_id,
         '555-0100' AS phone_number
  FROM dual
) source
ON (target.employee_id = source.employee_id)
WHEN MATCHED THEN UPDATE SET
  target.first_name = source.first_name,
  target.last_name = source.last_name,
  target.email = source.email,
  target.manager_email = source.manager_email,
  target.job_code = source.job_code,
  target.department_id = source.department_id,
  target.phone_number = source.phone_number,
  target.employee_status = 'ACTIVE'
WHEN NOT MATCHED THEN INSERT (
  employee_id, first_name, last_name, email, manager_email,
  job_code, department_id, phone_number, employee_status
) VALUES (
  source.employee_id, source.first_name, source.last_name, source.email, source.manager_email,
  source.job_code, source.department_id, source.phone_number, 'ACTIVE'
);

MERGE INTO employees target
USING (
  SELECT 200 AS employee_id, 'Morgan' AS first_name, 'Manager' AS last_name,
         'operator2@mail.com' AS email, CAST(NULL AS VARCHAR2(128 CHAR)) AS manager_email,
         'DISPATCH_MANAGER' AS job_code, 10 AS department_id,
         '555-0200' AS phone_number
  FROM dual
) source
ON (target.employee_id = source.employee_id)
WHEN MATCHED THEN UPDATE SET
  target.first_name = source.first_name,
  target.last_name = source.last_name,
  target.email = source.email,
  target.manager_email = source.manager_email,
  target.job_code = source.job_code,
  target.department_id = source.department_id,
  target.phone_number = source.phone_number,
  target.employee_status = 'ACTIVE'
WHEN NOT MATCHED THEN INSERT (
  employee_id, first_name, last_name, email, manager_email,
  job_code, department_id, phone_number, employee_status
) VALUES (
  source.employee_id, source.first_name, source.last_name, source.email, source.manager_email,
  source.job_code, source.department_id, source.phone_number, 'ACTIVE'
);

-- The application queries only this projection. Data grants are defined on
-- EMPLOYEES so that every access path is constrained by the same policy.
CREATE OR REPLACE VIEW ff_dds_employees_v AS
SELECT employee_id,
       first_name,
       last_name,
       email AS user_name,
       job_code,
       department_id,
       phone_number
FROM employees
WHERE employee_status = 'ACTIVE';

COMMIT;
