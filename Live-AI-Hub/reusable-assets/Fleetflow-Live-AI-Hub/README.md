# Fleetflow Live AI Hub

Fleetflow Live AI Hub is a logistics control tower for dispatch teams. It brings shipment orders, trip routing, live weather, fleet and driver status, customer and order context, and risk analytics into one workspace. Run it on a laptop with an existing `LOGISTICSDB` or provision a fresh Oracle Autonomous AI Database with Terraform.

| Location | Purpose |
| --- | --- |
| [FleetFlow_AI_DDS_TF](FleetFlow_AI_DDS_TF/README.md) | The Hub's local web application and API. |
| [Terraform setup](docs/terraform/README.md) | Deploy Oracle from this repository root and configure the external data sources. |
| [Database schemas](schemas/README.md) | Oracle ADMIN setup and the MongoDB, Azure SQL, and Databricks schemas and seeds. |

[Open the standalone HTML guide](README.html).

## What the application does

1. **Find trips that need attention.** The Home dashboard and Dispatch Queue show the operator's assigned work. Shipment Orders supports finding, confirming, and holding orders.
2. **Compare routes and evidence.** Route Guide uses ArcGIS for the map, road routes, drive times, and geocoding. It samples weather along the route with Open-Meteo. When configured, Azure SQL supplies customer and order context, MongoDB supplies fleet and driver status, and Databricks supplies cost and lane risk analytics.
3. **Review, approve, and reuse decisions.** Configured AI services can recommend a route or generate a trip review from the available evidence. A dispatcher chooses and approves the route. Oracle stores the selected route, review, and approver comments. Fleet Knowledge can search approved summaries after vector indexing and inference are configured.

