/*
  Deterministic FleetFlow OMS seed for Azure SQL Database.
  Creates or refreshes 50 aligned records in each OMS table.
  Requires 003_oms_schema.sql and the existing logi schema.
*/

SET XACT_ABORT ON;
GO

BEGIN TRANSACTION;

WITH n AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM n WHERE n < 50)
MERGE logi.customer_account WITH (HOLDLOCK) AS target
USING (
  SELECT CONCAT('CUST-ACME-', RIGHT(CONCAT('000', n), 3)) AS customer_id,
         CONCAT(N'Acme Customer ', n) AS name,
         'US-CENTRAL' AS region_code,
         'ACTIVE' AS status
  FROM n
) AS source ON target.customer_id = source.customer_id
WHEN MATCHED THEN UPDATE SET name = source.name, region_code = source.region_code, status = source.status
WHEN NOT MATCHED THEN INSERT (customer_id, name, region_code, status)
  VALUES (source.customer_id, source.name, source.region_code, source.status);

WITH n AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM n WHERE n < 50)
MERGE logi.customer_contact WITH (HOLDLOCK) AS target
USING (
  SELECT CONCAT('CONT-', RIGHT(CONCAT('0000', n), 4)) AS contact_id,
         CONCAT('CUST-ACME-', RIGHT(CONCAT('000', n), 3)) AS customer_id,
         CONCAT(N'Dispatch Contact ', n) AS name,
         CONCAT('contact', n, '@acme.example') AS email,
         N'{"channel":"email","locale":"en-US","approved":true}' AS preference_json,
         CASE WHEN CHECKSUM(NEWID()) % 2 = 0 THEN 'Active' ELSE 'Expired' END AS subscription
  FROM n
) AS source ON target.contact_id = source.contact_id
WHEN MATCHED THEN UPDATE SET customer_id = source.customer_id, name = source.name, email = source.email, preference_json = source.preference_json, subscription = source.subscription
WHEN NOT MATCHED THEN INSERT (contact_id, customer_id, name, email, preference_json, subscription)
  VALUES (source.contact_id, source.customer_id, source.name, source.email, source.preference_json, source.subscription);

WITH n AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM n WHERE n < 50)
MERGE logi.sales_order WITH (HOLDLOCK) AS target
USING (
  SELECT CONCAT('ORD-', RIGHT(CONCAT('0000', n), 4)) AS order_id,
         CONCAT('CUST-ACME-', RIGHT(CONCAT('000', n), 3)) AS customer_id,
         CASE WHEN n % 4 = 0 THEN 'IN_TRANSIT' ELSE 'ALLOCATED' END AS order_status,
         DATEADD(hour, -n, CAST('2026-09-08T08:00:00+00:00' AS datetimeoffset)) AS created_at
  FROM n
) AS source ON target.order_id = source.order_id
WHEN MATCHED THEN UPDATE SET customer_id = source.customer_id, order_status = source.order_status, created_at = source.created_at
WHEN NOT MATCHED THEN INSERT (order_id, customer_id, order_status, created_at)
  VALUES (source.order_id, source.customer_id, source.order_status, source.created_at);

WITH n AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM n WHERE n < 50)
MERGE logi.order_line WITH (HOLDLOCK) AS target
USING (
  SELECT CONCAT('LINE-', RIGHT(CONCAT('0000', n), 4)) AS order_line_id,
         CONCAT('ORD-', RIGHT(CONCAT('0000', n), 4)) AS order_id,
         CAST(10 + n AS decimal(18,3)) AS quantity,
         CASE WHEN n % 2 = 0 THEN 'REEFER_53FT' ELSE 'DRY_VAN_53FT' END AS equipment_type
  FROM n
) AS source ON target.order_line_id = source.order_line_id
WHEN MATCHED THEN UPDATE SET order_id = source.order_id, quantity = source.quantity, equipment_type = source.equipment_type
WHEN NOT MATCHED THEN INSERT (order_line_id, order_id, quantity, equipment_type)
  VALUES (source.order_line_id, source.order_id, source.quantity, source.equipment_type);

WITH n AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM n WHERE n < 50)
MERGE logi.delivery_commitment WITH (HOLDLOCK) AS target
USING (
  SELECT CONCAT('COM-', RIGHT(CONCAT('0000', n), 4)) AS commitment_id,
         CONCAT('ORD-', RIGHT(CONCAT('0000', n), 4)) AS order_id,
         DATEADD(hour, n, CAST('2026-09-09T08:00:00+00:00' AS datetimeoffset)) AS window_start,
         DATEADD(hour, n + 4, CAST('2026-09-09T08:00:00+00:00' AS datetimeoffset)) AS window_end,
         CONCAT('SLA-STD-', RIGHT(CONCAT('0000', n), 4)) AS penalty_ref,
         CONCAT('oms-v', n) AS source_version
  FROM n
) AS source ON target.commitment_id = source.commitment_id
WHEN MATCHED THEN UPDATE SET order_id = source.order_id, window_start = source.window_start, window_end = source.window_end, penalty_ref = source.penalty_ref, source_version = source.source_version
WHEN NOT MATCHED THEN INSERT (commitment_id, order_id, window_start, window_end, penalty_ref, source_version)
  VALUES (source.commitment_id, source.order_id, source.window_start, source.window_end, source.penalty_ref, source.source_version);

COMMIT TRANSACTION;
GO

SELECT table_name, row_count
FROM (
  SELECT 'customer_account' AS table_name, COUNT_BIG(*) AS row_count FROM logi.customer_account
  UNION ALL SELECT 'customer_contact', COUNT_BIG(*) FROM logi.customer_contact
  UNION ALL SELECT 'sales_order', COUNT_BIG(*) FROM logi.sales_order
  UNION ALL SELECT 'order_line', COUNT_BIG(*) FROM logi.order_line
  UNION ALL SELECT 'delivery_commitment', COUNT_BIG(*) FROM logi.delivery_commitment
) AS seeded_tables
ORDER BY table_name;
GO
