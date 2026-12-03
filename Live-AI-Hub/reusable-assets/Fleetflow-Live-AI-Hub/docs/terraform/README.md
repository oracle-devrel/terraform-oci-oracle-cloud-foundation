# Fleetflow Live AI Hub deployment

Fleetflow Live AI Hub is a logistics control tower for dispatchers. Its local React and Node.js application combines shipment and routing workflows, weather and road metrics, linked fleet and customer evidence, and optional AI recommendations. A dispatcher approves the route, and Oracle stores the decision. [Application and data flows](../../FleetFlow_AI_DDS_TF/README.md#application-and-data-flows)

This Terraform stack creates an Oracle Autonomous AI Database and runs local provisioning scripts. If FleetFlow is already installed on `LOGISTICSDB`, start with the [local app guide](../../README.md#start-locally-with-an-existing-logisticsdb).

## Resources created

| Terraform resource | What it creates or runs |
| --- | --- |
| `oci_database_autonomous_database.logistics` | One Autonomous AI Database Serverless instance in the specified OCI compartment and region. Its display name is `Fleetflow Live AI Hub`; `db_name` defaults to `LOGISTICSDB` and must be unique in the region. It uses Oracle 26ai, the OLTP workload, license included, 4 ECPUs, and 1,024 GB of storage by default. Compute and storage autoscaling are disabled. `compute_count` and `data_storage_size_in_gb` can override the default size. |
| `terraform_data.fleetflow_schema` | When `bootstrap_oracle = true`, runs the SQLcl loader to create `FLEETFLOWUSER`, transport tables and views, routing and trip-summary objects, DDS users and grants, approval receipts, and vector-worker objects through migration 036. With the default `seed_oracle_demo_data = true`, it also loads transport fixtures and customer, driver, and equipment reference data. |
| `terraform_data.source_schema_compatibility` | Runs migration 038 after the base schema, adding `FSI_RUNTIME_CONFIG` and source-compatible functions. The SQL is checked in and does not connect to the original database. |
| `terraform_data.operator_passwords` | Uses `ADMIN` to set and verify the two operator passwords. It initializes the `FF_VECTOR_INDEXER` and `FF_DRIVER_ADAPTER` workload passwords only if they are not already configured. |
| `terraform_data.routing_snapshot` | Optional. When `routing_snapshot_file` is not `null`, restores the protected routing and summary snapshot after the compatibility migration. The snapshot contains no embeddings; see [Operator passwords and dashboard data](#operator-passwords-and-dashboard-data). |
| `terraform_data.external_sources` | **Optional:** when `external_sources_config_file` is set, configures Oracle links to existing Azure SQL, MongoDB, and Databricks sources and applies the linked projections. It does not create those external services or their schemas. |

The default apply creates **one OCI database and three `terraform_data` provisioning records**. With both options enabled, the plan includes five provisioning records. These records run scripts on the Terraform runner and track their results in state. Setting `bootstrap_oracle = false` provisions only the database instance. Run `terraform state list` after an apply to confirm the resources present in your deployment.

The stack provisions the Oracle data plane. Run the application on your laptop separately. Azure SQL, MongoDB, Databricks, ArcGIS, and the OCI model and identity configurations are set up separately when used.

The database has a public endpoint with Oracle's **secure access from everywhere** option and requires mutual TLS (mTLS). There is no IP allowlist: clients need a database-specific wallet and database credentials. No VCN, subnet, or network security group is created by this stack. [Oracle network options](https://docs.oracle.com/en/cloud/paas/autonomous-database/serverless/adbsb/network-access-options.html) · [Oracle mTLS connections](https://docs.oracle.com/en-us/iaas/autonomous-database-serverless/doc/connect-introduction.html)

The schema includes the local DDS end users `operator1@mail.com`, `operator2@mail.com`, `FF_VECTOR_INDEXER`, and `FF_DRIVER_ADAPTER`, along with data roles, grants, and procedures. The checked-in SQL and fixtures are not a byte-for-byte copy of the original database. Source credentials, external database links, and `FSI_RUNTIME_CONFIG` rows are not copied by the base deployment. Select AI, embedding, and external integrations need target-specific configuration before those features can be used.

## Deploy the infrastructure

Use Terraform 1.17 or later, Node.js 24.10 or later in the 24.x series, SQLcl 26, and `unzip`. Configure an OCI API signing profile in `~/.oci/config`, or set `oci_auth = "InstancePrincipal"` on an authorized OCI instance. The principal needs permission to create and inspect the database and generate its wallet. Select a region that offers Autonomous AI Database 26ai with Deep Data Security. The runner needs access to OCI APIs and the database's public mTLS endpoint.

The provisioners load the OCI SDK and Oracle driver from the bundled app. Install its dependencies first. Run these commands from the extracted repository root:

```sh
npm --prefix FleetFlow_AI_DDS_TF ci
umask 077
cp -n terraform.tfvars.example terraform.tfvars
chmod 600 terraform.tfvars
```

Edit `terraform.tfvars` to set `region`, `compartment_ocid`, the OCI profile, and a unique `db_name` if the default already exists. Review the compute and storage settings and the expected OCI charges before applying. The example leaves `routing_snapshot_file = null` so a fresh checkout works with the schema and demo fixtures. Attach a protected snapshot only if you need to restore routing history.

Supply the three Terraform password variables through your secret manager or use these hidden prompts in Bash or zsh. The ADMIN password is retained in Terraform state. The schema and operator passwords are ephemeral and must be supplied again when applying a saved plan. Protect state, plans, variable files and wallets. Use printable ASCII without spaces, double quotes or ampersands for SQLcl, and satisfy Oracle password rules.

```sh
printf 'Oracle ADMIN password: '; IFS= read -r -s TF_VAR_db_admin_password; printf '\n'
printf 'FLEETFLOWUSER password: '; IFS= read -r -s TF_VAR_fleetflow_schema_password; printf '\n'
printf 'Initial DDS operator password: '; IFS= read -r -s TF_VAR_DDS_LOCAL_USER_PASSWORD; printf '\n'
export TF_VAR_db_admin_password TF_VAR_fleetflow_schema_password TF_VAR_DDS_LOCAL_USER_PASSWORD

terraform init
terraform validate
terraform plan
terraform apply
unset TF_VAR_db_admin_password TF_VAR_fleetflow_schema_password TF_VAR_DDS_LOCAL_USER_PASSWORD
```

Use `terraform fmt -check -recursive`, `terraform validate`, and `terraform test` after initialization for local Terraform checks. The included tests use a mocked OCI provider.

After apply, inspect the Terraform resource list and outputs. The outputs identify the database, its version, the mTLS TP connection descriptor, and the schema owner.

```sh
terraform state list
terraform output -raw database_ocid
terraform output -raw database_version
terraform output -raw oracle_mtls_tp_connection
terraform output -raw schema_owner
```

The connection output is a public mTLS TP descriptor; a client wallet is still required. The loader downloads a temporary wallet and deletes it after provisioning, so the application needs its own wallet. If an apply stops during SQL setup, correct the failure and reapply; Oracle DDL commits as it runs.

`terraform destroy` terminates the managed database and removes the Terraform provisioning records. The database's data is lost. The protected local snapshot is not updated or removed automatically, and application wallet files and external services are not destroyed. Export and securely back up any data that must survive before recreating the database.

Migration 038 adds source-compatible objects but retains newer target authorization and vector-worker logic. The lookup functions compile without external links and return `UNAVAILABLE` until their respective services are configured. They are owner-level compatibility functions and are not granted to application roles by that migration. The embedding function uses `FF_TRIP_SUMMARY_VECTOR_CONFIG`; configure a target-specific OCI provider, model, credential, and policies before using it.

### Operator passwords and dashboard data

Set `FLEETFLOW_DDS_LOCAL_USERS = "operator1@mail.com,operator2@mail.com"` and supply `DDS_LOCAL_USER_PASSWORD` through a protected input, such as `TF_VAR_DDS_LOCAL_USER_PASSWORD`. Terraform uses ADMIN to set the **same password** for both operators and verifies both logins. The password is an ephemeral, sensitive input: Terraform does not record it in state or a saved plan, and it must be supplied again when applying a saved plan. If it is in `terraform.tfvars`, restrict that file to the owner. Terraform initializes `FF_VECTOR_INDEXER` and `FF_DRIVER_ADAPTER` with the shared password only when those workload identities have no authentication; it does not reset existing workload passwords. Keep the application `.env` workload credentials consistent with the database.

Terraform cannot detect changes to an ephemeral password. After updating the secret, apply `terraform apply '-replace=terraform_data.operator_passwords[0]'` to apply it. Oracle's password reuse rules still apply. A failed apply can leave one operator changed because Oracle DDL commits as it runs; correct the issue and retry.

Set `routing_snapshot_file` to an owner-only JSON snapshot to restore routing records and summaries on a fresh database. Keep it under `private-data/`, protect it separately, and transfer it securely. Terraform stores only its hash in state and fails planning if the configured file is missing. Leave the default `null` to run without a prior routing snapshot.

The restore runs after schema setup, matches customers, drivers and equipment by name, restores operator assignments, and inserts the snapshot as one transaction into an empty routing dataset. If all snapshot trip IDs and summaries already exist, it preserves the current records. If the target contains only part of the snapshot, it stops without overwriting data. It does not restore approval receipts or temporary review contexts, which can refer to IDs or sessions in the original database. The snapshot contains no vector fields, and restore does not insert embeddings. The application indexer may subsequently generate new embeddings when configured.

To create a new point-in-time snapshot from an existing target, choose a **new** protected path (the exporter refuses to overwrite an existing file), then update `routing_snapshot_file` to use it:

```sh
FLEETFLOW_SNAPSHOT_ENV_FILE=FleetFlow_AI_DDS_TF/.env \
FLEETFLOW_EXPECTED_DB_NAME=FLEETFLOWDB \
FLEETFLOW_SNAPSHOT_FILE=private-data/routing-snapshot-new.local.json \
node scripts/export-routing-snapshot.mjs
```

The snapshot does not update itself as application data changes. Preserve an up-to-date copy before destroying a database if those changes must survive recreation.

For SQLcl diagnostics or manual `configure-links` runs, set `FLEETFLOW_ORACLE_CONNECT` from `terraform output -raw oracle_mtls_tp_connection`, `FLEETFLOW_ORACLE_DB_OCID` from `terraform output -raw database_ocid`, `FLEETFLOW_EXPECTED_DB_NAME` to `db_name`, `FLEETFLOW_OCI_REGION`, `FLEETFLOW_OCI_AUTH` (`APIKey` or `InstancePrincipal`), and optionally `FLEETFLOW_OCI_CONFIG_PROFILE`. Inject the appropriate `FLEETFLOW_ORACLE_ADMIN_PASSWORD` and `FLEETFLOW_ORACLE_DB_PASSWORD` secrets before running `node scripts/provision-oracle.mjs`.

## Run the application after deployment

From the repository root, follow these steps to start the Hub's React frontend and API on your laptop.

1. **Download a new database wallet.** In OCI Console, open the newly created database, select **Database connection**, choose an **Instance wallet**, and download it with a wallet password. Use a new wallet after each database recreation. See [Oracle's wallet download instructions](https://docs.oracle.com/en-us/iaas/autonomous-database-serverless/doc/connect-download-wallet.html). Extract it into a new owner-only directory; replace the example ZIP path and directory name:

   ```sh
   cd FleetFlow_AI_DDS_TF
   umask 077
   mkdir -p .fleetflow-runtime
   chmod 700 .fleetflow-runtime
   mkdir .fleetflow-runtime/wallet-FLEETFLOWDB-new
   unzip /path/to/Wallet_FLEETFLOWDB.zip -d .fleetflow-runtime/wallet-FLEETFLOWDB-new
   chmod -R go-rwx .fleetflow-runtime/wallet-FLEETFLOWDB-new
   pwd -P  # Use this directory to construct the absolute wallet path below.
   ```

   The wallet contains `tnsnames.ora` and `ewallet.pem`. In `tnsnames.ora`, find the `<db_name>_tp` mTLS service alias, such as `fleetflowdb_tp`. You can alternatively use the full descriptor from `terraform output -raw oracle_mtls_tp_connection` as a quoted, single-line value.

2. **Configure the application.** Create `.env` from [.env.example](../../FleetFlow_AI_DDS_TF/.env.example) only if it does not already exist. Preserve and update an existing `.env` rather than overwriting it:

   ```sh
   cp -n .env.example .env
   chmod 600 .env
   ```

   In a protected editor, set or check the following values. Replace the examples with the actual alias, absolute wallet path, and secrets; do not paste secrets into chat or commit the file.

   | Setting | Value or purpose |
   | --- | --- |
   | `FLEETFLOW_ORACLE_DB_CONNECT` | The new wallet's TP alias, for example `fleetflowdb_tp`, or the quoted mTLS descriptor. |
   | `FLEETFLOW_ORACLE_TNS_ADMIN` | Absolute path to the extracted wallet directory; `.env` paths should not use `~` or `$HOME`. |
   | `FLEETFLOW_ORACLE_WALLET_PASSWORD` | Password used when downloading the wallet. |
   | `FLEETFLOW_DDS_AUTH_MODE`, `FLEETFLOW_DDS_LOCAL_USERS` | `local-direct` and `operator1@mail.com,operator2@mail.com`. Users enter their Terraform-configured `DDS_LOCAL_USER_PASSWORD` on the sign-in page. |
   | `FLEETFLOW_INDEXER_PASSWORD`, `FLEETFLOW_DRIVER_ADAPTER_PASSWORD` | Actual passwords of the two workload end users. A fresh deployment initializes them with `DDS_LOCAL_USER_PASSWORD`; existing workload passwords are not reset. The application can instead use `DDS_LOCAL_USER_PASSWORD` as a shared fallback when both dedicated settings are absent. Remove or update stale dedicated settings after recreation. |
   | `SESSION_SECRET` | A unique value of at least 32 characters, for example generated with `openssl rand -hex 32`. |
   | `FLEETFLOW_BIND_HOST`, `PORT`, `APP_ORIGIN` | For local use, `127.0.0.1`, `3000`, and `http://127.0.0.1:3000`. The browser URL must match the configured origin. |
   | `FLEETFLOW_LINKED_LOOKUP_PROJECTIONS`, `FLEETFLOW_SHARED_DATASET_ACCESS` | Keep linked projections `false` until external links are configured and verified. Review catalog access in the example and grant only approved datasets; use `{}` to deny shared access. |

3. **Install, build, and start.** The application uses Node.js 24.10 or later in the 24.x series. From `FleetFlow_AI_DDS_TF`:

   ```sh
   npm ci
   npm run build
   npm run start:dds
   ```

   Open [http://127.0.0.1:3000](http://127.0.0.1:3000) when using the example origin and sign in as either operator with the password supplied for `DDS_LOCAL_USER_PASSWORD`. An optional snapshot restore supplies prior dashboard routing records. A fresh database can have an empty routing dashboard until trips are created or restored. Use `Ctrl+C` to stop a foreground instance. To manage a background instance instead, use `./fleetflow.sh start`, `status`, `verify`, and `stop`; `start` restarts an existing managed instance.

4. **Verify connectivity and data.** In another terminal:

   ```sh
   curl -fsS http://127.0.0.1:3000/health
   curl -fsS http://127.0.0.1:3000/ready
   ```

   `/health` checks the application process; `/ready` checks the Oracle workload connection. After signing in, verify the home dashboard shows the operator's assigned routing records. If readiness fails, check the new wallet, its password, the TP alias, and the workload password. If you expected restored trips, check that the snapshot restore completed and the operator owns the relevant assignments. External catalog pages remain unavailable until the next sections are configured.

For non-loopback or production deployments, follow the HTTPS, proxy, session, and catalog-policy requirements in the [application README](../../FleetFlow_AI_DDS_TF/README.md).

## Configure ArcGIS APIs

**Yes. The person provisioning ArcGIS needs an account before creating an API key for FleetFlow.** Sign up for [ArcGIS Location Platform](https://location.arcgis.com/) or use a qualifying ArcGIS Online organization account with developer credential privileges. FleetFlow users sign in to FleetFlow. The browser uses the configured ArcGIS key for service requests. [Esri Location Platform key setup](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/tutorials/create-an-api-key/location-platform/) · [Esri ArcGIS Online key setup](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/tutorials/create-an-api-key/online/)

1. In your Esri portal, open **Content**, choose **New item**, then **Developer credentials** and **API key credentials**. If using ArcGIS Online, your organization administrator can grant the permissions to generate keys and assign privileges to OAuth applications.
2. Grant the Location Services privileges for **Basemap Styles**, **Routing (directions and routes)**, and **Geocoding (not stored)**, or their equivalent labels in your portal. Review your account's billing and usage limits. Set an expiry and add the browser origin you will actually use to the allowed referrers, for example `http://127.0.0.1:3000`. Use the configured port and hostname. Save the item and copy the generated key.
3. In the application's private `.env`, set `VITE_ARCGIS_TOKEN` to the key. `VITE_ARCGIS_API_KEY` is a fallback. Run `npm run build` and restart the application after changing it. The browser bundle embeds the key and exposes it to users. Use a browser key with the service and referrer restrictions above and keep `dist/` out of Git.
4. Open a trip in Route Guide and check that live routes load. If ArcGIS rejects the request, check the key's expiry, privileges, and the referrer sent by the browser. When live routing is unavailable, FleetFlow can show route estimates.

The map SDK, basemap, and route and geocoding endpoints are defined in the application's `src/components/RouteGuideMap.tsx`. For optional **Oracle-side routing metrics**, use a separate routing key stored as an Oracle credential. The browser key and the database credential are configured independently. [Oracle ArcGIS ACL and credential setup](../../schemas/README.md#optional-oracle-side-arcgis-routing)

## Create the external source schemas

The repository includes [provision-sources.sh](../../scripts/provision-sources.sh), which creates the FleetFlow tables and collections in **existing** Azure SQL, MongoDB, and Databricks environments. Terraform creates the Oracle database; it does not create these external services or run their setup scripts. Each source can be provisioned separately, and none requires the original `LOGISTICSDB` database.

Use dedicated development or demo environments. Without `--seed`, the commands create or update schema objects and run their available checks; they do not insert the demo records. `--seed` inserts or updates known demo identifiers, so rerunning it can overwrite changes to those records. Azure setup can also alter an existing `logi.customer_account` check constraint and add the `customer_contact.subscription` column. MongoDB setup creates indexes on existing collections but does not replace their validators. Review existing objects and data before running the scripts against an environment that is already in use.

Run the source setup commands from the repository root. Provide external-service passwords, connection URIs and access tokens through a secret manager or a protected shell prompt; do not place them in the README, Terraform variables, command-line arguments, or shell history. The placeholders below are **non-secret** settings and must be replaced with your actual targets.

### 1. Azure SQL

Create an Azure SQL logical server and a **non-system database** beforehand. Permit the runner's network address to connect, and use a SQL authentication deployment login allowed to create the `logi` schema, tables, constraints and indexes. Install the [ODBC version of `sqlcmd`](https://learn.microsoft.com/en-us/sql/tools/sqlcmd/sqlcmd-utility) and its driver; the script requests an encrypted connection and reads the password from `SQLCMDPASSWORD`.

```sh
export AZURE_SQL_SERVER='tcp:YOUR_SERVER.database.windows.net,1433'
export AZURE_SQL_DATABASE='YOUR_DATABASE'
export AZURE_SQL_USER='YOUR_DEPLOYMENT_LOGIN'
# Alternatively, inject SQLCMDPASSWORD from your secret manager.
printf 'Azure SQL password: '; IFS= read -r -s SQLCMDPASSWORD; printf '\n'
export SQLCMDPASSWORD

./scripts/provision-sources.sh azure-sql
# Optional, for a dedicated demo database: ./scripts/provision-sources.sh azure-sql --seed
```

The script creates `logi.customer_account`, `customer_contact`, `sales_order`, `order_line`, and `delivery_commitment`, along with their keys, constraints, and indexes. It prints counts for the five tables; with `--seed`, it inserts or refreshes 50 demo records in each. Review the SQL in [003_oms_schema.sql](../../schemas/azure_sql/003_oms_schema.sql), [004_oms_seed.sql](../../schemas/azure_sql/004_oms_seed.sql), and [005_oms_verify.sql](../../schemas/azure_sql/005_oms_verify.sql).

### 2. MongoDB

Create a MongoDB deployment beforehand and install [mongosh](https://www.mongodb.com/docs/mongodb-shell/install/). Permit the runner's network access, and use a deployment identity that can create collections, indexes and views in `fleetflow_execution`. Supply a connection URI accepted by `mongosh`, including authentication and TLS options where required. URI credentials containing reserved characters must be encoded as required by MongoDB.

```sh
# Alternatively, inject FLEETFLOW_MONGODB_URI from your secret manager.
printf 'MongoDB connection URI: '; IFS= read -r -s FLEETFLOW_MONGODB_URI; printf '\n'
export FLEETFLOW_MONGODB_URI
./scripts/provision-sources.sh mongodb
# Optional, for a dedicated demo deployment: ./scripts/provision-sources.sh mongodb --seed
```

The script creates `fleetflow_execution.vehicle_positions`, `trip_events`, `driver_statuses`, and `iot_telemetry_events`, with indexes and the `v_recent_trip_evidence` view. On newly created collections it installs a JSON Schema validator; it leaves validators on existing collections as they are. With `--seed`, it upserts 50 demo documents per collection and prints the resulting counts. Definitions are in [001_transport_setup.js](../../schemas/mongodb/001_transport_setup.js) and [002_transport_seed.js](../../schemas/mongodb/002_transport_seed.js).

To inspect the created collections and counts without putting the URI on the command line:

```sh
mongosh --nodb --quiet --eval '
  const conn = connect(process.env.FLEETFLOW_MONGODB_URI);
  const fleet = conn.getSiblingDB("fleetflow_execution");
  printjson(fleet.getCollectionInfos({}, {nameOnly: true}));
  ["vehicle_positions", "trip_events", "driver_statuses", "iot_telemetry_events"]
    .forEach(name => print(name + ": " + fleet.getCollection(name).countDocuments()));
'
```

### 3. Databricks

Create a Databricks workspace, a Unity Catalog catalog with managed storage, and a SQL warehouse that supports managed Iceberg tables. Use Node.js 24 and a bearer token accepted by the Databricks SQL Statement Execution API. The principal must be able to use the warehouse and catalog, create the `logi_gold` schema, and create and read its tables. For demo seeding it also needs permission to modify those tables. See [Databricks managed table privileges](https://docs.databricks.com/aws/en/tables/managed) and the [Statement Execution API](https://docs.databricks.com/api/workspace/statementexecution/executestatement).

```sh
export DATABRICKS_HOST='https://YOUR_WORKSPACE_HOST'
export DATABRICKS_WAREHOUSE_ID='YOUR_SQL_WAREHOUSE_ID'
export DATABRICKS_CATALOG='YOUR_UNITY_CATALOG'
# Alternatively, inject DATABRICKS_TOKEN from your secret manager.
printf 'Databricks bearer token: '; IFS= read -r -s DATABRICKS_TOKEN; printf '\n'
export DATABRICKS_TOKEN

./scripts/provision-sources.sh databricks
# Optional, for a dedicated demo catalog: ./scripts/provision-sources.sh databricks --seed
```

The script creates the `logi_gold` schema and four managed Iceberg tables: `TRIP_FACT`, `COST_KPI_FACT`, `DEMAND_FORECAST`, and `ETA_RISK_FEATURE`. It checks each table's Iceberg format before any seeding, confirms the four-table inventory, and prints table counts. The optional seed merges 50 demo records per table. The SQL is in [001_logi_gold_tables.sql](../../schemas/databricks/001_logi_gold_tables.sql), [002_logi_gold_verify.sql](../../schemas/databricks/002_logi_gold_verify.sql), and [003_logi_gold_seed.sql](../../schemas/databricks/003_logi_gold_seed.sql).

### Run all three and connect them to Oracle

Once all required variables and tools are available, `./scripts/provision-sources.sh all` runs MongoDB, Azure SQL, then Databricks; add `--seed` only for dedicated demo targets. The operations are sequential, not transactional across services: if one fails, earlier services may already have been changed. Correct the error and rerun the individual command.

These scripts create source schemas; they do not connect them to Oracle. Follow the next section to configure the target-specific Oracle links and credentials, and then verify the linked reads. Afterward, clear any secrets you placed in the shell with `unset FLEETFLOW_MONGODB_URI SQLCMDPASSWORD DATABRICKS_TOKEN`.

## Connect existing Azure SQL, MongoDB, and Databricks sources

Copy [external-sources.example.json](../../external-sources.example.json) to `external-sources.local.json`. Enter your existing endpoints, database and catalog identifiers, and federation usernames. Keep the remote passwords, Databricks OAuth secret, and storage key in the secret store. The source setup scripts above can create missing demo schemas before Oracle connects.

| Connection | Oracle owner | Source requirements |
| --- | --- | --- |
| Azure SQL `AZURE_SQL_LINK` | `ADMIN` | SQL server hostname and database name. The database login needs default schema `logi` and permissions on the five Fleetflow CRM/OMS tables. Grant `UPDATE` and `DELETE` only for authorized maintenance. Inject `FLEETFLOW_LINK_AZURE_SQL_PASSWORD`. |
| MongoDB `MONGODB_ATLAS_LINK_CO2` | `FLEETFLOWUSER` | A TLS Atlas shard hostname on port 27017 and a login with read access to the four `fleetflow_execution` collections. Use documents with the application's payload fields so the gateway can infer them. Inject `FLEETFLOW_LINK_MONGODB_PASSWORD`. |
| Databricks `DBX_ICEBERG_CATALOG_JC` | `FLEETFLOWUSER` | Workspace HTTPS URL, Unity Catalog name, service principal application ID, and Azure storage account that backs the `logi_gold` Iceberg tables. Enable external data access and grant `USE CATALOG`, `USE SCHEMA`, `EXTERNAL USE SCHEMA`, and `SELECT` as appropriate. Inject `FLEETFLOW_LINK_DATABRICKS_CLIENT_SECRET` and `FLEETFLOW_LINK_AZURE_STORAGE_KEY`. |

The source network policies must allow the Oracle Autonomous Database outbound path. The default implementation connects to TLS-enabled public endpoints using Oracle-managed gateway access for Azure SQL and MongoDB, and HTTPS for the Databricks workspace and Azure Blob/Data Lake endpoints. If your tenancy enforces private outbound routing, configure its DNS, routing, and egress before enabling the connections. [Oracle-managed database links](https://docs.oracle.com/en-us/iaas/autonomous-database-serverless/doc/database-links-other-databases-oracle-managed.html) · [Oracle outbound routing](https://docs.oracle.com/en-us/iaas/autonomous-database-serverless/doc/private-endpoints-autonomous.html) · [Databricks external Iceberg access](https://learn.microsoft.com/en-us/azure/databricks/external-access/iceberg)

Set `external_sources_config_file = "external-sources.local.json"` in `terraform.tfvars` and keep `bootstrap_oracle = true`. Export the four source secrets into the apply process from the secret store, along with `TF_VAR_db_admin_password`, `TF_VAR_fleetflow_schema_password`, and `TF_VAR_DDS_LOCAL_USER_PASSWORD`, then run `terraform plan` and `terraform apply`. Terraform runs the connection stage after the base schema. The stage connects to each source, runs bounded read probes, installs the Azure CRM and OMS projections, and applies the full pooled DDS and linked lookup migrations 034 and 037. [Oracle Iceberg catalog mounting](https://docs.oracle.com/en-us/iaas/autonomous-database-serverless/doc/summary-dbms-catalog.html)

Rerunning the connection stage recreates the named Oracle links and remounts the catalog with the supplied settings. To apply rotated credentials with the same config file, use `terraform apply '-replace=terraform_data.external_sources[0]'` with the updated secrets. For SQLcl diagnostics on an existing Fleetflow database, export the same four source secrets plus `FLEETFLOW_EXTERNAL_SOURCES_FILE`, `FLEETFLOW_ORACLE_CONNECT`, `FLEETFLOW_ORACLE_DB_OCID`, `FLEETFLOW_OCI_REGION`, `FLEETFLOW_OCI_AUTH`, `FLEETFLOW_EXPECTED_DB_NAME`, `FLEETFLOW_ORACLE_ADMIN_PASSWORD`, and `FLEETFLOW_ORACLE_DB_PASSWORD` as described above, then run `node scripts/provision-oracle.mjs configure-links` from the Terraform directory.

After verification passes, set `FLEETFLOW_LINKED_LOOKUP_PROJECTIONS=true` in the application's `.env`. Set `FLEETFLOW_SHARED_DATASET_ACCESS` to the datasets approved for each operator, for example `'{"operator1@mail.com":["crm-accounts","cost-kpis","vehicle-positions"]}'`. Restart the app and check those catalog pages as that operator. For trip-level lookups, populate `FLEETFLOW_LINKED_EVIDENCE_IDS` with your verified customer and driver mappings. Match Oracle and source IDs to your data before enabling them.

The verification covers reads. Enable maintenance writes only after checking remote write permissions and support for the selected Iceberg catalog. The application also requires the corresponding operator catalog permissions and DDS maintenance grants. [Fleetflow database deployment order](../../schemas/README.md)

Select AI teams, Fleet Knowledge inference, and vector inference require target OCI credentials, policies, and provider settings. Configure a target-specific `FLEETFLOW_FLEET_KNOWLEDGE_PROFILE` and embedding credential before exercising those paths. The base loader installs Oracle routines and scheduler objects for those features. [FleetFlow application configuration and runtime checks](../../FleetFlow_AI_DDS_TF/README.md)
