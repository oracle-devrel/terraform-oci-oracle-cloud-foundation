# Fleetflow Live AI Hub application

Fleetflow Live AI Hub is a logistics control tower for dispatchers. Operators use it to check assigned shipments, compare routes and their constraints, review available evidence, and approve a dispatch decision.

## Application and data flows

| Area | What the application does | Main dependency |
| --- | --- | --- |
| Home, Dispatch Queue, Shipment Orders | Shows assigned routing and shipment work and supports operator actions such as confirming or holding a shipment. | Oracle Autonomous AI Database and DDS grants. |
| Route Guide | Displays a primary route and available alternatives, road distance and drive time, barriers, and weather sampled along the route. It can display estimated routes if live routing is unavailable. | ArcGIS and Open-Meteo from the browser. |
| CRM and OMS | Shows customer accounts, contacts, sales orders, and delivery commitments. | Azure SQL through Oracle's `AZURE_SQL_LINK`. |
| Fleet execution | Shows vehicle positions, trip events, driver status, and IoT telemetry. | MongoDB Atlas through Oracle's `MONGODB_ATLAS_LINK_CO2`. |
| Analytics | Shows cost KPIs and ETA risk. | Databricks Unity Catalog Iceberg through Oracle's `DBX_ICEBERG_CATALOG_JC`. |
| Route Advisor and trip reviews | AI helps compare route, weather, and available data. The dispatcher makes the approval decision. | OCI Generative AI for Route Advisor and optional Oracle Select AI teams for database reviews. |
| Fleet Knowledge | Retrieves approved trip summaries to answer operator questions when the indexing and inference services are configured. | Oracle summaries and vector retrieval with configured model and credentials. |

The React/Vite frontend and API share one Node.js/Express listener on port 3000 by default. The gateway manages sign-in and sessions and connects to Oracle using node-oracledb Thin pools. Each operator sees records allowed by Oracle DDS. The `FLEETFLOWUSER` schema owns routing and approval data, while named Oracle links and projections access approved external datasets. Database and model credentials stay in server-side configuration or Oracle credentials. The browser uses a restricted ArcGIS key.

The application shows when live evidence is unavailable. The optional linked sources and AI services need their own setup before those features are available. Approval is a human action that records the selected route and, when supplied, the review and comments in Oracle. [Architecture diagram](design/diagrams/fleetflow-dds-architecture-v2.svg)

This overview follows the goals and data ownership described by `FleetFlow_AI_Control_Tower_HLD-v0.01.md` and uses the runtime topology in this release.

## Run locally

