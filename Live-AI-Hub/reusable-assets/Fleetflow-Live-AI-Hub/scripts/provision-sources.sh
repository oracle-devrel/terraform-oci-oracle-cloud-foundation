#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || (${2:-} != '' && ${2:-} != '--seed') ]]; then
  echo 'Usage: scripts/provision-sources.sh mongodb|azure-sql|databricks|all [--seed]' >&2
  exit 2
fi

fleetflow_scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
FLEETFLOW_SCHEMA_SOURCE=$(cd -- "$fleetflow_scripts/../schemas" && pwd)
FLEETFLOW_SEED_SOURCE_DATA=false
if [[ ${2:-} == --seed ]]; then FLEETFLOW_SEED_SOURCE_DATA=true; fi
export FLEETFLOW_SCHEMA_SOURCE FLEETFLOW_SEED_SOURCE_DATA

azure_sql() {
  : "${AZURE_SQL_SERVER:?Set AZURE_SQL_SERVER to the Azure SQL logical server.}"
  : "${AZURE_SQL_DATABASE:?Set AZURE_SQL_DATABASE to the existing demo database.}"
  : "${AZURE_SQL_USER:?Set AZURE_SQL_USER to the Azure SQL deployment login.}"
  : "${SQLCMDPASSWORD:?Set SQLCMDPASSWORD from the Azure SQL login secret.}"
  local azure_source="$FLEETFLOW_SCHEMA_SOURCE/azure_sql"
  local sqlcmd_options=(-S "$AZURE_SQL_SERVER" -d "$AZURE_SQL_DATABASE" -U "$AZURE_SQL_USER" -N -b -V 11 -l 30)
  sqlcmd "${sqlcmd_options[@]}" -Q "IF DB_NAME() IN (N'master', N'tempdb', N'model', N'msdb') THROW 50000, 'Select the FleetFlow demo database.', 1; IF SCHEMA_ID(N'logi') IS NULL EXEC(N'CREATE SCHEMA logi AUTHORIZATION dbo');"
  sqlcmd "${sqlcmd_options[@]}" -i "$azure_source/003_oms_schema.sql"
  if [[ $FLEETFLOW_SEED_SOURCE_DATA == true ]]; then
    sqlcmd "${sqlcmd_options[@]}" -i "$azure_source/004_oms_seed.sql"
  fi
  sqlcmd "${sqlcmd_options[@]}" -i "$azure_source/005_oms_verify.sql"
}

mongodb() {
  : "${FLEETFLOW_MONGODB_URI:?Set FLEETFLOW_MONGODB_URI to the demo MongoDB connection URI.}"
  mongosh --nodb --quiet --file "$fleetflow_scripts/provision-mongodb.js"
}

databricks() {
  node "$fleetflow_scripts/provision-databricks.mjs"
}

case $1 in
  mongodb) mongodb ;;
  azure-sql) azure_sql ;;
  databricks) databricks ;;
  all)
    mongodb
    azure_sql
    databricks
    ;;
  *) echo "Unknown FleetFlow source: $1" >&2; exit 2 ;;
esac
