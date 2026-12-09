-- Fleet Flow AI Agent for the AI Agent Review workflow.
--
-- Run as FLEETFLOWUSER. The deploy_fleetflow_ai_agent.mjs runner creates the
-- configured OCI credential when API signing is selected and populates runtime
-- settings first. OCI resource-principal authentication must be enabled by ADMIN
-- before selecting OCI$RESOURCE_PRINCIPAL.
-- The agent is deliberately read-only: route approval remains a dispatcher
-- action through the existing FleetFlow approval API.

set define off verify off feedback on serveroutput on size unlimited
whenever sqlerror exit sql.sqlcode rollback

declare
  l_schema varchar2(128) := sys_context('USERENV', 'CURRENT_SCHEMA');
  l_column_count number;
begin
  if upper(l_schema) <> 'FLEETFLOWUSER' then
    raise_application_error(-20090, 'Fleet Flow AI Agent must be deployed as FLEETFLOWUSER.');
  end if;

  begin
    execute immediate q'[
      create table ff_ai_agent_runtime_config (
        config_key varchar2(64 char) primary key,
        config_value varchar2(4000 char) not null,
        modified_at timestamp with time zone default systimestamp not null
      )
    ]';
  exception
    when others then
      if sqlcode <> -955 then raise; end if;
  end;

  begin
    execute immediate q'[
      create table ff_ai_agent_review_context (
        review_id varchar2(32 char) primary key,
        trip_id varchar2(64 char) not null,
        context_json clob not null,
        created_by_username varchar2(128 char) not null,
        created_at timestamp with time zone default systimestamp not null,
        constraint ff_ai_agent_review_json_ck check (context_json is json)
      )
    ]';
  exception
    when others then
      if sqlcode <> -955 then raise; end if;
  end;

  select count(*) into l_column_count
    from user_tab_columns
   where table_name = 'FF_AI_AGENT_REVIEW_CONTEXT'
     and column_name = 'CREATED_BY_USERNAME';
  if l_column_count = 0 then
    execute immediate 'alter table ff_ai_agent_review_context add (created_by_username varchar2(128 char))';
  end if;
end;
/

-- fleetflow-bootstrap: begin integration
declare
  l_region varchar2(4000);
  l_compartment varchar2(4000);
  l_model varchar2(4000);
  l_credential varchar2(4000);
  l_api_format varchar2(4000);
  l_provider_endpoint varchar2(4000);
  l_credential_count number;
begin
  select max(case when config_key = 'OCI_REGION' then config_value end),
         max(case when config_key = 'OCI_COMPARTMENT_ID' then config_value end),
         max(case when config_key = 'OCI_MODEL_NAME' then config_value end),
         max(case when config_key = 'OCI_CREDENTIAL_NAME' then config_value end),
         max(case when config_key = 'OCI_API_FORMAT' then config_value end),
         max(case when config_key = 'OCI_PROVIDER_ENDPOINT' then config_value end)
    into l_region, l_compartment, l_model, l_credential, l_api_format, l_provider_endpoint
    from ff_ai_agent_runtime_config
   where config_key in ('OCI_REGION', 'OCI_COMPARTMENT_ID', 'OCI_MODEL_NAME', 'OCI_CREDENTIAL_NAME', 'OCI_API_FORMAT', 'OCI_PROVIDER_ENDPOINT');

  if l_credential is null or l_api_format is null then
    raise_application_error(-20091, 'OCI credential and API-format settings must be configured before deploying the Fleet Flow AI Agent.');
  end if;
  if l_credential <> 'OCI$RESOURCE_PRINCIPAL' then
    select count(*) into l_credential_count
      from user_credentials
     where credential_name = l_credential;
    if l_credential_count <> 1 then
      raise_application_error(-20091, 'Configured Fleet Flow OCI credential is missing. Run deploy_fleetflow_ai_agent.mjs.');
    end if;
  end if;
  if l_region is null or l_compartment is null or l_model is null then
    raise_application_error(-20092, 'OCI region, compartment, and route-advisor model must be configured before deploying the Fleet Flow AI Agent.');
  end if;
