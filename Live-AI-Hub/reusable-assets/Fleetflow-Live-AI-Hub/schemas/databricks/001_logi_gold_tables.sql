-- FleetFlow Databricks Unity Catalog Iceberg analytics tables
-- LLD reference: FleetFlow_AI_Control_Tower_LLD-v0.05.md, section 4.1.2.
--
-- These are analytics evidence tables. They are not a live operational source
-- and must be queried with a bounded tenant, trip/lane and reporting-period
-- predicate. ADB stores only a governed KPI snapshot/reference, never a
-- replicated copy of these facts.
--
-- Target: jc_databricks_eastus.logi_gold
--
-- Iceberg tables do not support Databricks Delta CHECK constraints. The
-- ingestion pipeline must reject period_end < period_start and confidence
-- values outside 0.0000 through 1.0000 before writing these tables.

USE CATALOG jc_databricks_eastus;
USE SCHEMA logi_gold;

CREATE TABLE IF NOT EXISTS jc_databricks_eastus.logi_gold.TRIP_FACT (
  fact_id STRING NOT NULL COMMENT 'Unique historical trip-metric identifier; load pipeline must preserve uniqueness.',
  tenant_scope_id STRING NOT NULL COMMENT 'Tenant scope used for governed retrieval.',
  trip_or_lane_id STRING NOT NULL COMMENT 'Trip or lane identifier used to bound the analytics slice.',
  period_start DATE NOT NULL COMMENT 'Inclusive reporting-period start date.',
  period_end DATE NOT NULL COMMENT 'Inclusive reporting-period end date.',
  value DECIMAL(18,4) NOT NULL COMMENT 'Measured value for the metric.',
  metric_code STRING NOT NULL COMMENT 'Stable metric identifier, for example ON_TIME_PERCENTAGE.',
  metric_definition STRING NOT NULL COMMENT 'Human-readable definition of the metric calculation.',
  metric_version STRING NOT NULL COMMENT 'Version of the metric definition/calculation.',
  unit STRING NOT NULL COMMENT 'Unit of measure for value.',
  confidence DECIMAL(5,4) NOT NULL COMMENT 'Confidence in the 0.0000 through 1.0000 range.',
  source_timestamp TIMESTAMP NOT NULL COMMENT 'Time at which the source metric was produced.',
  freshness_status STRING NOT NULL COMMENT 'Freshness assessment returned with the evidence.',
  quality_status STRING NOT NULL COMMENT 'Data-quality assessment returned with the evidence.',
  lineage_json STRING NOT NULL COMMENT 'Serialized lineage references for the source calculation.',
  ingested_at TIMESTAMP NOT NULL COMMENT 'Time at which the analytics record was ingested.'
)
USING ICEBERG
CLUSTER BY (period_start)
COMMENT 'FleetFlow historical trip metrics. Historical/advisory evidence, not live operational state.';

CREATE TABLE IF NOT EXISTS jc_databricks_eastus.logi_gold.COST_KPI_FACT (
  fact_id STRING NOT NULL COMMENT 'Unique historical cost/KPI identifier; load pipeline must preserve uniqueness.',
  tenant_scope_id STRING NOT NULL COMMENT 'Tenant scope used for governed retrieval.',
  trip_or_lane_id STRING NOT NULL COMMENT 'Trip or lane identifier used to bound the analytics slice.',
  period_start DATE NOT NULL COMMENT 'Inclusive reporting-period start date.',
  period_end DATE NOT NULL COMMENT 'Inclusive reporting-period end date.',
  value DECIMAL(18,4) NOT NULL COMMENT 'Measured cost or KPI value.',
  metric_code STRING NOT NULL COMMENT 'Stable metric identifier, for example COST_PER_KM.',
  metric_definition STRING NOT NULL COMMENT 'Human-readable definition of the metric calculation.',
  metric_version STRING NOT NULL COMMENT 'Version of the metric definition/calculation.',
  cost_component STRING COMMENT 'Optional component such as linehaul, fuel, toll or accessorial.',
  currency_code STRING COMMENT 'ISO 4217 currency code when value represents a monetary amount.',
  unit STRING NOT NULL COMMENT 'Unit of measure for value.',
  confidence DECIMAL(5,4) NOT NULL COMMENT 'Confidence in the 0.0000 through 1.0000 range.',
  source_timestamp TIMESTAMP NOT NULL COMMENT 'Time at which the source metric was produced.',
  freshness_status STRING NOT NULL COMMENT 'Freshness assessment returned with the evidence.',
  quality_status STRING NOT NULL COMMENT 'Data-quality assessment returned with the evidence.',
  lineage_json STRING NOT NULL COMMENT 'Serialized lineage references for the source calculation.',
  ingested_at TIMESTAMP NOT NULL COMMENT 'Time at which the analytics record was ingested.'
)
USING ICEBERG
CLUSTER BY (period_start)
COMMENT 'FleetFlow historical cost and KPI metrics. Historical/advisory evidence, not live operational state.';

