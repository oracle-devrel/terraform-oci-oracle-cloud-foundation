# FleetFlow AI Control Tower — High-Level Design

**Author:** José Cruz 

**Version:** 0.01

**Architecture:** Oracle Autonomous Database, Oracle Deep Data Security, Oracle Select AI / Select AI Agents, Oracle Private Agent Factory, OCI IAM, React SPA  

**Scope:** Proof of Validation (PoV) for dynamic routing, dispatch, fleet management and disruption control

## 1. Executive summary

FleetFlow is an AI-assisted logistics control tower proof of validation (PoV). It demonstrates that trusted, on-demand data from a deliberately small set of logistics sources can detect a trip risk, compare route/recovery options, explain cost and SLA impact, and obtain a dispatcher decision. It is not a full production control tower or a replacement for enterprise TMS, WMS, CRM or telematics platforms.

The PoV uses Oracle Autonomous AI Database Transaction Processing as the TMS/WMS/network source and agent-governance plane. Oracle Select AI enables governed natural-language analytics; Select AI Agents provides the database-grounded agents and tools; Oracle Private Agent Factory provides the approval workflow. Oracle Deep Data Security enforces identity-aware access for agents acting for each user. A React SPA exposes the trip, alternatives, rationale and approval history, with an embedded Operations Copilot chat for decision support.

## 2. Problem statement

Transport planners work with stale plans while disruptions happen continuously: traffic, weather, late loading, vehicle breakdown, capacity gaps, driver-hours constraints, and carrier non-performance. Data is split across TMS, telematics, order, carrier, customer, and map systems. As a result, planners spend time locating facts and updating stakeholders instead of making timely decisions; the operation experiences avoidable empty miles, late deliveries, poor asset utilization, and inconsistent customer communication.

## 3. Objectives and measurable outcomes

The project aims to provide a trusted, human-supervised operating layer that:

- Assigns eligible loads to the best available fleet or carrier capacity.
- Re-optimizes routes and multi-stop tours against live traffic, weather, appointment windows, driver rules, and service-level agreements (SLAs).
- Detects impending or actual trip disruption early, quantifies downstream impact, and recommends safe recovery actions.
- Executes low-risk actions automatically within policy and routes higher-impact decisions to a dispatcher for approval.
- Gives every stakeholder an explainable plan, current ETA, notification history, and audit trail.

PoV success measures are decision quality and traceability: two viable route/recovery options where available, cost/SLA rationale for each option, no cross-customer/region data exposure, and faster dispatcher assessment. Indicative production KPIs such as empty miles and on-time delivery are measured only as a limited historical comparison, not committed business benefits at PoV stage.

## 4. Use-case scope

### 4.1 Autonomous fleet orchestration

Fleet agents score load-to-vehicle or load-to-carrier options using capacity, equipment compatibility, lane preferences, cost, proximity, driver-hours constraints, customer priority, and SLA risk. The Route Optimizer evaluates multi-stop sequences and route alternatives using traffic and weather; the Capacity Rebalancer identifies shortages/surpluses across hubs and recommends moves or carrier substitutions.

### 4.2 Control-tower disruption management

The Control Tower continuously consumes GPS/telematics events, trip milestones, weather and traffic signals, and partner status. It detects delay patterns, predicts ETA and SLA risk, generates recovery scenarios (reroute, resequence stops, reassign capacity, split shipment, or change carrier), and sends role-specific notifications only after governance checks.

### 4.3 PoV boundaries and exclusions

The PoV supports one selected operating region, a small customer/route cohort, read-only source access and a dispatcher approval. It may create a proposed plan-change payload but does not automatically write to TMS/WMS, tender carriers, negotiate rates, or control vehicles. No autonomous safety-critical operation or action outside configured data-quality/policy thresholds is in scope.

## 5. Target architecture

```mermaid
flowchart LR
  subgraph Sources[Distributed source systems]
    AZ[Azure SQL Database\nCRM + OMS] --> FED[Federated on-demand access]
    ATP[Autonomous AI Database TP\nTMS + WMS + network/GIS] --> FED
    MON[MongoDB\ntelematics + IoT + driver + execution] --> FED
    DBX[Databricks\nanalytics] --> FED
    DOCS[Contracts, policies, delivery instructions, SOPs] --> RAG[Document repository / vector retrieval]
    API[Traffic, routing, weather, carrier APIs] --> FED
  end
  FED <--> ADB[(Oracle Autonomous Database\nfederated query, policy, agent state)]
  RAG <--> ADB
  ADB --> SAI[Select AI\nNL2SQL, RAG, semantic access]
  ADB --> AG[Select AI Agent Team\nDBMS_CLOUD_AI_AGENT]
  PAF[Oracle Private Agent Factory\nworkflow, approvals, reusable agents] <--> AG
  AG --> TOOLS[Governed tools\nroute, notify, TMS writeback]
  TOOLS --> ADB
  REACT[React + JavaScript SPA] <--> APIB[Application API / BFF]
  APIB <--> PAF
  APIB <--> ADB
  IAM[OCI IAM\nOAuth 2.0 / JWT claims] --> DDS[Oracle Deep Data Security\nidentity, row/column/cell policy]
  DDS --> ADB
```

### Workload flow