end;
/

begin
  dbms_cloud_ai_agent.drop_team('FLEETFLOW_AI_AGENT_TEAM', true);
  dbms_cloud_ai_agent.drop_task('FLEETFLOW_ROUTE_REVIEW_TASK', true);
  dbms_cloud_ai_agent.drop_agent('FLEETFLOW_AI_AGENT', true);
  dbms_cloud_ai_agent.drop_tool('FLEETFLOW_TRIP_CONTEXT_TOOL', true);
  dbms_cloud_ai_agent.drop_tool('FLEETFLOW_LIVE_REVIEW_CONTEXT_TOOL', true);
  dbms_cloud_ai_agent.drop_tool('FLEETFLOW_APPROVAL_CONTEXT_TOOL', true);
  dbms_cloud_ai_agent.drop_tool('FLEETFLOW_AZURE_SUBSCRIPTION_TOOL', true);
  dbms_cloud_ai_agent.drop_tool('FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL', true);
  dbms_cloud_ai_agent.drop_tool('FLEETFLOW_MONGODB_DRIVER_STATUS_TOOL', true);
  dbms_cloud_ai.drop_profile(profile_name => 'FLEETFLOW_SELECT_AI_PROFILE', force => true);
end;
/
-- fleetflow-bootstrap: end integration

-- Every tool calls these guards before reading a trip or its derived evidence.
-- The predicate uses the customer's current assignment, deliberately ignoring
-- FF_TRIP_ROUTING.OPERATOR_NAME when historical attribution has diverged.
create or replace function fleetflow_agent_end_user_name
  return varchar2
authid definer
as
  l_username varchar2(128 char);
begin
  select lower(trim(cast(ora_end_user_context.username as varchar2(128 char))))
    into l_username
    from dual;
  if l_username is null then
    raise_application_error(-20110, 'An Oracle Deep Data Security end-user identity is required.');
  end if;
  return l_username;
end;
/
show errors

create or replace function fleetflow_agent_require_trip_access (
  p_trip_id in varchar2
) return number
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_username varchar2(128 char) := fleetflow_agent_end_user_name;
  l_route_customer_id number;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20111, 'A valid FleetFlow trip ID is required.');
  end if;
  select routing.route_customer_id
    into l_route_customer_id
    from ff_trip_routing routing
    join ff_route_customers customer
      on customer.route_customer_id = routing.route_customer_id
   where routing.trip_id = l_trip_id
     and lower(customer.operator_name) = l_username;
  return l_route_customer_id;
exception
  when no_data_found then
    raise_application_error(-20112, 'The requested FleetFlow trip is not assigned to the current end user.');
end;
/
show errors

create or replace function fleetflow_agent_require_review_access (
  p_review_id in varchar2
) return varchar2
authid definer
as
  l_review_id varchar2(32 char) := upper(trim(p_review_id));
  l_trip_id varchar2(64 char);
  l_route_customer_id number;
begin
  if l_review_id is null or not regexp_like(l_review_id, '^[A-F0-9]{32}$') then
    raise_application_error(-20113, 'A valid Fleet Flow AI review ID is required.');
  end if;
  select trip_id into l_trip_id
    from ff_ai_agent_review_context
   where review_id = l_review_id;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);
  return l_trip_id;
exception
  when no_data_found then
    raise_application_error(-20114, 'The requested Fleet Flow AI review is not available.');
end;
/
show errors

