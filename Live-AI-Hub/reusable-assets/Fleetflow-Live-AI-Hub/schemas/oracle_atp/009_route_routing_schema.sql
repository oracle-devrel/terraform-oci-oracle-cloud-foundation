-- FleetFlow route-advisor reference data and persisted Cohere recommendations.
-- Run only as the FLEETFLOWUSER schema owner in Oracle Autonomous Database.

create table if not exists ff_route_customers (
  route_customer_id number generated always as identity primary key,
  customer_name varchar2(200 char) not null,
  operator_name varchar2(40 char) not null constraint ff_route_customers_operator_ck check (operator_name in ('operator1@mail.com', 'operator2@mail.com')),
  created_at timestamp with time zone default systimestamp not null,
  constraint ff_route_customers_name_uk unique (customer_name)
);

create table if not exists ff_route_drivers (
  route_driver_id number generated always as identity primary key,
  driver_name varchar2(200 char) not null,
  created_at timestamp with time zone default systimestamp not null,
  constraint ff_route_drivers_name_uk unique (driver_name)
);

create table if not exists ff_equipments (
  equipment_id number generated always as identity primary key,
  equipment_name varchar2(200 char) not null,
  time_sensitive char(1 char) not null check (time_sensitive in ('Y', 'N')),
  created_at timestamp with time zone default systimestamp not null,
  constraint ff_equipments_name_uk unique (equipment_name)
);

create table if not exists ff_trip_routing (
  trip_routing_id number generated always as identity primary key,
  trip_id varchar2(64 char) not null,
  source_location varchar2(200 char) not null,
  destination varchar2(200 char) not null,
  route_customer_id number not null references ff_route_customers(route_customer_id),
  customer_name varchar2(200 char) not null,
  operator_name varchar2(40 char) not null constraint ff_trip_routing_operator_ck check (operator_name in ('operator1@mail.com', 'operator2@mail.com')),
  route_driver_id number not null references ff_route_drivers(route_driver_id),
  driver_name varchar2(200 char) not null,
  equipment_id number not null references ff_equipments(equipment_id),
  equipment_name varchar2(200 char) not null,
  equipment_time_sensitive char(1 char) not null check (equipment_time_sensitive in ('Y', 'N')),
  equipment_quantity number(2) not null check (equipment_quantity between 1 and 10),
  shipment_at timestamp with time zone not null,
  ai_recommendation_md clob not null,
  selected_route varchar2(32 char) check (selected_route in ('PRIMARY', 'ALTERNATIVE 1', 'ALTERNATIVE 2')),
  approver_comments clob,
  approver_comment clob,
  trip_status varchar2(32 char) check (trip_status in ('PRIMARY', 'ALTERNATIVE 1', 'ALTERNATIVE 2')),
  approved_by varchar2(200 char),
  approved_at timestamp with time zone,
  dds_agent_id number,
  dds_agent_name varchar2(200 char),
  dds_agent_username varchar2(200 char),
  dds_agent_selected_at timestamp with time zone,
  status varchar2(32 char) default 'RECOMMENDED' not null constraint ff_trip_routing_status_ck check (status in ('NEW', 'RECOMMENDED', 'APPROVED', 'CONFIRMED', 'HOLD')),
  created_at timestamp with time zone default systimestamp not null,
  recommendation_updated_at timestamp with time zone default systimestamp not null,
  constraint ff_trip_routing_trip_uk unique (trip_id)
);

create index if not exists ff_trip_routing_status_ix on ff_trip_routing(status, shipment_at);
create index if not exists ff_trip_routing_operator_status_ix on ff_trip_routing(operator_name, status, shipment_at);

create table if not exists ff_trip_summary (
  trip_id varchar2(64 char) primary key references ff_trip_routing(trip_id) on delete cascade,
  trip_summary_markdown clob not null,
  trip_summary_llm clob,
  trip_summary_embedding vector(1024, float32),
  created_at timestamp with time zone default systimestamp not null,
  updated_at timestamp with time zone default systimestamp not null
);
