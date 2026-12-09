-- FleetFlow Databricks table verification
-- Run after 001_logi_gold_tables.sql in a Databricks SQL warehouse.

-- Each result must report `format` as ICEBERG.
DESCRIBE DETAIL jc_databricks_eastus.logi_gold.TRIP_FACT;
DESCRIBE DETAIL jc_databricks_eastus.logi_gold.COST_KPI_FACT;
DESCRIBE DETAIL jc_databricks_eastus.logi_gold.DEMAND_FORECAST;
DESCRIBE DETAIL jc_databricks_eastus.logi_gold.ETA_RISK_FEATURE;

SELECT table_name,
       table_type,
       comment
FROM jc_databricks_eastus.information_schema.tables
WHERE table_schema = 'logi_gold'
  AND table_name IN ('trip_fact', 'cost_kpi_fact', 'demand_forecast', 'eta_risk_feature')
ORDER BY table_name;

SELECT 'TRIP_FACT' AS table_name,
       COUNT(*) AS row_count,
       COUNT(DISTINCT fact_id) AS distinct_identifier_count,
       MIN(period_start) AS earliest_period_start,
       MAX(period_end) AS latest_period_end,
       MIN(confidence) AS minimum_confidence,
       MAX(confidence) AS maximum_confidence
FROM jc_databricks_eastus.logi_gold.TRIP_FACT
UNION ALL
SELECT 'COST_KPI_FACT',
       COUNT(*),
       COUNT(DISTINCT fact_id),
       MIN(period_start),
       MAX(period_end),
       MIN(confidence),
       MAX(confidence)
FROM jc_databricks_eastus.logi_gold.COST_KPI_FACT
UNION ALL
SELECT 'DEMAND_FORECAST',
       COUNT(*),
       COUNT(DISTINCT feature_id),
       MIN(period_start),
       MAX(period_end),
       MIN(confidence),
       MAX(confidence)
FROM jc_databricks_eastus.logi_gold.DEMAND_FORECAST
UNION ALL
SELECT 'ETA_RISK_FEATURE',
       COUNT(*),
       COUNT(DISTINCT feature_id),
       MIN(period_start),
       MAX(period_end),
       MIN(confidence),
       MAX(confidence)
FROM jc_databricks_eastus.logi_gold.ETA_RISK_FEATURE
ORDER BY table_name;