create or replace function fleetflow_agent_trip_context (
  p_trip_id in varchar2
) return clob
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_route_customer_id number;
  l_result clob;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20093, 'A valid FleetFlow trip ID is required.');
  end if;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);

  select json_object(
           'status' value 'FOUND',
           'tripId' value trip_id,
           'source' value source_location,
           'destination' value destination,
           'customerName' value customer_name,
           'driverName' value driver_name,
           'equipmentName' value equipment_name,
           'equipmentQuantity' value equipment_quantity,
           'shipmentAt' value to_char(shipment_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'selectedRoute' value selected_route,
           'approvalStatus' value status
           returning clob
         )
    into l_result
    from ff_trip_routing
   where trip_id = l_trip_id;

  return l_result;
exception
  when no_data_found then
    select json_object(
             'status' value 'NOT_FOUND',
             'tripId' value l_trip_id,
             'message' value 'No Oracle Trip Routing row matches this trip ID.'
             returning clob
           )
      into l_result
      from dual;
    return l_result;
end;
/
show errors

create or replace function fleetflow_agent_live_review_context (
  p_review_id in varchar2
) return clob
authid definer
as
  l_review_id varchar2(32 char) := upper(trim(p_review_id));
  l_trip_id varchar2(64 char);
  l_result clob;
begin
  if l_review_id is null or not regexp_like(l_review_id, '^[A-F0-9]{32}$') then
    raise_application_error(-20094, 'A valid Fleet Flow AI review ID is required.');
  end if;
  l_trip_id := fleetflow_agent_require_review_access(l_review_id);

  select context_json into l_result
    from ff_ai_agent_review_context
   where review_id = l_review_id
     and trip_id = l_trip_id;
  return l_result;
exception
  when no_data_found then
    select json_object(
             'status' value 'NOT_FOUND',
             'reviewId' value l_review_id,
             'message' value 'The live evidence snapshot is not available.'
             returning clob
           )
      into l_result
      from dual;
    return l_result;
end;
/
show errors

create or replace function fleetflow_agent_approval_context (
  p_trip_id in varchar2
) return clob
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_route_customer_id number;
  l_result clob;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20095, 'A valid FleetFlow trip ID is required.');
  end if;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);

  select json_object(
           'tripId' value trip_id,
           'routeApprovalStatus' value status,
           'selectedRoute' value selected_route,
           'approverComments' value approver_comments,
           'approvedBy' value approved_by,
           'approvedAt' value case when approved_at is not null then to_char(approved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end
           returning clob
         )
    into l_result
    from ff_trip_routing
   where trip_id = l_trip_id;
  return l_result;
exception
  when no_data_found then
    select json_object('status' value 'NOT_FOUND', 'tripId' value l_trip_id returning clob)
      into l_result
      from dual;
    return l_result;
end;
/
show errors

create or replace function fleetflow_agent_config_value (
  p_config_key in varchar2
) return varchar2
authid definer
as
  l_value ff_ai_agent_runtime_config.config_value%type;
begin
  select config_value into l_value
    from ff_ai_agent_runtime_config
   where config_key = upper(trim(p_config_key));
  return l_value;
exception
  when no_data_found then return null;
end;
/
show errors

create or replace function fleetflow_agent_azure_subscription_context (
  p_trip_id in varchar2
) return clob
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_route_customer_id number;
  l_customer_name varchar2(240 char);
  l_accounts clob;
  l_result clob;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20099, 'A valid FleetFlow trip ID is required.');
  end if;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);

  select customer_name into l_customer_name from ff_trip_routing where trip_id = l_trip_id;
  execute immediate q'[
    select json_arrayagg(json_object(
             'customerId' value "customer_id",
             'customerName' value "name",
             'regionCode' value "region_code",
             'status' value "status"
             returning clob) returning clob)
      from admin.fleetflow_customer_account_v
     where lower(trim("name")) = lower(trim(:customer_name))
  ]' into l_accounts using l_customer_name;
  if l_accounts is null then l_accounts := '[]'; end if;

  select json_object(
           'status' value 'AVAILABLE',
           'source' value 'Azure SQL via AZURE_SQL_LINK',
           'tripId' value l_trip_id,
           'customerName' value l_customer_name,
           'accounts' value l_accounts format json
           returning clob)
    into l_result from dual;
  return l_result;