Follow the [laptop setup](../README.md#start-locally-with-an-existing-logisticsdb) to download the wallet, copy the included `.env.example`, and configure Oracle DDS for this application. From this app directory, build and start the local HTTP server:

```sh
npm ci
npm run build
npm run start:dds
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) and sign in with your DDS operator account. Use `./fleetflow.sh start`, `status`, `verify`, and `stop` to manage a background instance.

The application listens on `127.0.0.1` by default. Set `FLEETFLOW_BIND_HOST` explicitly to change the listener. Production and deployments with a non-loopback listener or browser origin require an HTTPS `APP_ORIGIN`, an explicit catalog policy (use `{}` to deny all shared catalog access), and `FLEETFLOW_DURABLE_APPROVAL_RECEIPTS=true`. Use a reverse proxy on the same host to terminate TLS. Demo and authentication-bypass modes require a non-production loopback deployment.

Run `npm run check:app-release` to verify this application's source, tests and production build independently. Run `npm run test:browser` after the build to verify signed-in shipment and catalog workflows in headless Chrome under enforced CSP. On a machine with a different Chrome or Chromium path, set `FLEETFLOW_CHROME` to the executable. Run `npm run check:staging-reads -- .env.staging` to verify readiness, DDS shipment visibility, and authorized catalog pages with two staging test accounts. The staging check starts an isolated loopback gateway without the indexing scheduler. To run an interactive staging instance, use `DDS_ENV_FILE=.env.staging npm run start:dds` with a distinct `PORT` and matching `APP_ORIGIN`.

The [database setup guide](../schemas/README.md) covers DBA setup and the bundled schema files. The [Terraform guide](../docs/terraform/README.md) lists the database and provisioning records created by Terraform and documents the MongoDB, Azure SQL, and Databricks schema setup. This distribution includes the database scripts needed by that guide.

## Configure ArcGIS APIs

**Yes. The person provisioning ArcGIS needs an account before creating an API key for FleetFlow.** Sign up for [ArcGIS Location Platform](https://location.arcgis.com/) or use a qualifying ArcGIS Online organization account with developer credential privileges. FleetFlow users sign in to FleetFlow. The browser uses the configured ArcGIS key for service requests. [Esri Location Platform key setup](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/tutorials/create-an-api-key/location-platform/) · [Esri ArcGIS Online key setup](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/tutorials/create-an-api-key/online/)

1. In your Esri portal, open **Content**, choose **New item**, then **Developer credentials** and **API key credentials**. If using ArcGIS Online, your organization administrator can grant the permissions to generate keys and assign privileges to OAuth applications.
2. Grant the Location Services privileges for **Basemap Styles**, **Routing (directions and routes)**, and **Geocoding (not stored)**, or their equivalent labels in your portal. Review your account's billing and usage limits. Set an expiry and add the browser origin you will actually use to the allowed referrers, for example `http://127.0.0.1:3000`. Use the configured port and hostname. Save the item and copy the generated key.
3. In the application's private `.env`, set `VITE_ARCGIS_TOKEN` to the key. `VITE_ARCGIS_API_KEY` is a fallback. Run `npm run build` and restart the application after changing it. The browser bundle embeds the key and exposes it to users. Use a browser key with the service and referrer restrictions above and keep `dist/` out of Git.
4. Open a trip in Route Guide and check that live routes load. If ArcGIS rejects the request, check the key's expiry, privileges, and the referrer sent by the browser. When live routing is unavailable, FleetFlow can show route estimates.

The map SDK, basemap, and route and geocoding endpoints are defined in the application's `src/components/RouteGuideMap.tsx`. For optional **Oracle-side routing metrics**, use a separate routing key stored as an Oracle credential. The browser key and the database credential are configured independently. [Oracle ArcGIS ACL and credential setup](../schemas/README.md#optional-oracle-side-arcgis-routing)

## Shipment integrity and linked catalog access

Trip and shipment writes use the `revision` returned by Oracle. Send it as `expectedRevision`, or as an `expectedRevisions` map keyed by routing ID for bulk actions. Refresh the record before retrying a `409` conflict.

For AI-reviewed approvals, submit `approvalProof` and the unchanged `reviewAnswer` from the generated review. The server checks the signature, operator, trip and revision, then builds the saved Markdown from the verified review, route estimate and separate approver comments. Release the browser bundle and API together so the browser submits the current approval format.

Approval receipts use migration 035 automatically when the signed-in operator can access the receipt table. The app logs `approval.receipt_unavailable` when it uses the older schema. On that schema, route approval and its report still commit together. Exact approval replay requires the receipt table. After verifying migration 035 and its grants in staging, set `FLEETFLOW_DURABLE_APPROVAL_RECEIPTS=true` to require the table before any route approval can commit.

Set `FLEETFLOW_SHARED_DATASET_ACCESS` to a JSON object mapping authenticated usernames to catalog permissions. For example, `FLEETFLOW_SHARED_DATASET_ACCESS='{"operator@example.com":["crm-accounts","oms-sales-orders"]}'`. Read permissions are `crm-accounts`, `crm-sales-orders`, `oms-sales-orders`, `oms-order-lines`, `oms-delivery-commitments`, `cost-kpis`, `risk-features`, `fleet-overview`, `vehicle-positions`, `driver-statuses`, and `iot-telemetry`. Add `crm-accounts:write` or `risk-features:write` separately for approved editors. `fleet-overview` includes aggregate counts and categories across the MongoDB fleet datasets.

Local DDS development retains its existing catalog permissions when the policy is unset. Production and OCI IAM sessions require explicit catalog permission. Trip-specific evidence continues to use the current DDS customer assignment. Confirm approved catalog fields and matching Oracle grants with the data owners before enabling shared access in production.

Grant `fleet-knowledge:reindex` explicitly to accounts responsible for Fleet Knowledge maintenance. The manual endpoint shares a batch guard with scheduled indexing. A successful enqueue is reported as pending until the database worker writes the vector.

Populate `FLEETFLOW_LINKED_EVIDENCE_IDS` with verified links from Oracle route customer and driver IDs to Azure SQL customer IDs and MongoDB driver IDs. The format is `{"customers":{"17":"account-17"},"drivers":{"18":"driver-18"}}`. Protected deployments report evidence as unavailable when a mapping is missing. Local lookups can use a unique name when no mapping exists and show ambiguity when identities conflict.

Shipment Orders pages and searches the operator's full Oracle result set by status. The CRM, OMS, KPI and Fleet collection pages use the bounded catalog response. The linked routines can still scan source rows to compute catalog totals and summaries.

## Runtime checks

Run one gateway instance per deployment. `FLEETFLOW_INSTANCE_COUNT=1` declares the supported topology. The gateway rejects higher declared counts because sessions, rate limits and Oracle pools live in each process. Shutdown stops the index scheduler, drains in-flight work and closes Oracle pools.

Protected deployments enforce Content Security Policy by default. To evaluate a browser provider change, use `FLEETFLOW_CSP_MODE=report-only` in a controlled staging session. Browser policy reports record the directive, disposition and blocked resource type. Verify the ArcGIS key's referrer and API restrictions with the credential owner before promotion.

Use `/ready` to probe Oracle connectivity. The gateway logs `readiness.transition`, `http.failure`, `approval.receipt`, `approval.vector_queue` and `approval.vector_reconciliation` events with correlation IDs. Approval and vector events share a decision ID, such as `DEC-17`, and identify the operator by a keyed hash. Configure readiness and indexing alerts in the deployment's monitoring system.

## Oracle Select AI teams

The Select AI review and trip-status API routes default to unavailable. The Control Tower's Route Advisor uses its own app-scoped inference path.

Run `npm run check:select-ai -- .env.staging` to verify the team, agent, task, and tool mappings, invoker rights, and absence of public execute grants on the wired routines. This check reads Oracle metadata without running a team. The Oracle release check also validates Select AI metadata when team execution is enabled in the target settings.

After the metadata check passes, verify actual row and column access for both teams on an approved target. Use separate test operators and verify denial when the required data grant is absent. Enable the routes with `FLEETFLOW_SELECT_AI_TEAMS_ENABLED=true` after this acceptance. The app rechecks the entry function and wired tool routines for valid invoker rights on the calling operator's connection before each execution.