1. A user request, dispatch screen refresh, or source-system event reference invokes the control-tower workflow; ADB fetches current records on demand from the owning systems through governed federation and typed APIs.
2. The workflow evaluates current trip/load/capacity state, calls traffic and weather services, and computes ETA, SLA and cost impact without replicating operational source data into ADB.
3. The Control-Tower Coordinator invokes a Select AI Agent team. Agents use federated read-only views, scoped RAG retrieval and approved external API tools to form options.
4. The Policy & Approval Agent assigns a risk tier. Low-risk actions execute through narrow source-system APIs; medium/high-risk actions become approval tasks in Private Agent Factory and the SPA.
5. Executed changes are written to the owning operational system. ADB retains the agent decision, approval, policy, correlation and audit record; the next on-demand read closes the loop.
6. At any decision point, a dispatcher can open the Operations Copilot chat in the SPA with the current trip, option or approval context. It answers authorized questions such as “Why is Option B cheaper?”, “Which SLA is at risk?” or “What evidence caused this alert?”, and links the answer to source evidence. It remains read-only and cannot approve or execute a plan.

## 6. Logical components

| Component | Responsibility |
|---|---|
| React SPA | Live map, dispatch queue, exception workbench, load board, hub capacity view, approvals and audit history, plus a context-aware Operations Copilot chat panel for decision support. |
| Application API / BFF | Authenticates users, applies role permissions, fetches approved data for the SPA on demand, and invokes Agent Factory / Select AI capabilities. |
| Oracle Autonomous Database | Federated query, agent-policy and decision-control plane. It does not hold a canonical copy of operational data; it holds only agent-owned state such as policies, approvals, decision/audit records and permitted RAG/vector indexes. |
| Oracle Deep Data Security | Enforces end-user- and context-aware database-native least privilege for agents and applications: row, column and cell policy, masking and protected relational, JSON and vector/RAG access. |
| Oracle Select AI | Governed natural-language questions over approved database views; explanation and RAG for SOPs, customer instructions, carrier playbooks and escalation rules. |
| Oracle Select AI Agents | Specialized database-grounded agents, tools, tasks and teams for routing, assignment, monitoring, recovery and communication. |
| Oracle Private Agent Factory | Cross-agent orchestration, human approvals, workflow lifecycle, reusable agent composition and operational administration. |
| Integration layer | On-demand adapters for Azure SQL CRM/OMS, Autonomous AI Database TP TMS/WMS/network, MongoDB live execution, Databricks analytics, documents, routing/traffic/weather and identity. |
| Observability & governance | Agent traces, tool calls, policy decisions, prompt/version registry, data quality checks, alerts and audit export. |

## 7. Distributed data model and source ownership

There is no canonical logistics data model replicated into ADB. The logical model describes the entities an agent needs and the system that masters each entity. ADB accesses source-owned data through governed, on-demand federation and typed source APIs, and persists only agent-owned policy, decision, approval, audit and approved knowledge-index artifacts. A source contract defines identifiers, freshness expectation, read scope, action API, and ownership for each entity.

### 7.1 Logical ERD

This source-neutral logical ERD defines the minimum transactional, real-time, analytical and document entities needed for the PoV. It deliberately does not identify where they are stored.

```mermaid
erDiagram
  CUSTOMER_ACCOUNT ||--o{ SALES_ORDER : places
  CUSTOMER_ACCOUNT ||--o{ CUSTOMER_CONTACT : has
  SALES_ORDER ||--|{ ORDER_LINE : contains
  SALES_ORDER ||--|| DELIVERY_COMMITMENT : promises
  ORDER_LINE ||--o{ OUTBOUND_SHIPMENT : fulfils
  INVENTORY_AVAILABILITY ||--o{ OUTBOUND_SHIPMENT : allocates_to
  OUTBOUND_SHIPMENT ||--|| SHIPMENT : creates
  SHIPMENT ||--o{ LOAD : consolidates_into
  LOAD ||--|{ STOP : has
  LOAD ||--o{ TRIP : planned_as
  TRIP ||--|| ROUTE_PLAN : follows
  HUB ||--o{ STOP : serves
  LOCATION_LANE ||--o{ ROUTE_PLAN : constrains
  TRIP ||--o{ VEHICLE_POSITION : reports
  TRIP ||--o{ TRIP_EVENT : generates
  TRIP ||--o{ DRIVER_STATUS : has
  TRIP_EVENT ||--o{ IOT_TELEMETRY_EVENT : includes
  TRIP ||--|| TRIP_FACT : summarizes
  TRIP_FACT ||--|| COST_KPI_FACT : measures
  DEMAND_FORECAST ||--o{ LOAD : forecasts
  ETA_RISK_FEATURE ||--o{ TRIP : scores
  CONTRACT ||--o{ DELIVERY_COMMITMENT : governs
  SLA_POLICY ||--o{ DELIVERY_COMMITMENT : constrains
  DELIVERY_INSTRUCTION ||--o{ STOP : instructs
  SOP ||--o{ TRIP_EVENT : guides
```

### 7.2 Source-system mapping diagram

The same ERD is shown below with colour-coded ownership boxes. Each box represents the source technology that masters its entities.

