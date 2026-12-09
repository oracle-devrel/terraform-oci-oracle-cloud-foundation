-- FleetFlow Databricks synthetic analytics seed data
-- Creates 50 deterministic synthetic records in each logi_gold analytics table.
-- The MERGE statements make this script safe to rerun.
-- This data is for development/demo use only and must not be treated as live
-- operational evidence.
-- The seed values satisfy the ingestion contract: period_end >= period_start
-- and confidence is in the 0.0000 through 1.0000 range.

USE CATALOG jc_databricks_eastus;
USE SCHEMA logi_gold;

MERGE INTO TRIP_FACT AS target
USING (
  SELECT
    concat('TF-', lpad(CAST(id AS STRING), 4, '0')) AS fact_id,
    'TENANT-ACME' AS tenant_scope_id,
    CASE pmod(id, 2)
      WHEN 0 THEN element_at(array('LANE-DAL-CHI', 'LANE-ATL-MIA', 'LANE-LAX-PHX', 'LANE-SEA-PDX', 'LANE-DEN-KC'), pmod(CAST(id AS INT), 5) + 1)
      ELSE concat('TRIP-', lpad(CAST(id AS STRING), 4, '0'))
    END AS trip_or_lane_id,
    date_add(DATE'2026-01-01', CAST(id AS INT)) AS period_start,
    date_add(DATE'2026-01-07', CAST(id AS INT)) AS period_end,
    CAST(80.0000 + pmod(id * 37, 2000) / 100.0 AS DECIMAL(18,4)) AS value,
    'ON_TIME_PERCENTAGE' AS metric_code,
    'Percentage of completed deliveries arriving within the committed delivery window.' AS metric_definition,
    'trip-kpi-v1.0' AS metric_version,
    'PERCENT' AS unit,
    CAST(0.8000 + pmod(id * 31, 2000) / 10000.0 AS DECIMAL(5,4)) AS confidence,
    CAST(date_add(DATE'2026-01-01', CAST(id AS INT)) AS TIMESTAMP) + INTERVAL 8 HOURS AS source_timestamp,
    'FRESH' AS freshness_status,
    'VALID' AS quality_status,
    to_json(named_struct(
      'sourceSystem', 'Databricks UC',
      'dataset', 'fleetflow_trip_metrics_demo',
      'runId', concat('TRIP-RUN-', lpad(CAST(id AS STRING), 4, '0')),
      'metricVersion', 'trip-kpi-v1.0'
    )) AS lineage_json,
    CAST(date_add(DATE'2026-01-01', CAST(id AS INT)) AS TIMESTAMP) + INTERVAL 9 HOURS AS ingested_at
  FROM range(1, 51)
) AS source
ON target.fact_id = source.fact_id
WHEN MATCHED THEN UPDATE SET *
WHEN NOT MATCHED THEN INSERT *;

MERGE INTO COST_KPI_FACT AS target
USING (
  SELECT
    concat('CF-', lpad(CAST(id AS STRING), 4, '0')) AS fact_id,
    'TENANT-ACME' AS tenant_scope_id,
    CASE pmod(id, 2)
      WHEN 0 THEN element_at(array('LANE-DAL-CHI', 'LANE-ATL-MIA', 'LANE-LAX-PHX', 'LANE-SEA-PDX', 'LANE-DEN-KC'), pmod(CAST(id AS INT), 5) + 1)
      ELSE concat('TRIP-', lpad(CAST(id AS STRING), 4, '0'))
    END AS trip_or_lane_id,
    date_add(DATE'2026-01-01', CAST(id AS INT)) AS period_start,
    date_add(DATE'2026-01-07', CAST(id AS INT)) AS period_end,
    CAST(1.2500 + pmod(id * 11, 156) / 100.0 AS DECIMAL(18,4)) AS value,
    'COST_PER_KM' AS metric_code,
    'Estimated transportation cost per kilometre for the selected trip or lane.' AS metric_definition,
    'cost-kpi-v1.0' AS metric_version,
    element_at(array('LINEHAUL', 'FUEL', 'TOLL', 'ACCESSORIAL'), pmod(CAST(id AS INT), 4) + 1) AS cost_component,
    'USD' AS currency_code,
    'USD_PER_KM' AS unit,
    CAST(0.8200 + pmod(id * 29, 1800) / 10000.0 AS DECIMAL(5,4)) AS confidence,
    CAST(date_add(DATE'2026-01-01', CAST(id AS INT)) AS TIMESTAMP) + INTERVAL 8 HOURS AS source_timestamp,
    'FRESH' AS freshness_status,
    'VALID' AS quality_status,
    to_json(named_struct(
      'sourceSystem', 'Databricks UC',
      'dataset', 'fleetflow_cost_metrics_demo',
      'runId', concat('COST-RUN-', lpad(CAST(id AS STRING), 4, '0')),
      'metricVersion', 'cost-kpi-v1.0'
    )) AS lineage_json,
    CAST(date_add(DATE'2026-01-01', CAST(id AS INT)) AS TIMESTAMP) + INTERVAL 9 HOURS AS ingested_at
  FROM range(1, 51)
) AS source
ON target.fact_id = source.fact_id
WHEN MATCHED THEN UPDATE SET *
WHEN NOT MATCHED THEN INSERT *;

