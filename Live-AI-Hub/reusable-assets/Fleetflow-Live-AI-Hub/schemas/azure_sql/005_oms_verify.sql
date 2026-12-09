/* Verify the FleetFlow OMS tables and deterministic seed in the existing logi schema. */

IF SCHEMA_ID(N'logi') IS NULL
  THROW 50001, 'The logi schema was not found.', 1;
GO

SELECT
  s.name AS schema_name,
  t.name AS table_name,
  SUM(p.rows) AS row_count
FROM sys.schemas AS s
JOIN sys.tables AS t ON t.schema_id = s.schema_id
JOIN sys.partitions AS p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
WHERE s.name = N'logi'
GROUP BY s.name, t.name
ORDER BY t.name;
GO

SELECT
  (SELECT COUNT_BIG(*) FROM logi.customer_account) AS customer_account_rows,
  (SELECT COUNT_BIG(*) FROM logi.customer_contact) AS customer_contact_rows,
  (SELECT COUNT_BIG(*) FROM logi.sales_order) AS sales_order_rows,
  (SELECT COUNT_BIG(*) FROM logi.order_line) AS order_line_rows,
  (SELECT COUNT_BIG(*) FROM logi.delivery_commitment) AS delivery_commitment_rows;
GO