```mermaid
flowchart LR
  subgraph AZ["Azure SQL Database — CRM and OMS"]
    CUSTOMER_ACCOUNT["CUSTOMER_ACCOUNT"]
    CUSTOMER_CONTACT["CUSTOMER_CONTACT"]
    SALES_ORDER["SALES_ORDER"]
    ORDER_LINE["ORDER_LINE"]
    DELIVERY_COMMITMENT["DELIVERY_COMMITMENT"]
  end
  subgraph ATP["Autonomous AI Database TP — TMS, WMS and network/GIS"]
    SHIPMENT["SHIPMENT"]
    LOAD["LOAD"]
    STOP["STOP"]
    TRIP["TRIP"]
    ROUTE_PLAN["ROUTE_PLAN"]
    INVENTORY_AVAILABILITY["INVENTORY_AVAILABILITY"]
    OUTBOUND_SHIPMENT["OUTBOUND_SHIPMENT"]
    HUB["HUB"]
    LOCATION_LANE["LOCATION_LANE"]
  end
  subgraph MONGO["MongoDB — live execution, telematics, IoT and driver app"]
    VEHICLE_POSITION["VEHICLE_POSITION"]
    TRIP_EVENT["TRIP_EVENT"]
    DRIVER_STATUS["DRIVER_STATUS"]
    IOT_TELEMETRY_EVENT["IOT_TELEMETRY_EVENT"]
  end
  subgraph DBX["Databricks — analytical data"]
    TRIP_FACT["TRIP_FACT"]
    COST_KPI_FACT["COST_KPI_FACT"]
    DEMAND_FORECAST["DEMAND_FORECAST"]
    ETA_RISK_FEATURE["ETA_RISK_FEATURE"]
  end
  subgraph DOCS["Unstructured documents"]
    CONTRACT["CONTRACT"]
    SLA_POLICY["SLA_POLICY"]
    DELIVERY_INSTRUCTION["DELIVERY_INSTRUCTION"]
    SOP["SOP"]
  end
  CUSTOMER_ACCOUNT --> SALES_ORDER --> ORDER_LINE --> SHIPMENT --> LOAD --> STOP
  DELIVERY_COMMITMENT --> STOP
  INVENTORY_AVAILABILITY --> OUTBOUND_SHIPMENT --> SHIPMENT
  LOAD --> TRIP --> ROUTE_PLAN
  HUB --> STOP
  LOCATION_LANE --> ROUTE_PLAN
  VEHICLE_POSITION --> TRIP
  TRIP_EVENT --> TRIP
  DRIVER_STATUS --> TRIP
  IOT_TELEMETRY_EVENT --> TRIP_EVENT
  TRIP --> TRIP_FACT
  TRIP_FACT --> COST_KPI_FACT
  DEMAND_FORECAST --> LOAD
  ETA_RISK_FEATURE --> TRIP
  CONTRACT --> DELIVERY_COMMITMENT
  SLA_POLICY --> DELIVERY_COMMITMENT
  DELIVERY_INSTRUCTION --> STOP
  SOP --> TRIP_EVENT
  classDef azure fill:#dbeafe,stroke:#2563eb,color:#111827;
  classDef atp fill:#dcfce7,stroke:#16a34a,color:#111827;
  classDef mongo fill:#fce7f3,stroke:#db2777,color:#111827;
  classDef databricks fill:#fef3c7,stroke:#d97706,color:#111827;
  classDef docs fill:#ede9fe,stroke:#7c3aed,color:#111827;
  class CUSTOMER_ACCOUNT,CUSTOMER_CONTACT,SALES_ORDER,ORDER_LINE,DELIVERY_COMMITMENT azure;
  class SHIPMENT,LOAD,STOP,TRIP,ROUTE_PLAN,INVENTORY_AVAILABILITY,OUTBOUND_SHIPMENT,HUB,LOCATION_LANE atp;
  class VEHICLE_POSITION,TRIP_EVENT,DRIVER_STATUS,IOT_TELEMETRY_EVENT mongo;
  class TRIP_FACT,COST_KPI_FACT,DEMAND_FORECAST,ETA_RISK_FEATURE databricks;
  class CONTRACT,SLA_POLICY,DELIVERY_INSTRUCTION,SOP docs;
```

### 7.3 Sources master data boundaries

For the PoV, each source has a narrow, explicit ownership boundary. The agent reads only the needed entity set on demand; it does not assemble a replicated canonical logistics model in ADB.

| Source technology | PoV source systems mastered | Boundary used by the PoV |
|---|---|---|
| Azure SQL Database | CRM and OMS | customer identity/contact, sales order, order line and delivery commitment. |
| Autonomous AI Database Transaction Processing | TMS, WMS and network/GIS/facility master | shipment, load, stop, trip/route plan, inventory availability, outbound shipment, hub and lane/location. |
| MongoDB | telematics/IoT platform, driver app and TMS real-time execution feed | vehicle position, trip event, driver status and IoT telemetry event. |
| Databricks | analytics/lakehouse | historical trip and cost KPI facts, demand forecast and ETA-risk feature. |
| Unstructured document repository | customer, supplier and partner contracts; SLAs/policies; delivery/SOP documents | contractual terms, approved service policy and delivery instructions. |

### 7.4 Exact entity ownership by source system

