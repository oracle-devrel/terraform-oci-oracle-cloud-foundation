# FleetFlow database setup

The laptop app connects to Oracle Autonomous AI Database with the database wallet, then opens password-authenticated DDS sessions. `FLEETFLOWUSER` owns the FleetFlow tables and packages. The two operator end users and the workload end users receive scoped grants. Keep schema owner and ADMIN credentials in the DBA workflow.

[Terraform provisions the Oracle database](../docs/terraform/README.md#resources-created) and installs the base schema, compatibility objects, and DDS users by default. The schemas below also define the tables and collections in the separate systems that give the control tower its customer, fleet, and analytics context.

## Connect to an existing LOGISTICSDB

Ask the DBA to verify that FleetFlow is installed on this database and that the operator can sign in directly. Confirm the TP service alias, instance wallet, the operator's routing assignments, and the passwords for `FF_VECTOR_INDEXER` and `FF_DRIVER_ADAPTER`. Use the [laptop setup](../README.md#start-locally-with-an-existing-logisticsdb) after the DBA completes these checks.

## What Oracle ADMIN runs

| Step | Identity and action |
| --- | --- |
| Schema owner | `ADMIN` creates `FLEETFLOWUSER` and grants the required schema, scheduler, cloud, and credential privileges. See the create-owner stage of [provision-oracle.mjs](../scripts/provision-oracle.mjs). |
| Base FleetFlow schema | `FLEETFLOWUSER` installs the owner SQL in [oracle-sources.json](../scripts/oracle-sources.json). Optional demo seeds run here. |
| DDS roles, row grants, workloads | `ADMIN` applies the manifest's admin migrations 025, 033, 034, and 035 in that order. The loader handles conditional SQL sections and validates the resulting grants. `ADMIN` initializes the passwords for the two demo operators and both workload users. |
| Compatibility | `FLEETFLOWUSER` applies [migration 038](oracle_atp/038_source_schema_compatibility.sql) after base provisioning. |
| Optional federation | `ADMIN` owns the Azure SQL link and applies the CRM, OMS, pooled DDS, and linked projection SQL. `FLEETFLOWUSER` owns the MongoDB link and the Databricks Iceberg catalog. [Oracle link setup](../docs/terraform/README.md#connect-existing-azure-sql-mongodb-and-databricks-sources) |
| Optional AI features | The DBA and OCI administrator configure environment-specific Select AI profiles, credentials, roles, and OCI policies. Keep the Select AI team flag off until target checks pass. [Application Select AI checks](../FleetFlow_AI_DDS_TF/README.md#oracle-select-ai-teams) |

Terraform runs the base setup automatically with `bootstrap_oracle = true`. For an **empty, approved existing Autonomous Database** where Terraform should not manage the instance, the DBA can invoke the same loaders. On an installed database, have the DBA review the migration and grants gap before applying DDL. The demo loader creates fixed operator accounts and can retire the original demo identities.

From the repository root, install the Node dependencies.

```sh
npm --prefix FleetFlow_AI_DDS_TF ci
```

Install SQLcl 26 and `unzip`. Set the settings below with your target values. The loader validates the actual service and downloads a temporary wallet using the OCI profile. `FLEETFLOW_ORACLE_CONNECT` takes the full single-line mTLS TP descriptor from OCI, rather than the service alias used by the local app.

```sh
export FLEETFLOW_EXPECTED_DB_NAME=LOGISTICSDB
export FLEETFLOW_OCI_AUTH=APIKey
export FLEETFLOW_OCI_CONFIG_PROFILE=DEFAULT
export FLEETFLOW_OCI_REGION=YOUR_OCI_REGION
export FLEETFLOW_ORACLE_DB_OCID=YOUR_DATABASE_OCID
export FLEETFLOW_ORACLE_CONNECT='YOUR_SINGLE_LINE_MTLS_TP_DESCRIPTOR'
export FLEETFLOW_DDS_LOCAL_USERS='operator1@mail.com,operator2@mail.com'
export FLEETFLOW_SEED_ORACLE_DEMO_DATA=false
```

Inject `FLEETFLOW_ORACLE_ADMIN_PASSWORD`, `FLEETFLOW_ORACLE_DB_PASSWORD` (owner), and `FLEETFLOW_DDS_LOCAL_USER_PASSWORD` through your secret manager or hidden shell prompts. The latter is the shared demo password and initializes workload users that have no authentication. For distinct passwords, the DBA can use the `configure-dds` mode of the base loader and supply `FLEETFLOW_OPERATOR1_PASSWORD`, `FLEETFLOW_OPERATOR2_PASSWORD`, `FLEETFLOW_INDEXER_PASSWORD`, and `FLEETFLOW_DRIVER_ADAPTER_PASSWORD`.

```sh
node scripts/provision-oracle.mjs
node scripts/provision-compat.mjs
node scripts/provision-operators.mjs
unset FLEETFLOW_ORACLE_ADMIN_PASSWORD FLEETFLOW_ORACLE_DB_PASSWORD FLEETFLOW_DDS_LOCAL_USER_PASSWORD
```

For SQLcl diagnostics use `sql ADMIN@logisticsdb_tp` or `sql FLEETFLOWUSER@logisticsdb_tp` with `TNS_ADMIN` pointing at the extracted wallet directory. SQLcl prompts for the password. Confirm the service before any ADMIN operation.

## Optional Oracle-side ArcGIS routing

The [browser ArcGIS key](../README.md#configure-arcgis-apis) works independently of this setup. For Oracle's `FLEETFLOW_ARCGIS_ROUTE` package, create a separate ArcGIS credential with the routing privilege that permits server requests without a browser referrer. Keep that key out of Vite and any browser configuration.

Run the following from the repository root. Set the nonsecret variables for your wallet and service first.

```sh
export FLEETFLOW_ORACLE_ADMIN_USER=ADMIN
export FLEETFLOW_ORACLE_DB_USER=FLEETFLOWUSER
export FLEETFLOW_ORACLE_DB_CONNECT=logisticsdb_tp
export FLEETFLOW_ORACLE_TNS_ADMIN=/absolute/path/to/extracted/wallet
```

Securely inject `FLEETFLOW_ORACLE_ADMIN_PASSWORD`, `FLEETFLOW_ORACLE_DB_PASSWORD`, and `FLEETFLOW_ARCGIS_AGENT_TOKEN` into this shell. With SQLcl on the path:

```sh
node schemas/oracle_atp/enable_fleetflow_arcgis_route_acl.mjs
node schemas/oracle_atp/deploy_arcgis_route_metrics.mjs
node schemas/oracle_atp/test_arcgis_route_metrics.mjs
unset FLEETFLOW_ORACLE_ADMIN_PASSWORD FLEETFLOW_ORACLE_DB_PASSWORD FLEETFLOW_ARCGIS_AGENT_TOKEN
```

The first script uses `ADMIN` to allow `FLEETFLOWUSER` to connect to `route-api.arcgis.com:443`. The second uses `FLEETFLOWUSER` to store `FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED` and compile migration 023. It stops if that credential already exists. Rotate an existing credential through your DBA's credential process. The optional test calls the real Esri routing API.

## External service schemas

The [external source guide](../docs/terraform/README.md#create-the-external-source-schemas) covers account and endpoint requirements, schema creation commands, optional demo seeds, and verification queries. Source definitions are in [mongodb/001_transport_setup.js](mongodb/001_transport_setup.js), [azure_sql/003_oms_schema.sql](azure_sql/003_oms_schema.sql), and [databricks/001_logi_gold_tables.sql](databricks/001_logi_gold_tables.sql).