CREATE TABLE IF NOT EXISTS jc_databricks_eastus.logi_gold.DEMAND_FORECAST (
  feature_id STRING NOT NULL COMMENT 'Unique demand-forecast feature identifier; load pipeline must preserve uniqueness.',
  tenant_scope_id STRING NOT NULL COMMENT 'Tenant scope used for governed retrieval.',
  trip_or_lane_id STRING NOT NULL COMMENT 'Trip or lane identifier used to bound the analytics slice.',
  period_start DATE NOT NULL COMMENT 'Inclusive forecast-period start date.',
  period_end DATE NOT NULL COMMENT 'Inclusive forecast-period end date.',
  value DECIMAL(18,4) NOT NULL COMMENT 'Forecast value.',
  feature_code STRING NOT NULL COMMENT 'Stable forecast feature identifier.',
  feature_definition STRING NOT NULL COMMENT 'Human-readable definition of the forecast value.',
  model_version STRING NOT NULL COMMENT 'Version of the forecasting model or calculation.',
  unit STRING NOT NULL COMMENT 'Unit of measure for value.',
  confidence DECIMAL(5,4) NOT NULL COMMENT 'Forecast confidence in the 0.0000 through 1.0000 range.',
  source_timestamp TIMESTAMP NOT NULL COMMENT 'Time at which the forecast was produced.',
  freshness_status STRING NOT NULL COMMENT 'Freshness assessment returned with the evidence.',
  quality_status STRING NOT NULL COMMENT 'Data-quality assessment returned with the evidence.',
  lineage_json STRING NOT NULL COMMENT 'Serialized lineage references for the model input and run.',
  ingested_at TIMESTAMP NOT NULL COMMENT 'Time at which the analytics record was ingested.'
)
USING ICEBERG
CLUSTER BY (period_start)
COMMENT 'FleetFlow demand forecast features. Advisory evidence only; never the sole operational fact.';

CREATE TABLE IF NOT EXISTS jc_databricks_eastus.logi_gold.ETA_RISK_FEATURE (
  feature_id STRING NOT NULL COMMENT 'Unique ETA-risk feature identifier; load pipeline must preserve uniqueness.',
  tenant_scope_id STRING NOT NULL COMMENT 'Tenant scope used for governed retrieval.',
  trip_or_lane_id STRING NOT NULL COMMENT 'Trip or lane identifier used to bound the analytics slice.',
  period_start DATE NOT NULL COMMENT 'Inclusive risk-observation period start date.',
  period_end DATE NOT NULL COMMENT 'Inclusive risk-observation period end date.',
  value DECIMAL(18,4) NOT NULL COMMENT 'ETA-risk score or feature value.',
  feature_code STRING NOT NULL COMMENT 'Stable ETA-risk feature identifier.',
  feature_definition STRING NOT NULL COMMENT 'Human-readable definition of the ETA-risk score or feature.',
  model_version STRING NOT NULL COMMENT 'Version of the risk model or calculation.',
  risk_level STRING COMMENT 'Optional derived risk band, for example LOW, MEDIUM or HIGH.',
  unit STRING NOT NULL COMMENT 'Unit of measure for value.',
  confidence DECIMAL(5,4) NOT NULL COMMENT 'Risk confidence in the 0.0000 through 1.0000 range.',
  source_timestamp TIMESTAMP NOT NULL COMMENT 'Time at which the risk feature was produced.',
  freshness_status STRING NOT NULL COMMENT 'Freshness assessment returned with the evidence.',
  quality_status STRING NOT NULL COMMENT 'Data-quality assessment returned with the evidence.',
  lineage_json STRING NOT NULL COMMENT 'Serialized lineage references for the model input and run.',
  ingested_at TIMESTAMP NOT NULL COMMENT 'Time at which the analytics record was ingested.'
)
USING ICEBERG
CLUSTER BY (period_start)
COMMENT 'FleetFlow ETA-risk features. Advisory evidence only; never the sole operational fact.';