| Source technology and source system | Exact PoV entities | Agent use |
|---|---|---|
| Azure SQL Database — CRM | `CUSTOMER_ACCOUNT`, `CUSTOMER_CONTACT` | customer scope and approved contact. |
| Azure SQL Database — OMS | `SALES_ORDER`, `ORDER_LINE`, `DELIVERY_COMMITMENT` | load demand and promised delivery window. |
| Autonomous AI Database TP — TMS | `SHIPMENT`, `LOAD`, `STOP`, `TRIP`, `ROUTE_PLAN` | current plan, stops and proposed route comparison. |
| Autonomous AI Database TP — WMS | `INVENTORY_AVAILABILITY`, `OUTBOUND_SHIPMENT` | release/availability confirmation for the selected load. |
| Autonomous AI Database TP — Network/GIS/facility | `HUB`, `LOCATION`, `LANE` | stop/hub feasibility and route constraints. |
| MongoDB — telematics/IoT/driver/TMS execution | `VEHICLE_POSITION`, `TRIP_EVENT`, `DRIVER_STATUS`, `IOT_TELEMETRY_EVENT` | real-time progress, deviation and driver/vehicle evidence. |
| Databricks — analytics | `TRIP_FACT`, `COST_KPI_FACT`, `DEMAND_FORECAST`, `ETA_RISK_FEATURE` | historical baseline, cost rationale, risk score and forecast context. |
| Unstructured documents | `CONTRACT`, `SLA_POLICY`, `DELIVERY_INSTRUCTION`, `SOP` | approved terms, customer instructions and recovery guidance. |

**Key data rules:** global business keys link distributed records without creating a duplicate master in ADB; reads carry source timestamp, freshness, lineage and quality status; every recommendation stores references to its source evidence and constraints; source writes occur through idempotent target-system APIs, while ADB records the decision/audit outcome.

### 7.5 Analytical data and KPI model

Databricks is the analytical source for the PoV. ADB queries only the requested analytical slice on demand; it does not ingest analytical fact tables. The SPA shows a small baseline/risk panel beside the live trip context.

| Analytical subject | Primary measures | Use in agent and UI |
|---|---|---|
| Service performance | on-time pickup/delivery %, ETA accuracy, SLA breaches, late-stop count, delay minutes | prioritize exceptions; quantify customer impact and recovery benefit |
| Cost & profitability | cost per km, cost per stop, cost per shipment/unit, empty-mile cost, fuel/energy, toll, driver, carrier and SLA-penalty cost | costed route ranking, carrier selection and financial rationale |
| Asset & network efficiency | empty-mile %, vehicle utilization, load factor, dwell time, stops/tour, hub throughput, capacity imbalance | tour optimization and hub rebalance recommendations |
| Carrier & driver performance | tender acceptance, service score, damage/claim rate, HOS compliance, route adherence | eligibility, risk scoring and substitute-carrier selection |
| Forecast & prediction | demand forecast, capacity forecast, predicted ETA, disruption likelihood, confidence | proactive capacity positioning and early recovery planning |

The KPI layer must expose metric definition, reporting period, source timestamp and confidence to prevent an agent from presenting stale or incomparable measures as real-time fact.

## 8. Required data and integrations

| Source technology / system | On-demand retrieval | PoV data | Use |
|---|---|---|---|
| Azure SQL Database — CRM | parameterized query or CRM API by customer ID | customer account/contact | user data scope and notification recipient |
| Azure SQL Database — OMS | parameterized query or OMS API by order/load reference | sales order, line, delivery commitment | demand and SLA commitment |
| Autonomous AI Database TP — TMS | secured SQL view or narrow TMS API by shipment/load/trip | shipment, load, stop, trip, route plan | current plan and proposed recovery target |
| Autonomous AI Database TP — WMS | secured SQL view or WMS API by order/shipment | inventory availability, outbound shipment | confirm release feasibility |
| Autonomous AI Database TP — network/GIS | secured SQL view or GIS API by stop/lane | hub, location, lane | route and stop feasibility |
| MongoDB — telematics/IoT/driver/TMS execution | API or indexed query by vehicle/trip and time window | vehicle position, trip event, driver status, telemetry | live progress and disruption evidence |
| Databricks — analytics | SQL warehouse/API query by lane/trip/date | trip fact, cost KPI, forecast, ETA-risk feature | historical/risk/cost context |
| Unstructured document repository | authorized RAG retrieval by customer/order/lane | contract, SLA/policy, delivery instruction, SOP | approved terms and instructions |
| Routing/traffic/weather providers | provider API for the selected route/time | route quote, traffic incident, weather risk | alternative ETA, toll and risk calculation |

### 8.1 On-demand source access

ADB reads needed data at decision time; it does not stream, land or replicate operational records into a canonical store. For this PoV, the only business sources are Azure SQL Database (CRM/OMS), Autonomous AI Database TP (TMS/WMS/network), MongoDB (telematics/IoT/driver/TMS execution), Databricks (analytics) and authorized unstructured documents. External routing, traffic and weather APIs supplement, but do not master, logistics entities.

| Source technology / system | Required access control | On-demand pattern |
|---|---|---|
| Azure SQL Database — CRM/OMS | OCI IAM claim-derived customer/region predicates | parameterized query/API by customer and order key |
| Autonomous AI Database TP — TMS/WMS/network | Deep Data Security secured views | SQL view/API by shipment, load, trip, order or lane key |
| MongoDB — real-time execution | customer/region/trip filter in the API/query contract | indexed query/API by vehicle or trip and bounded time window |
| Databricks — analytics | approved SQL warehouse view and time/lane filter | query only the needed date, lane or trip slice |
| Unstructured documents | document metadata ACL plus Deep Data Security RAG policy | retrieve approved chunks by customer/order/lane/document type |