exception
  when no_data_found then
    select json_object('status' value 'NOT_FOUND', 'source' value 'Azure SQL via AZURE_SQL_LINK', 'tripId' value l_trip_id returning clob)
      into l_result from dual;
    return l_result;
  when others then
    -- Authorization and validation errors must never be disguised as an
    -- external-source outage. In particular, an absent or unauthorized DDS
    -- end-user context has to fail the tool invocation closed.
    if sqlcode between -20999 and -20000 then raise; end if;
    select json_object('status' value 'UNAVAILABLE', 'source' value 'Azure SQL via AZURE_SQL_LINK', 'message' value 'Azure SQL customer subscription lookup failed.' returning clob)
      into l_result from dual;
    return l_result;
end;
/
show errors

create or replace function fleetflow_agent_databricks_route_risk (
  p_trip_id in varchar2
) return clob
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_route_customer_id number;
  l_source varchar2(200 char);
  l_destination varchar2(200 char);
  l_lane varchar2(500 char);
  l_records clob;
  l_result clob;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20100, 'A valid FleetFlow trip ID is required.');
  end if;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);
  select source_location, destination into l_source, l_destination from ff_trip_routing where trip_id = l_trip_id;
  l_lane := l_source || ' -> ' || l_destination;

  /*
    Read route risk through the approved Oracle database link. This deliberately
    avoids the Databricks SQL Statement API, HTTP(S) egress, and a Databricks
    personal-access token in the AI-agent runtime configuration.
  */
  begin
    execute immediate q'[
      select json_arrayagg(json_object(*) returning clob)
        from logi_gold.eta_risk_feature@dbx_iceberg_catalog_jc
       where lower(trim(trip_or_lane_id)) = lower(trim(:trip_or_lane_id))
    ]' into l_records using l_lane;
  exception
    when others then
      select json_object(
               'status' value 'UNAVAILABLE',
               'source' value 'Databricks Unity Catalog Iceberg via DBX_ICEBERG_CATALOG_JC',
               'tripId' value l_trip_id,
               'lane' value l_lane,
               'message' value 'Databricks route-risk database-link lookup is unavailable.'
               returning clob)
        into l_result
        from dual;
      return l_result;
  end;

  if l_records is null then
    select json_object(
             'status' value 'NOT_FOUND',
             'source' value 'Databricks Unity Catalog Iceberg via DBX_ICEBERG_CATALOG_JC',
             'tripId' value l_trip_id,
             'lane' value l_lane,
             'message' value 'No Databricks route-risk record was found for this trip lane.'
             returning clob)
      into l_result
      from dual;
    return l_result;
  end if;

  select json_object(
           'status' value 'AVAILABLE',
           'source' value 'Databricks Unity Catalog Iceberg via DBX_ICEBERG_CATALOG_JC',
           'tripId' value l_trip_id,
           'lane' value l_lane,
           'records' value l_records format json
           returning clob)
    into l_result
    from dual;
  return l_result;
exception
  when no_data_found then
    select json_object('status' value 'NOT_FOUND', 'source' value 'Databricks Unity Catalog Iceberg via DBX_ICEBERG_CATALOG_JC', 'tripId' value l_trip_id returning clob) into l_result from dual;
    return l_result;
  when others then
    -- Preserve DDS authorization and input failures; only remote-source
    -- faults become an unavailable evidence result.
    if sqlcode between -20999 and -20000 then raise; end if;
    select json_object('status' value 'UNAVAILABLE', 'source' value 'Databricks Unity Catalog Iceberg via DBX_ICEBERG_CATALOG_JC', 'message' value 'Databricks route-risk database-link lookup failed.' returning clob) into l_result from dual;
    return l_result;
end;
/
show errors