MERGE INTO DEMAND_FORECAST AS target
USING (
  SELECT
    concat('DF-', lpad(CAST(id AS STRING), 4, '0')) AS feature_id,
    'TENANT-ACME' AS tenant_scope_id,
    element_at(array('LANE-DAL-CHI', 'LANE-ATL-MIA', 'LANE-LAX-PHX', 'LANE-SEA-PDX', 'LANE-DEN-KC'), pmod(CAST(id AS INT), 5) + 1) AS trip_or_lane_id,
    date_add(DATE'2026-02-01', CAST(id AS INT)) AS period_start,
    date_add(DATE'2026-02-28', CAST(id AS INT)) AS period_end,
    CAST(850.0000 + pmod(id * 73, 4150) AS DECIMAL(18,4)) AS value,
    'FORECAST_LOAD_VOLUME_KG' AS feature_code,
    'Expected lane load volume in kilograms for the forecast reporting period.' AS feature_definition,
    'demand-forecast-v1.0' AS model_version,
    'KILOGRAM' AS unit,
    CAST(0.7000 + pmod(id * 41, 2900) / 10000.0 AS DECIMAL(5,4)) AS confidence,
    CAST(date_add(DATE'2026-01-15', CAST(id AS INT)) AS TIMESTAMP) + INTERVAL 6 HOURS AS source_timestamp,
    'FRESH' AS freshness_status,
    'VALID' AS quality_status,
    to_json(named_struct(
      'sourceSystem', 'Databricks UC',
      'dataset', 'fleetflow_demand_forecast_demo',
      'runId', concat('DEMAND-RUN-', lpad(CAST(id AS STRING), 4, '0')),
      'modelVersion', 'demand-forecast-v1.0'
    )) AS lineage_json,
    CAST(date_add(DATE'2026-01-15', CAST(id AS INT)) AS TIMESTAMP) + INTERVAL 7 HOURS AS ingested_at
  FROM range(1, 51)
) AS source
ON target.feature_id = source.feature_id
WHEN MATCHED THEN UPDATE SET *
WHEN NOT MATCHED THEN INSERT *;

MERGE INTO ETA_RISK_FEATURE AS target
USING (
  SELECT
    concat('ER-', lpad(CAST(id AS STRING), 4, '0')) AS feature_id,
    'TENANT-ACME' AS tenant_scope_id,
    CASE pmod(id, 2)
      WHEN 0 THEN element_at(array('LANE-DAL-CHI', 'LANE-ATL-MIA', 'LANE-LAX-PHX', 'LANE-SEA-PDX', 'LANE-DEN-KC'), pmod(CAST(id AS INT), 5) + 1)
      ELSE concat('TRIP-', lpad(CAST(id AS STRING), 4, '0'))
    END AS trip_or_lane_id,
    date_add(DATE'2026-01-01', CAST(id AS INT)) AS period_start,
    date_add(DATE'2026-01-02', CAST(id AS INT)) AS period_end,
    CAST(0.0500 + pmod(id * 887, 9000) / 10000.0 AS DECIMAL(18,4)) AS value,
    'ETA_DELAY_RISK_SCORE' AS feature_code,
    'Predicted probability-like ETA delay risk score based on historical route conditions.' AS feature_definition,
    'eta-risk-v1.0' AS model_version,
    CASE
      WHEN pmod(id * 887, 9000) < 3000 THEN 'LOW'
      WHEN pmod(id * 887, 9000) < 6000 THEN 'MEDIUM'
      ELSE 'HIGH'
    END AS risk_level,
    'SCORE_0_TO_1' AS unit,
    CAST(0.7200 + pmod(id * 53, 2700) / 10000.0 AS DECIMAL(5,4)) AS confidence,
    CAST(date_add(DATE'2026-01-01', CAST(id AS INT)) AS TIMESTAMP) + INTERVAL 10 HOURS AS source_timestamp,
    'FRESH' AS freshness_status,
    'VALID' AS quality_status,
    to_json(named_struct(
      'sourceSystem', 'Databricks UC',
      'dataset', 'fleetflow_eta_risk_demo',
      'runId', concat('ETA-RISK-RUN-', lpad(CAST(id AS STRING), 4, '0')),
      'modelVersion', 'eta-risk-v1.0'
    )) AS lineage_json,
    CAST(date_add(DATE'2026-01-01', CAST(id AS INT)) AS TIMESTAMP) + INTERVAL 11 HOURS AS ingested_at
  FROM range(1, 51)
) AS source
ON target.feature_id = source.feature_id
WHEN MATCHED THEN UPDATE SET *
WHEN NOT MATCHED THEN INSERT *;

-- Expected result after a clean run: 50 rows in each of the four tables.