No OCI Streaming or Oracle GoldenGate data-ingestion pipeline is used for this design. ADB applies query timeout, source allowlist, cache policy, rate limit, response schema validation and freshness check at the federation/tool boundary. Each workflow displays the source timestamp and returns an explicit “insufficiently fresh” state when the required source cannot meet the decision SLA.

### 8.2 Federated PoV data estate and source ownership

The PoV uses source adapters and source-owned contracts rather than a copied canonical data model. Its ownership map exactly matches Section 7: Azure SQL Database holds CRM/OMS; Autonomous AI Database TP holds TMS/WMS/network; MongoDB holds real-time execution; Databricks holds analytics; and the document repository holds governed unstructured knowledge.

```mermaid
flowchart LR
  DBX[Databricks\nanalytics] --> F[On-demand adapters / contracts]
  AZ[Azure SQL\nCRM + OMS] --> F
  ATP[Autonomous AI DB TP\nTMS + WMS + network] --> F
  MONGO[MongoDB\ntelematics + driver + execution] --> F
  DOCS[Documents\ncontracts + policy + SOP] --> F
  F --> ADB[(Autonomous Database\non-demand federated query)]
  ADB --> V[Deep Sec secured views]
  V --> A[Select AI / Agent tools]
```

Query source systems only when a workflow needs their data. Use global business keys, source timestamps, freshness expectations, lineage pointers and quality status to combine results at query time. Agents read secured federated views by default; direct source queries are narrow tools with an owner, schema contract, allowlist, timeout and audit trail.

### 8.3 Deterministic agent data contracts with JSON Relational Duality Views

Every Select AI Agent tool uses a purpose-built, versioned JSON contract. Read tools obtain source-owned operational data through secured federated views or typed source APIs; JSON Relational Duality Views (or a validating stored procedure) are used for the ADB-resident, agent-owned business objects: `route_option_dv`, `recovery_decision_dv`, `notification_dv`, and `agent_audit_dv`. `trip_context_dv` and `load_assignment_dv` are assembled on demand from federated source data and are read-only contracts. Tools never accept arbitrary SQL or unconstrained JSON.

- Publish JSON Schema for every tool input/output and validate required fields, types, enums, tenant/customer/region scope, document revision and idempotency key before an action.
- Use duality-view DML annotations/privileges to allow only intended agent-state insert/update operations; write operational changes through target-system APIs, and keep pricing calculations, policy controls and reference data read-only to agent tools.
- Include a document version/ETag and optimistic-concurrency check so an agent cannot overwrite a dispatcher or another agent's newer plan.
- Deep Data Security applies to the underlying data and the duality view/vector retrieval, so the known JSON shape does not bypass customer or regional segregation.