create or replace function fleetflow_agent_mongodb_driver_status (
  p_trip_id in varchar2
) return clob
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_route_customer_id number;
  l_driver_name varchar2(240 char);
  l_endpoint varchar2(1000 char) := fleetflow_agent_config_value('MONGODB_DRIVER_API_ENDPOINT');
  l_credential varchar2(128 char) := fleetflow_agent_config_value('MONGODB_REST_CREDENTIAL');
  l_payload varchar2(32767 char);
  l_response dbms_cloud_types.resp;
  l_response_text clob;
  l_result clob;
  l_status number;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20101, 'A valid FleetFlow trip ID is required.');
  end if;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);
  select driver_name into l_driver_name from ff_trip_routing where trip_id = l_trip_id;
  if l_endpoint is null or l_credential is null then
    select json_object('status' value 'CONFIGURATION_REQUIRED', 'source' value 'MongoDB driver-status adapter', 'tripId' value l_trip_id, 'driverName' value l_driver_name, 'message' value 'Configure a read-only HTTPS MongoDB driver-status adapter and bearer credential for this Oracle agent.' returning clob) into l_result from dual;
    return l_result;
  end if;
  if not regexp_like(l_endpoint, '^https://[A-Za-z0-9./:_?=&-]+$') or not regexp_like(l_credential, '^[A-Za-z][A-Za-z0-9_$#]*$') then
    select json_object('status' value 'CONFIGURATION_REQUIRED', 'source' value 'MongoDB driver-status adapter', 'message' value 'The Oracle MongoDB agent configuration is invalid.' returning clob) into l_result from dual;
    return l_result;
  end if;
  select json_serialize(json_object('tripId' value l_trip_id, 'driverName' value l_driver_name returning clob) returning varchar2(32767)) into l_payload from dual;
  l_response := dbms_cloud.send_request(
    credential_name => l_credential,
    uri => 'bearer://' || substr(l_endpoint, 9),
    method => dbms_cloud.method_post,
    headers => '{"Content-Type":"application/json"}',
    body => to_blob(utl_raw.cast_to_raw(l_payload))
  );
  l_status := dbms_cloud.get_response_status_code(l_response);
  l_response_text := dbms_cloud.get_response_text(l_response);
  if l_status < 200 or l_status > 299 or not json_exists(l_response_text, '$') then
    select json_object('status' value 'UNAVAILABLE', 'source' value 'MongoDB driver-status adapter', 'tripId' value l_trip_id, 'driverName' value l_driver_name, 'message' value 'MongoDB driver-status adapter returned an unavailable response.' returning clob) into l_result from dual;
    return l_result;
  end if;
  select json_object('status' value 'AVAILABLE', 'source' value 'MongoDB driver-status adapter', 'tripId' value l_trip_id, 'driverName' value l_driver_name, 'response' value json_query(l_response_text, '$' returning clob) format json returning clob) into l_result from dual;
  return l_result;
exception
  when no_data_found then
    select json_object('status' value 'NOT_FOUND', 'source' value 'MongoDB driver-status adapter', 'tripId' value l_trip_id returning clob) into l_result from dual;
    return l_result;
  when others then
    -- Do not allow a missing/unauthorized end-user context to look like a
    -- benign MongoDB outage.
    if sqlcode between -20999 and -20000 then raise; end if;
    select json_object('status' value 'UNAVAILABLE', 'source' value 'MongoDB driver-status adapter', 'message' value 'MongoDB driver-status lookup failed.' returning clob) into l_result from dual;
    return l_result;
end;
/
show errors

-- Retention is service maintenance, not part of a user-initiated review.
-- Do not grant this procedure to DDS end users; run it as FLEETFLOWUSER from
-- a scheduled maintenance job after the review-context retention period.
create or replace procedure fleetflow_agent_purge_expired_review_context
authid definer
as
begin
  delete from ff_ai_agent_review_context
   where created_at < systimestamp - interval '1' day;
  commit;
end;
/
show errors

create or replace function fleetflow_agent_run_review (
  p_trip_id in varchar2,
  p_live_context in clob
) return clob
authid definer
as
  pragma autonomous_transaction;
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_review_id varchar2(32 char) := rawtohex(sys_guid());
  l_answer clob;
  l_result clob;
  l_route_customer_id number;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20096, 'A valid FleetFlow trip ID is required.');
  end if;
  if p_live_context is null or dbms_lob.getlength(p_live_context) > 60000 or not json_exists(p_live_context, '$') then
    raise_application_error(-20097, 'Live review evidence must be a JSON document of at most 60000 characters.');
  end if;

  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);

  insert into ff_ai_agent_review_context (review_id, trip_id, context_json, created_by_username)
  values (l_review_id, l_trip_id, p_live_context, fleetflow_agent_end_user_name);
  commit;

  dbms_cloud_ai_agent.set_team('FLEETFLOW_AI_AGENT_TEAM');
  l_answer := dbms_cloud_ai_agent.run_team(
    team_name => 'FLEETFLOW_AI_AGENT_TEAM',
    user_prompt => 'Review FleetFlow trip ID ' || l_trip_id || ' using live evidence snapshot ' || l_review_id || '. Follow the required review format and do not approve the route.'
  );

  select json_object(
           'status' value 'COMPLETED',
           'reviewId' value l_review_id,
           'tripId' value l_trip_id,
           'agentReview' value l_answer
           returning clob
         )
    into l_result
    from dual;
  return l_result;
