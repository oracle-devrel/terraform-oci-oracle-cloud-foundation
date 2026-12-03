/*
  Writable Customer Account boundary for the Azure SQL database link.
  Run as ADMIN after 007_crm_azure_views.sql. FLEETFLOWUSER can invoke only
  these validated procedures; it never receives access to AZURE_SQL_LINK.
*/

CREATE OR REPLACE PACKAGE fleetflow_customer_account_api AUTHID DEFINER AS
  PROCEDURE update_account (
    p_customer_id IN VARCHAR2,
    p_name        IN VARCHAR2,
    p_region_code IN VARCHAR2 DEFAULT NULL,
    p_status      IN VARCHAR2 DEFAULT NULL
  );

  PROCEDURE delete_accounts (
    p_customer_ids IN SYS.ODCIVARCHAR2LIST
  );
END fleetflow_customer_account_api;
/

CREATE OR REPLACE PACKAGE BODY fleetflow_customer_account_api AS
  PROCEDURE assert_customer_id (p_customer_id IN VARCHAR2) AS
  BEGIN
    IF p_customer_id IS NULL OR LENGTH(p_customer_id) > 64 OR NOT REGEXP_LIKE(p_customer_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') THEN
      RAISE_APPLICATION_ERROR(-20091, 'A valid customer identifier is required.');
    END IF;
  END;

  PROCEDURE update_account (
    p_customer_id IN VARCHAR2,
    p_name        IN VARCHAR2,
    p_region_code IN VARCHAR2 DEFAULT NULL,
    p_status      IN VARCHAR2 DEFAULT NULL
  ) AS
    l_rows PLS_INTEGER;
  BEGIN
    assert_customer_id(p_customer_id);
    IF p_name IS NULL OR LENGTH(TRIM(p_name)) = 0 OR LENGTH(p_name) > 240 OR INSTR(p_name, CHR(10)) > 0 OR INSTR(p_name, CHR(13)) > 0 THEN
      RAISE_APPLICATION_ERROR(-20092, 'A valid customer name is required.');
    END IF;
    IF p_region_code IS NOT NULL AND (LENGTH(p_region_code) > 32 OR NOT REGEXP_LIKE(p_region_code, '^[A-Z0-9][A-Z0-9_-]*$')) THEN
      RAISE_APPLICATION_ERROR(-20093, 'A valid customer region code is required.');
    END IF;
    IF p_status IS NOT NULL AND p_status NOT IN ('ACTIVE', 'SUSPENDED', 'EXPIRED') THEN
      RAISE_APPLICATION_ERROR(-20094, 'Customer status must be ACTIVE, SUSPENDED, or EXPIRED.');
    END IF;

    UPDATE customer_account@AZURE_SQL_LINK
    SET "name" = TRIM(p_name),
        "region_code" = NVL(p_region_code, "region_code"),
        "status" = NVL(p_status, "status")
    WHERE "customer_id" = p_customer_id;
    l_rows := SQL%ROWCOUNT;
    IF l_rows <> 1 THEN RAISE_APPLICATION_ERROR(-20095, 'Customer account was not found.'); END IF;
  END update_account;

  PROCEDURE delete_accounts (p_customer_ids IN SYS.ODCIVARCHAR2LIST) AS
    l_customer_id VARCHAR2(64);
    l_rows        PLS_INTEGER;
  BEGIN
    IF p_customer_ids IS NULL OR p_customer_ids.COUNT = 0 OR p_customer_ids.COUNT > 100 THEN
      RAISE_APPLICATION_ERROR(-20096, 'Select from 1 to 100 customer accounts.');
    END IF;

    FOR i IN 1 .. p_customer_ids.COUNT LOOP
      l_customer_id := TRIM(p_customer_ids(i));
      assert_customer_id(l_customer_id);

      /* Remove dependent CRM/OMS records before the Azure customer row. */
      DELETE FROM delivery_commitment@AZURE_SQL_LINK
      WHERE "order_id" IN (SELECT "order_id" FROM sales_order@AZURE_SQL_LINK WHERE "customer_id" = l_customer_id);
      DELETE FROM order_line@AZURE_SQL_LINK
      WHERE "order_id" IN (SELECT "order_id" FROM sales_order@AZURE_SQL_LINK WHERE "customer_id" = l_customer_id);
      DELETE FROM sales_order@AZURE_SQL_LINK WHERE "customer_id" = l_customer_id;
      DELETE FROM customer_contact@AZURE_SQL_LINK WHERE "customer_id" = l_customer_id;
      DELETE FROM customer_account@AZURE_SQL_LINK WHERE "customer_id" = l_customer_id;
      l_rows := SQL%ROWCOUNT;
      IF l_rows <> 1 THEN RAISE_APPLICATION_ERROR(-20095, 'Customer account was not found.'); END IF;
    END LOOP;
  END delete_accounts;
END fleetflow_customer_account_api;
/

GRANT EXECUTE ON fleetflow_customer_account_api TO FLEETFLOWUSER;