Oracle documents JSON-Relational Duality Views as fully updatable JSON views over normalized relational data, allowing the same data to be accessed as relational rows or JSON documents. [Oracle JSON documentation](https://docs.oracle.com/en/database/oracle/oracle-database/26/nfcoa/json.html)

### 8.4 Unstructured data relevant to logistics

Unstructured content supplies business context that is absent from a TMS record. Process approved, classified documents into chunked content, metadata, embeddings and source pointers in Autonomous Database vector/RAG storage; keep the original document in its governed repository. Retrieve only authorized document chunks, never an unrestricted corpus.

| Content class | Examples | Agent value |
|---|---|---|
| Commercial obligations | customer contracts, rate cards, SLAs, terms and conditions, penalty clauses, carrier agreements, insurance certificates | validates service promise, recovery authority and charge/penalty exposure |
| Delivery instructions | site access rules, appointment procedures, receiving hours, dock maps, security requirements, equipment/temperature and dangerous-goods instructions | produces feasible stops and driver-ready instructions |
| Operating knowledge | dispatch SOPs, escalation matrix, exception playbooks, emergency procedures, carrier onboarding guides and training | grounds recovery and communications in approved practice |
| Execution evidence | proof of delivery, bills of lading, signed delivery notes, damage photos, driver notes and call summaries | resolves status, claims and exceptions with evidence |
| Customer & partner interaction | service cases, approved email threads, service bulletins, tender responses and partner advisories | detects commitments and informs coordinated recovery |
| Compliance & risk | permits, customs documents, product safety data sheets, regional restrictions and incident reports | prevents unsafe/non-compliant actions and supports escalation |

For the PoV, invoke only route and weather providers through narrow agent tools. Select either Google Maps Platform Routes API or OpenRouteService for route calculation, and use Open-Meteo for weather risk. Protect each provider behind an adapter, quota guard and fallback rule; production selection must review coverage, terms, limits, residency and SLA.

### 8.5 Named third-party API catalogue

Only this minimal set is invoked by Autonomous AI Database Serverless (ADB-S) tools and Select AI Agents. All calls flow through provider adapters; the React browser never holds provider credentials. The route providers are alternatives: configure one for the PoV, not both.

| API | What the agent can obtain | HLD requirement addressed | PoV limitation / not addressed |
|---|---|---|---|
| **[Google Maps Platform Routes API](https://developers.google.com/maps/documentation/routes/reference/rest)** — `Compute Routes` and, when needed, `Compute Route Matrix` | Route geometry, distance, duration, optional alternate routes, intermediate waypoints, traffic-aware travel time, toll information and an origin/destination travel-time matrix. | Best fit for route alternatives, traffic-aware ETA, multi-stop route evaluation, candidate assignment matrix and toll input to the deterministic cost calculation. | Does not optimize the complete fleet plan, validate TMS/WMS constraints, calculate contractual freight cost, or replace telematics-based actual-progress evidence. Quotas, commercial terms and coverage must be approved. |
| **[OpenRouteService Directions API](https://api.openrouteservice.org/)** — optionally Matrix API | Road-route geometry, distance, duration, alternative routes and origin/destination matrix calculations. | A lower-complexity alternative for route geometry, distance/duration, route alternatives and candidate assignment/multi-stop travel-time estimates. | In this PoV it is not used for traffic-aware ETA, live incident/closure data, toll pricing, fleet optimization or contractual cost. Use the documented limits to size the selected route cohort. |
| **[Open-Meteo Forecast API](https://open-meteo.com/en/docs)** | Location/corridor forecast variables such as precipitation, wind, temperature, visibility and weather codes, returned as time-series data. | Weather-risk detection and a weather constraint/rationale for route and ETA recommendations. | Does not calculate routes, provide live traffic/road closures, prove a trip's actual position, or make a safety-critical driving decision. |

Provider adapters normalize responses to `ROUTE_QUOTE` and `WEATHER_RISK` contracts, enforce quotas/circuit breakers, and preserve provider request IDs for audit. The PoV selects one route provider; a future production runbook can add a fallback after coverage and cost review. The Select AI Agent combines those inputs with TMS/WMS, MongoDB execution evidence, Databricks risk/cost context and document policy; no external API alone satisfies the full logistics use case.

## 9. AI-agent design

The PoV uses one **Control-Tower Operations Agent Team**, invoked only after a deterministic disruption-detection job creates an alert. Team members follow bounded, tool-augmented patterns: observe/retrieve trusted context, reason over deterministic results, invoke only typed tools, and return an explainable proposal. They do not freely execute operational actions. Private Agent Factory coordinates the team and provides human approval; the Operations Copilot is deliberately standalone and read-only.

| Component | Agentic AI pattern | Agent Team participation | Purpose, tools and authority |
|---|---|---|---|
| Disruption Detection Job | **Deterministic pull-and-check:** on a Private Agent Factory schedule or dispatcher refresh, retrieves a bounded MongoDB trip/vehicle/time-window slice and evaluates explicit ETA, dwell, deviation and weather thresholds. | **No — deterministic automation** | Reads `TRIP_EVENT`, `VEHICLE_POSITION`, `DRIVER_STATUS` and telemetry on demand—without streaming or replicating them into ADB. Creates a disruption alert with rule result and evidence only when a threshold is breached. |
| Control-Tower Coordinator | **Plan-and-delegate orchestration:** creates an exception plan, selects specialists, combines their evidence and closes the workflow. | **Yes — team coordinator** | Owns an exception from detection to closure; reads event/trip/load context and delegates work. Returns ranked plan/task state; never directly writes operations. |
| Load Assignment Agent | **Tool-augmented evaluate-and-rank:** retrieves eligibility and scores deterministic assignment candidates. | **Yes — specialist** | Matches loads to eligible vehicle/carrier capacity. Returns a recommendation and rationale; auto-tender is outside the PoV unless a future policy explicitly enables it. |
| Route & Tour Optimizer | **ReAct-style tool loop:** retrieves constraints, calls the selected route and weather tool, then compares deterministic route/cost outputs. | **Yes — specialist** | Produces 2–3 route alternatives with ETA, distance, cost and SLA impact. Recommends only; no PoV route writeback. |
| Recovery Planner | **Option-generation and critique:** composes feasible recovery scenarios, then checks their cost, SLA and policy trade-offs. | **Yes — specialist** | Compares reroute, resequence, split or substitute options. Returns recovery options; requires policy and dispatcher approval. |
| Capacity Rebalancer | **Forecast-informed scenario planning:** retrieves forecast/capacity facts and evaluates deterministic repositioning scenarios. | **Yes — optional specialist** | Identifies hub imbalance and proposes a rebalance plan. Dispatcher approval required; included only if the PoV cohort includes multiple hubs. |
| Communications Agent | **Grounded draft-and-confirm:** retrieves the approved decision and contact/instruction context, then drafts a role-specific update. | **Yes — specialist** | Drafts driver/customer/partner updates. It does not send messages in the PoV. |
| Policy & Approval Agent | **Guardrail / policy-gate pattern:** validates data scope, authority, risk and audit completeness before a human decision. | **Yes — mandatory control agent** | Returns allow, require-approval or deny; records the policy decision. It is deterministic where possible and does not plan routes. |
| Operations Copilot | **RAG-grounded read-only Q&A:** retrieves authorized views, document chunks and team summaries, then explains with links to evidence. | **No — standalone Select AI agent** | Powers the context-aware SPA chat for the selected trip, option or approval task; answers decision questions and may create a draft task. It never joins the execution loop or performs operational writes. |

```mermaid
sequenceDiagram
  participant C as Control-Tower Coordinator
  participant L as Load Assignment Agent
  participant R as Route & Tour Optimizer
  participant X as Recovery Planner
  participant B as Capacity Rebalancer
  participant P as Policy & Approval Agent
  participant N as Communications Agent
  participant O as Operations Copilot

  C->>C: Start after deterministic disruption job creates an alert
  C->>L: Request eligible assignment analysis
  C->>R: Request route and tour alternatives
  C->>X: Request recovery options
  C->>B: Request capacity scenario when required
  L-->>C: Return assignment rationale
  R-->>C: Return route cost ETA and SLA comparison
  X-->>C: Return recovery trade-offs
  B-->>C: Return optional rebalance proposal
  C->>P: Request scope risk and approval evaluation
  P-->>C: Return allow require approval or deny
  C->>N: Request draft only when a human decision is approved
  N-->>C: Return role-specific communication draft
  C-->>O: Publish authorized team summary for read-only explanation
```

The Operations Copilot is a standalone, read-only Select AI agent: it receives authorized summaries for explanation but never enters the approval or execution flow.

### Implementation approach

- Define federated, source-owned operational views and least-privilege database roles first. Configure Select AI profiles only against those governed views and approved source tools, never raw source tables or broad connections.
- When an agent needs data, it interacts through a small, typed tool—not direct SQL or an unconstrained API call. Use JSON Relational Duality Views for ADB-resident agent-state objects and governed read contracts, so each tool receives and returns a known, versioned, deterministic JSON document. Source-owned data remains on-demand through secured federated views or typed source APIs; the tool contract preserves the same deterministic JSON shape.
- Build Select AI Agent tools as typed operations: `get_trip_context`, `get_route_options`, `calculate_sla_impact`, `create_recovery_option`, `request_approval`, `apply_plan_change`, `send_notification`. Validate JSON Schema, scope, source freshness, revision and idempotency key; use distinct read and write credentials/grants.
- Enforce Deep Data Security on every agent tool invocation. OCI IAM user claims propagated to ADB determine the customer, region and role scope that the tool can retrieve through federated views, Duality Views and authorized RAG retrieval; a valid JSON contract never bypasses row, column, cell or masking policy.
- Assemble specialist agents into a Select AI Agent Team for database-grounded collaboration. Oracle documents agents, tools, tasks, and teams as the framework primitives; agent teams can be exposed through the database A2A server. [Select AI Agent concepts](https://docs.oracle.com/en/cloud/paas/autonomous-database/serverless/adbsb/select-ai-agents-concepts.html) [Oracle agent-team guide](https://docs.oracle.com/en-us/iaas/autonomous-database-serverless/doc/create-select-ai-agent-teams.html)
- Use Private Agent Factory to compose the end-to-end workflow, manage approvals and reusable workflow components, and provide a controlled operations surface that complements in-database Select AI Agents. Oracle describes Private Agent Factory as a no-code platform for building and deploying intelligent agents and workflows. [Oracle Private Agent Factory](https://docs.oracle.com/en/database/oracle/agent-factory/)
- Begin with deterministic optimization/rules for feasibility and scoring. LLM agents explain, select tools, synthesize options and communicate; they do not invent operational facts or bypass constraints.

## 10. Human experience and SPA mockup

Dispatchers use a single operational screen rather than a chatbot-only experience. The map and queue make risk visible; each recommendation shows its source evidence, impacted stops, predicted KPI effect, policy status, and a clear approve/reject/modify action. A persistent Operations Copilot chat opens with the selected trip, route option or approval task as context, so a dispatcher can ask decision-specific questions without re-entering identifiers. It explains evidence, cost/SLA trade-offs, policy status and applicable delivery instructions, and links each answer back to the authorized source record or document chunk. Drivers receive only actionable instructions; customers receive approved ETA/status changes according to preferences. Supervisors manage policies, authority thresholds, provider quotas, and agent performance.

![FleetFlow control-tower SPA concept](hld-assets/fleetflow-control-tower-mockup-v2.png)

**Primary SPA modules:**

- **Control Tower:** live fleet map, KPI tiles, disruptions, ETA confidence, and priority queue.
- **Dispatch Workbench:** unassigned loads, ranked assignments, multi-stop tour builder, alternative comparison, bulk actions.
- **Trip Detail:** timeline, map, route/telemetry overlays, stop commitments, recovery alternatives, decision/audit history.
- **Hub Capacity:** inbound/outbound demand, available assets, shortage forecast and rebalance proposals.
- **Operations Copilot chat:** a context-aware, read-only chat panel on Control Tower, Dispatch Workbench and Trip Detail. It supports questions such as “Why was this option ranked first?”, “What changes if I choose Option B?”, “Which source is stale?” and “What SLA or delivery instruction applies?” Answers are grounded in Deep Data Security-authorized views/RAG chunks, cite their evidence, and may create a draft task but cannot approve, write or send.
- **Governance Console:** policy thresholds, approval queues, agent/tool traces, prompt and model version, API health/quota.

## 11. Governance, security and reliability

- **OCI IAM authentication and OAuth propagation:** register the React SPA/BFF and ADB with OCI IAM. The user authenticates through OCI IAM using OAuth 2.0 Authorization Code with PKCE; the BFF validates the access token and propagates the user OAuth/JWT security context to ADB for every Select AI, Select AI Agent and Private Agent Factory operation. OCI IAM group membership and scoped custom claims are mapped to ADB data roles. [OCI IAM application-mediated ADB access](https://docs.oracle.com/en/database/oracle/oracle-database/26/ddscg/configure-oci-iam-application-mediated-access.html)
- **Deep Data Security on every agent call:** Deep Data Security evaluates declarative policy at query time for every AI agent acting on behalf of a user; it applies row, column and cell access plus dynamic masking before data reaches the agent. This applies to relational data, JSON Relational Duality Views, JSON and vector/RAG retrieval. It is the primary authorization control, not a prompt instruction. [Oracle Deep Data Security guide](https://docs.oracle.com/en/database/oracle/oracle-database/26/ddscg/what-is-oracle-deep-data-security.html)
- **Customer and regional data segregation:** map OCI IAM claims such as `customer_scope`, `region_scope`, `operating_company`, `role` and `approval_limit` to Deep Data Security policies. A user responsible for Customer A sees only Customer A's loads, contracts, telemetry and RAG chunks; a regional dispatcher sees only their assigned hubs/lanes; supervisors may receive union scopes only through a governed group. The same policies filter Select AI answers, agent tools, duality-view documents and vector retrieval, preventing cross-customer or cross-region inference.
- **Protection domains and least privilege:** bind every application/agent identity to a protection domain with only its required roles. Separate read/retrieve, recommendation, approval and write tool identities; do not use a shared database superuser. Oracle documents this model as a lightweight sandbox scoped to roles for each SQL execution. [Why Deep Data Security](https://docs.oracle.com/en/database/oracle/oracle-database/26/ddscg/why-choose-oracle-deep-data-security.html)
- **Policy-as-code:** version data grants and policies in CI/CD. Test representative user/agent combinations for cross-customer exposure, sensitive-field masking, document-chunk retrieval and privileged action elevation. Audit policy version, end-user identity, agent identity, claims and query correlation ID with each tool call.
- Keep API secrets in a managed vault; never expose them to the browser or prompt context.
- Apply tool allowlists, typed schemas, idempotency keys, spend/rate limits, and per-action policy checks. Separate recommendation, approval, and execution roles.
- Use read-only retrieval for agent reasoning by default. Every write action must reference a recommendation ID, approval/policy decision, user/agent identity, and correlation ID.
- Redact/minimize personal and commercial data in prompt context. Define retention and deletion policies for telemetry, agent traces, and communications.
- Monitor freshness, GPS coverage, ETA accuracy, API errors, agent completion rate, override/rejection rate, costs, and unfair or unstable assignment patterns.
- Provide fallback operation: if routing/AI is unavailable, retain last known plan, use deterministic rules, alert dispatch, and prevent automated external writes.

## 11.1 Costed route and recovery decisions

Every route, assignment and recovery option must return an auditable cost object rather than only an ETA. The Route & Tour Optimizer obtains route distance, duration, toll and traffic inputs from the routing provider, then a deterministic `calculate_route_cost` tool reads authorized rate cards and cost parameters from ADB. The agent ranks only options that pass hard constraints; it explains the trade-off rather than calculating prices in free text.

```mermaid
flowchart LR
  Q[Route quote] --> C[Cost calculator]
  R[Operating-cost inputs] --> C
  S[SLA-risk inputs] --> C
  C --> O[Costed option JSON]
  O --> P[Policy and approval]
```

| Cost component | Calculation basis | Required route-option output |
|---|---|---|
| Line-haul / carrier | contracted lane rate, vehicle class, minimum charge, carrier quote | `linehaul_cost`, rate-card/source ID |
| Distance and fuel/energy | route distance, vehicle consumption, fuel/energy index | `distance_cost`, `fuel_energy_cost` |
| Driver and operating time | traffic-aware duration, driver wage, HOS, overtime/dwell rules | `driver_cost`, `dwell_cost` |
| Tolls and road charges | routing-provider toll estimate / applicable road rules | `toll_cost` |
| Hub, handling and repositioning | stops, handling fee, empty-mile/rebalance distance | `handling_cost`, `reposition_cost` |
| Service-risk exposure | SLA deadline, contract penalty/credit terms, customer priority | `sla_risk_cost` and confidence |

The option JSON includes `total_cost`, `incremental_cost_vs_current_plan`, `cost_per_stop`, `cost_per_unit`, ETA/SLA impact, data freshness, assumptions and a concise rationale such as: “Option B costs €86 more because of tolls and 24 additional km, but avoids an estimated €500 SLA penalty and returns the trip to the promised delivery window.” The UI compares this cost object side by side, and policy can require approval above an incremental-cost, penalty-risk or authority threshold.

## 12. Delivery roadmap

| Phase | Outcome |
|---|---|
| 0 — Foundation | Source-ownership map, federated query contracts, source freshness baseline, security roles, mock external adapters, KPI definitions. |
| 1 — Visibility | React control tower, on-demand trip/telemetry access, ETA/risk rules, and Operations Copilot chat with context-aware, read-only explanations. |
| 2 — Assisted action | Load assignment and reroute recommendations, approvals, notifications, complete audit trail. |
| 3 — Controlled autonomy | Policy-bounded auto-reroute/notification, capacity rebalance recommendations, carrier substitutions. |
| 4 — Scale & optimize | Forecasting, multi-hub optimization, A/B evaluation, provider redundancy, continuous policy/model tuning. |

## 13. Acceptance criteria

- A dispatcher can see a trip disruption, its evidence and SLA impact within the defined event-to-screen latency target.
- The system produces at least two feasible recovery options where alternatives exist, with cost, ETA and affected-stop comparison.
- The policy engine correctly blocks unapproved high-impact actions and records all allowed actions.
- A selected plan updates the operational data store, creates an auditable decision record, and sends role-specific notifications exactly once.
- The Operations Copilot chat answers a decision-specific question for the selected trip, option or approval task using only authorized views/knowledge, and shows cited operational records or a clear “insufficient data” response.
- KPI dashboard measures baseline vs. outcome for on-time delivery, cost/stop, empty miles, response time and human overrides.