exception
  when others then
    rollback;
    raise;
end;
/
show errors

-- fleetflow-bootstrap: begin integration
declare
  l_attributes json_object_t := json_object_t();
  l_objects json_array_t := json_array_t();
  l_region varchar2(4000);
  l_compartment varchar2(4000);
  l_model varchar2(4000);
  l_credential varchar2(4000);
  l_api_format varchar2(4000);
  l_provider_endpoint varchar2(4000);
begin
  select max(case when config_key = 'OCI_REGION' then config_value end),
         max(case when config_key = 'OCI_COMPARTMENT_ID' then config_value end),
         max(case when config_key = 'OCI_MODEL_NAME' then config_value end),
         max(case when config_key = 'OCI_CREDENTIAL_NAME' then config_value end),
         max(case when config_key = 'OCI_API_FORMAT' then config_value end),
         max(case when config_key = 'OCI_PROVIDER_ENDPOINT' then config_value end)
    into l_region, l_compartment, l_model, l_credential, l_api_format, l_provider_endpoint
    from ff_ai_agent_runtime_config
   where config_key in ('OCI_REGION', 'OCI_COMPARTMENT_ID', 'OCI_MODEL_NAME', 'OCI_CREDENTIAL_NAME', 'OCI_API_FORMAT', 'OCI_PROVIDER_ENDPOINT');

  l_objects.append(json_object_t('{"owner":"FLEETFLOWUSER","name":"FF_TRIP_ROUTING"}'));
  l_objects.append(json_object_t('{"owner":"FLEETFLOWUSER","name":"FF_AI_AGENT_REVIEW_CONTEXT"}'));
  l_attributes.put('provider', 'oci');
  l_attributes.put('region', l_region);
  l_attributes.put('credential_name', l_credential);
  l_attributes.put('model', l_model);
  -- OCI Select AI resolves the public Generative AI endpoint from REGION.
  -- Do not set PROVIDER_ENDPOINT here: that override is for private or
  -- OpenAI-compatible providers and causes the OCI chat URL to be treated as
  -- an invalid object path on this Autonomous Database version.
  if l_api_format <> 'DEFAULT' then
    l_attributes.put('oci_apiformat', l_api_format);
  end if;
  l_attributes.put('temperature', 0);
  l_attributes.put('max_tokens', 1800);
  l_attributes.put('object_list', l_objects);
  l_attributes.put('oci_compartment_id', l_compartment);

  dbms_cloud_ai.create_profile(
    profile_name => 'FLEETFLOW_SELECT_AI_PROFILE',
    attributes => l_attributes.to_clob
  );
end;
/