The packaged runtime uses a React frontend and one Node.js/Express process for the browser app and API. It connects to Oracle through node-oracledb Thin pools. Oracle Deep Data Security (DDS) scopes protected records to the authenticated operator, and `FLEETFLOWUSER` owns the routing and approval data. Oracle views and links expose configured external sources to the application. The map and weather services are called from the browser. [Architecture diagram](FleetFlow_AI_DDS_TF/design/diagrams/fleetflow-dds-architecture-v2.svg) · [Application and data flows](FleetFlow_AI_DDS_TF/README.md#application-and-data-flows)

The overview draws on `FleetFlow_AI_Control_Tower_HLD-v0.01.md` and describes the standalone runtime supplied in this release.

## What Terraform creates

The default apply creates **one OCI database and three Terraform provisioning records**. The records run local scripts against that database.

| Resource | What is created or configured |
| --- | --- |
| `oci_database_autonomous_database.logistics` | One Oracle Autonomous AI Database Serverless 26ai instance for OLTP in the configured OCI region and compartment. The default database name is `LOGISTICSDB`. It uses 4 ECPUs and 1,024 GB of storage with autoscaling disabled. Its public endpoint requires mutual TLS, a database wallet, and database credentials. |
| `terraform_data.fleetflow_schema` | The `FLEETFLOWUSER` schema, transport and routing objects, approval records, DDS roles and grants, and vector worker objects. Demo transport and reference data load by default. |
| `terraform_data.source_schema_compatibility` | Migration 038, which creates the compatibility configuration table and source lookup functions. |
| `terraform_data.operator_passwords` | Initial sign-in passwords for the two demo operators. It initializes the indexer and driver adapter passwords when those workload users have no password. |
| `terraform_data.routing_snapshot` | Optional restore of trip routing and summaries from a private snapshot supplied by the operator. |
| `terraform_data.external_sources` | Optional Oracle links and projections for existing Azure SQL, MongoDB, and Databricks services. |

The laptop web app starts separately with `npm run start:dds`. The stack provisions no app server, VCN, subnet, or external data service. After applying, run `terraform state list` in the repository root to see the resources for your deployment. [Terraform resource and output details](docs/terraform/README.md#resources-created)

## Start locally with an existing LOGISTICSDB

1. Install Node.js 24.10 or later in the 24.x series, npm 11 or later, and `unzip`. These terminal examples use macOS or Linux syntax. Windows users can run them in WSL.
2. Ask your DBA for the Oracle Autonomous Database **instance wallet**, its password, and a TP service alias. Ask for a FleetFlow DDS operator account that has access to the `FLEETFLOWUSER` schema, and the two workload passwords. See [Oracle ADMIN setup](schemas/README.md) if those accounts or schema objects are missing.
3. From the ZIP's top-level directory, enter the app directory and extract the wallet into a private directory. Replace the example wallet ZIP path before running the commands.

   ```sh
   cd FleetFlow_AI_DDS_TF
   umask 077
   mkdir -p .fleetflow-runtime/wallet-logisticsdb
   unzip /path/to/Wallet_LOGISTICSDB.zip -d .fleetflow-runtime/wallet-logisticsdb
   chmod -R go-rwx .fleetflow-runtime/wallet-logisticsdb
   cp -n .env.example .env
   chmod 600 .env
   pwd -P
   ```

4. Edit the application's `.env`. Use the wallet directory's absolute path without `~`. The example file covers every setting in this table.

   | Setting | What to set |
   | --- | --- |
   | `FLEETFLOW_ORACLE_DB_CONNECT` | The TP alias from `tnsnames.ora`, usually `logisticsdb_tp`. A quoted single-line mTLS descriptor also works. |
   | `FLEETFLOW_ORACLE_TNS_ADMIN` | Absolute path to the extracted wallet directory containing `tnsnames.ora` and `ewallet.pem`. |
   | `FLEETFLOW_ORACLE_WALLET_PASSWORD` | Your instance-wallet password. |
   | `FLEETFLOW_DDS_LOCAL_USERS` | Comma-separated DDS operator emails provisioned by your DBA. The demo defaults are `operator1@mail.com,operator2@mail.com`. |
   | `FLEETFLOW_INDEXER_PASSWORD`, `FLEETFLOW_DRIVER_ADAPTER_PASSWORD` | Passwords for `FF_VECTOR_INDEXER` and `FF_DRIVER_ADAPTER`. The indexer connection backs `/ready`. |
   | `SESSION_SECRET` | Generate a unique value with `openssl rand -hex 32` and set it here. |
   | `PORT`, `APP_ORIGIN` | Defaults are `3000` and `http://127.0.0.1:3000`. If you change the port, update the origin to match. |

5. Build and start the local HTTP server from the selected app directory.

   ```sh
   npm ci
   npm run build
   npm run start:dds
   ```

   Open [http://127.0.0.1:3000](http://127.0.0.1:3000) or your configured `APP_ORIGIN`. Sign in with your DDS operator email and password. The operator queries the `FLEETFLOWUSER` schema under DDS grants. The schema owner account is used for administration and SQL checks, while the web sign-in uses the operator identity. No separate static HTTP server is needed for the application.

6. In another terminal, verify the process and the Oracle workload connection.

   ```sh
   curl -fsS http://127.0.0.1:3000/health
   curl -fsS http://127.0.0.1:3000/ready
   ```

   If `/health` succeeds and `/ready` fails, check the TP alias, wallet directory, wallet password, network access, and indexer password. If you have SQLcl and owner access, `export TNS_ADMIN=/absolute/path/to/wallet` followed by `sql FLEETFLOWUSER@logisticsdb_tp` prompts for the schema owner password and checks the wallet and database service independently. Stop the foreground server with Ctrl+C. For a background instance, use `./fleetflow.sh start`, `./fleetflow.sh status`, `./fleetflow.sh verify`, and `./fleetflow.sh stop` from the app directory.

## Configure ArcGIS APIs

**Yes. The person provisioning ArcGIS needs an account before creating an API key for FleetFlow.** Sign up for [ArcGIS Location Platform](https://location.arcgis.com/) or use a qualifying ArcGIS Online organization account with developer credential privileges. FleetFlow users sign in to FleetFlow. The browser uses the configured ArcGIS key for service requests. [Esri Location Platform key setup](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/tutorials/create-an-api-key/location-platform/) · [Esri ArcGIS Online key setup](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/tutorials/create-an-api-key/online/)

1. In your Esri portal, open **Content**, choose **New item**, then **Developer credentials** and **API key credentials**. If using ArcGIS Online, your organization administrator can grant the permissions to generate keys and assign privileges to OAuth applications.
2. Grant the Location Services privileges for **Basemap Styles**, **Routing (directions and routes)**, and **Geocoding (not stored)**, or their equivalent labels in your portal. Review your account's billing and usage limits. Set an expiry and add the browser origin you will actually use to the allowed referrers, for example `http://127.0.0.1:3000`. Use the configured port and hostname. Save the item and copy the generated key.
3. In the application's private `.env`, set `VITE_ARCGIS_TOKEN` to the key. `VITE_ARCGIS_API_KEY` is a fallback. Run `npm run build` and restart the application after changing it. The browser bundle embeds the key and exposes it to users. Use a browser key with the service and referrer restrictions above and keep `dist/` out of Git.
4. Open a trip in Route Guide and check that live routes load. If ArcGIS rejects the request, check the key's expiry, privileges, and the referrer sent by the browser. When live routing is unavailable, FleetFlow can show route estimates.

The map SDK, basemap, and route and geocoding endpoints are defined in the application's `src/components/RouteGuideMap.tsx`. For optional **Oracle-side routing metrics**, use a separate routing key stored as an Oracle credential. The browser key and the database credential are configured independently. [Oracle ArcGIS ACL and credential setup](schemas/README.md#optional-oracle-side-arcgis-routing)

## Deploy a new database with Terraform

Follow the [Terraform deployment guide](docs/terraform/README.md#deploy-the-infrastructure) to configure your OCI profile, review database sizing and costs, provision Oracle and DDS users, and download a wallet. After apply, follow the [laptop setup](docs/terraform/README.md#run-the-application-after-deployment) for `FleetFlow_AI_DDS_TF`. Terraform provisions Oracle. Start the local app after downloading the database wallet.

## Set up MongoDB, Azure SQL, and Databricks

Create or select a development environment in each service, then follow the [external schema setup](docs/terraform/README.md#create-the-external-source-schemas). The included commands create and verify the MongoDB collections and the Azure SQL and Databricks tables. Use `--seed` to load demo data in dedicated environments. Follow the [Oracle link setup](docs/terraform/README.md#connect-existing-azure-sql-mongodb-and-databricks-sources) before enabling the linked catalog and lookup features in the application.

## Use GitHub and preview the docs

From the extracted top-level directory, run `git init` to start a repository. The ignore rules exclude local credential files, wallets, generated builds, dependencies, Terraform state, plans, and private snapshots. Review staged files before uploading. The archive includes source and synthetic/example fixtures. Confirm your organization's sharing and licensing terms before making a public repository.

GitHub renders the Markdown guides. Open `README.html` directly in a browser to read and navigate the guides offline.

Run `npm run check:app-release` from `FleetFlow_AI_DDS_TF` to type-check, test, and build it. The Terraform guide includes the IaC validation commands.