begin
  dbms_cloud_ai_agent.create_tool(
    tool_name => 'FLEETFLOW_TRIP_CONTEXT_TOOL',
    attributes => q'~{
      "instruction": "Read the authoritative Oracle Trip Routing record for one FleetFlow trip. Use this before making a recommendation. The tool is read-only.",
      "function": "fleetflow_agent_trip_context",
      "tool_inputs": [{"name":"p_trip_id","description":"FleetFlow Trip ID copied from the Dispatch Queue."}]
    }~',
    description => 'Read-only Oracle Trip Routing context for Fleet Flow AI Agent.'
  );

  dbms_cloud_ai_agent.create_tool(
    tool_name => 'FLEETFLOW_LIVE_REVIEW_CONTEXT_TOOL',
    attributes => q'~{
      "instruction": "Read the immutable live evidence snapshot prepared for this review. It contains the best route recommendation, Databricks route risk, Azure SQL customer subscription, MongoDB driver status, route comparison, selected route, shipping-item cost estimate, and approver comments. The tool is read-only.",
      "function": "fleetflow_agent_live_review_context",
      "tool_inputs": [{"name":"p_review_id","description":"32-character Fleet Flow AI review ID stated in the user prompt."}]
    }~',
    description => 'Read-only live multi-source evidence snapshot for Fleet Flow AI Agent.'
  );

  dbms_cloud_ai_agent.create_tool(
    tool_name => 'FLEETFLOW_APPROVAL_CONTEXT_TOOL',
    attributes => q'~{
      "instruction": "Read the current persisted Oracle approval state for one trip. This tool never changes the route or approval decision.",
      "function": "fleetflow_agent_approval_context",
      "tool_inputs": [{"name":"p_trip_id","description":"FleetFlow Trip ID copied from the Dispatch Queue."}]
    }~',
    description => 'Read-only persisted approval context for Fleet Flow AI Agent.'
  );

  dbms_cloud_ai_agent.create_tool(
    tool_name => 'FLEETFLOW_AZURE_SUBSCRIPTION_TOOL',
    attributes => q'~{
      "instruction": "Read the current customer subscription directly from Azure SQL through the approved Oracle database-link projection. The tool is read-only.",
      "function": "fleetflow_agent_azure_subscription_context",
      "tool_inputs": [{"name":"p_trip_id","description":"FleetFlow Trip ID copied from the Dispatch Queue."}]
    }~',
    description => 'Read-only Azure SQL customer subscription context through AZURE_SQL_LINK.'
  );

  dbms_cloud_ai_agent.create_tool(
    tool_name => 'FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL',
    attributes => q'~{
      "instruction": "Read route-risk evidence for the Oracle trip's source and destination through the approved Databricks Iceberg Oracle database link. The tool is read-only. If the source is unavailable or has no matching lane record, clearly report that state.",
      "function": "fleetflow_agent_databricks_route_risk",
      "tool_inputs": [{"name":"p_trip_id","description":"FleetFlow Trip ID copied from the Dispatch Queue."}]
    }~',
    description => 'Read-only Databricks route-risk context through DBX_ICEBERG_CATALOG_JC.'
  );

  dbms_cloud_ai_agent.create_tool(
    tool_name => 'FLEETFLOW_MONGODB_DRIVER_STATUS_TOOL',
    attributes => q'~{
      "instruction": "Read the latest duty, compliance, and availability evidence for the Oracle trip's driver through the configured read-only MongoDB HTTPS adapter. The tool is read-only. If the source is unavailable, clearly report that state.",
      "function": "fleetflow_agent_mongodb_driver_status",
      "tool_inputs": [{"name":"p_trip_id","description":"FleetFlow Trip ID copied from the Dispatch Queue."}]
    }~',
    description => 'Read-only MongoDB driver-status context through a configured HTTPS adapter.'
  );

  dbms_cloud_ai_agent.create_agent(
    agent_name => 'FLEETFLOW_AI_AGENT',
    attributes => q'~{
      "profile_name":"FLEETFLOW_SELECT_AI_PROFILE",
      "role":"You are Fleet Flow AI Agent, a grounded route-review assistant. Use only the supplied Oracle and live evidence. You never approve a route, write operational records, or replace a human dispatcher.",
      "enable_human_tool":false
    }~',
    description => 'Fleet Flow AI Agent: Oracle Select AI route review assistant.'
  );

  dbms_cloud_ai_agent.create_task(
    task_name => 'FLEETFLOW_ROUTE_REVIEW_TASK',
    attributes => q'~{
      "instruction":"Review the FleetFlow trip and evidence snapshot referenced in this request: {query} First call FLEETFLOW_TRIP_CONTEXT_TOOL with the trip ID. Then call FLEETFLOW_AZURE_SUBSCRIPTION_TOOL, FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL, FLEETFLOW_MONGODB_DRIVER_STATUS_TOOL, FLEETFLOW_LIVE_REVIEW_CONTEXT_TOOL with the review ID, and FLEETFLOW_APPROVAL_CONTEXT_TOOL with the trip ID. Use only facts returned by these tools. The live snapshot contains selectedRoute.routeId, routeAlternatives, and liveData for weather, customer subscription, route risk, and driver status. Treat selectedRoute.routeId as the route operator's proposed route, compare it against every routeAlternatives entry, and advise the best route ID using time, distance, barriers, weather, route risk, customer subscription constraints, and driver availability/compliance. Direct source tools take precedence over a matching snapshot; if a direct source is unavailable, use matching snapshot evidence only when its source and fetched time are present. Respond in concise Markdown with exactly these headings: BEST ROUTE RECOMMENDATION; ROUTE RISK - DATABRICKS; CUSTOMER SUBSCRIPTION - AZURE SQL; DRIVER STATUS RECOMMENDATION - MONGODB; ROUTE COMPARISON; SHIPPING ITEMS, FREIGHT, TAX AND OVERALL COST; SELECTED FOR APPROVAL; APPROVER COMMENTS; FLEET FLOW AI AGENT RECOMMENDATION. In FLEET FLOW AI AGENT RECOMMENDATION, begin with Recommended route ID: followed by the chosen route ID, state whether the operator's selectedRoute.routeId should be retained or changed, and cite only the live factors that determine the advice. In the shipping-cost heading, state the selected route kilometres, shipping items, quantity, approximate weight, estimated item cost, truck freight calculation, tax breakup, and overall cost. Preserve the estimate label and tax assumptions from the live evidence; if they are absent, state that they are unavailable instead of inventing values. State a high-risk route and its percentage when supplied. State subscription renewal when subscription status is suspended or expired. Clearly label unavailable evidence rather than inventing it. Never approve a route, modify any record, or claim that the route is approved; approval remains a human dispatcher action in FleetFlow.",
      "tools":["FLEETFLOW_TRIP_CONTEXT_TOOL","FLEETFLOW_AZURE_SUBSCRIPTION_TOOL","FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL","FLEETFLOW_MONGODB_DRIVER_STATUS_TOOL","FLEETFLOW_LIVE_REVIEW_CONTEXT_TOOL","FLEETFLOW_APPROVAL_CONTEXT_TOOL"],
      "enable_human_tool":false
    }~',
    description => 'Grounded, read-only FleetFlow route approval review.'
  );

  dbms_cloud_ai_agent.create_team(
    team_name => 'FLEETFLOW_AI_AGENT_TEAM',
    attributes => q'~{
      "agents":[{"name":"FLEETFLOW_AI_AGENT","task":"FLEETFLOW_ROUTE_REVIEW_TASK"}],
      "process":"sequential"
    }~',
    description => 'Fleet Flow AI Agent team for read-only AI Agent Review workflows.'
  );
end;
/
-- fleetflow-bootstrap: end integration

select profile_name, status from user_cloud_ai_profiles where profile_name = 'FLEETFLOW_SELECT_AI_PROFILE';
select tool_name, status from user_ai_agent_tools where tool_name in ('FLEETFLOW_TRIP_CONTEXT_TOOL', 'FLEETFLOW_AZURE_SUBSCRIPTION_TOOL', 'FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL', 'FLEETFLOW_MONGODB_DRIVER_STATUS_TOOL', 'FLEETFLOW_LIVE_REVIEW_CONTEXT_TOOL', 'FLEETFLOW_APPROVAL_CONTEXT_TOOL') order by tool_name;
select task_name, status from user_ai_agent_tasks where task_name = 'FLEETFLOW_ROUTE_REVIEW_TASK';
select agent_name, status from user_ai_agents where agent_name = 'FLEETFLOW_AI_AGENT';
select agent_team_name, status from user_ai_agent_teams where agent_team_name = 'FLEETFLOW_AI_AGENT_TEAM';
