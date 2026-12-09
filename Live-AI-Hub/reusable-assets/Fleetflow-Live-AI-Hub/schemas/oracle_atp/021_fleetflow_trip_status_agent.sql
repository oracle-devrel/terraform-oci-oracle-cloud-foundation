-- Tool-driven FleetFlow trip status AI Agent and test team.
-- Run as FLEETFLOWUSER. Runtime access is through AI Agent tools only.

set define off verify off feedback on serveroutput on size unlimited
whenever sqlerror exit sql.sqlcode rollback

-- fleetflow-bootstrap: begin integration
declare
  l_schema varchar2(128 char) := sys_context('USERENV', 'CURRENT_SCHEMA');
  l_count number;
begin
  if upper(l_schema) <> 'FLEETFLOWUSER' then
    raise_application_error(-20240, 'The FleetFlow Trip Status Agent must be deployed as FLEETFLOWUSER.');
  end if;

  select count(*) into l_count
    from user_cloud_ai_profiles
   where profile_name = 'FLEETFLOW_SELECT_AI_PROFILE'
     and status = 'ENABLED';
  if l_count <> 1 then
    raise_application_error(-20241, 'FLEETFLOW_SELECT_AI_PROFILE must be enabled before deploying the Trip Status Agent.');
  end if;

  select count(*) into l_count
    from user_ai_agent_tools
   where tool_name in (
     'FLEETFLOW_AZURE_SUBSCRIPTION_TOOL',
     'FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL',
     'FLEETFLOW_MONGODB_DRIVER_STATUS_BY_NAME_TOOL'
   )
     and status = 'ENABLED';
  if l_count <> 3 then
    raise_application_error(-20242, 'Azure, Databricks, and MongoDB driver-status AI tools must be enabled first.');
  end if;
end;
/

begin
  dbms_cloud_ai_agent.drop_team('FLEETFLOW_TRIP_STATUS_TEAM', true);
  dbms_cloud_ai_agent.drop_task('FLEETFLOW_TRIP_STATUS_TASK', true);
  dbms_cloud_ai_agent.drop_agent('FLEETFLOW_TRIP_STATUS_AGENT', true);
  dbms_cloud_ai_agent.drop_tool('FLEETFLOW_ARCGIS_ROUTE_TOOL', true);
  dbms_cloud_ai_agent.drop_tool('FLEETFLOW_TRIP_ROUTING_RECOMMENDATION_TOOL', true);
end;
/
-- fleetflow-bootstrap: end integration

create or replace function fleetflow_trip_routing_recommendation (
  p_trip_id in varchar2
) return clob
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_route_customer_id number;
  l_result clob;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20243, 'A valid FleetFlow trip ID is required.');
  end if;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);

  begin
    select json_object(
             'status' value 'FOUND',
             'source' value 'FLEETFLOWUSER.FF_TRIP_ROUTING',
             'trip_id' value trip_id,
             'customer_name' value customer_name,
             'driver_name' value driver_name,
             'ai_recommendation' value ai_recommendation_md
             returning clob)
      into l_result
      from ff_trip_routing
     where trip_id = l_trip_id;
  exception
    when no_data_found then
      select json_object(
               'status' value 'NOT_FOUND',
               'source' value 'FLEETFLOWUSER.FF_TRIP_ROUTING',
               'trip_id' value l_trip_id,
               'message' value 'FleetFlow trip was not found.'
               returning clob)
        into l_result
        from dual;
      return l_result;
    when others then
    -- A DDS identity, authorization, or input error is not an evidence
    -- outage. Propagate it so direct tool calls and team execution fail closed.
    if sqlcode between -20999 and -20000 then raise; end if;
      select json_object(
               'status' value 'UNAVAILABLE',
               'source' value 'FLEETFLOWUSER.FF_TRIP_ROUTING',
               'trip_id' value l_trip_id,
               'message' value 'FleetFlow trip recommendation lookup is unavailable.'
               returning clob)
        into l_result
        from dual;
      return l_result;
  end;

  return l_result;
end;
/
show errors

create or replace function fleetflow_trip_status_agent_run (
  p_trip_id in varchar2
) return clob
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_route_customer_id number;
  l_result clob;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20245, 'A valid FleetFlow trip ID is required.');
  end if;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);

  dbms_cloud_ai_agent.set_team('FLEETFLOW_TRIP_STATUS_TEAM');
  l_result := dbms_cloud_ai_agent.run_team(
    team_name => 'FLEETFLOW_TRIP_STATUS_TEAM',
    user_prompt => 'Return the Markdown FleetFlow Trip Status Report for trip ID ' || l_trip_id || '. Use live data from all listed AI tools only. Do not approve or modify any data.'
  );
  if l_result is null then
    raise_application_error(-20246, 'FleetFlow Trip Status Team returned an empty response.');
  end if;
  return l_result;
end;
/
show errors

create or replace function fleetflow_arcgis_route_recommendation (
  p_trip_id in varchar2
) return clob
authid definer
as
  l_trip_id varchar2(64 char) := trim(p_trip_id);
  l_route_customer_id number;
  l_source varchar2(500 char);
  l_destination varchar2(500 char);
  l_credential varchar2(128 char) := fleetflow_agent_config_value('ARCGIS_ROUTE_CREDENTIAL');
  l_payload varchar2(32767 char);
  l_response dbms_cloud_types.resp;
  l_response_text clob;
  l_result clob;
  l_status number;
  l_origin_longitude number;
  l_origin_latitude number;
  l_destination_longitude number;
  l_destination_latitude number;
  l_distance_km number;
  l_duration_minutes number;

  function form_value(p_value in varchar2) return varchar2 is
  begin
    return utl_url.escape(p_value, true, 'UTF-8');
  end;

  function coordinate_text(p_value in number) return varchar2 is
  begin
    return to_char(p_value, 'FM999999990D99999999', 'NLS_NUMERIC_CHARACTERS=''.,''');
  end;

  procedure geocode_location (
    p_location in varchar2,
    p_longitude out number,
    p_latitude out number
  ) is
  begin
    l_payload := 'f=json&singleLine=' || form_value(p_location) || '&maxLocations=1&outFields=Match_addr';
    l_response := dbms_cloud.send_request(
      credential_name => l_credential,
      uri => 'bearer://geocode-api.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates',
      method => dbms_cloud.method_post,
      headers => '{"Content-Type":"application/x-www-form-urlencoded"}',
      body => to_blob(utl_raw.cast_to_raw(l_payload))
    );
    l_status := dbms_cloud.get_response_status_code(l_response);
    l_response_text := dbms_cloud.get_response_text(l_response);
    if l_status < 200 or l_status > 299 or not json_exists(l_response_text, '$') then
      p_longitude := null;
      p_latitude := null;
      return;
    end if;
    select json_value(l_response_text, '$.candidates[0].location.x' returning number null on error),
           json_value(l_response_text, '$.candidates[0].location.y' returning number null on error)
      into p_longitude, p_latitude
      from dual;
  end;
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[A-Za-z0-9][A-Za-z0-9._:-]*$') then
    raise_application_error(-20250, 'A valid FleetFlow trip ID is required.');
  end if;
  l_route_customer_id := fleetflow_agent_require_trip_access(l_trip_id);

  select source_location, destination
    into l_source, l_destination
    from ff_trip_routing
   where trip_id = l_trip_id;

  if l_credential is null or not regexp_like(l_credential, '^[A-Za-z][A-Za-z0-9_$#]*$') then
    select json_object(
             'status' value 'CONFIGURATION_REQUIRED',
             'source' value 'ArcGIS Route service',
             'tripId' value l_trip_id,
             'origin' value l_source,
             'destination' value l_destination,
             'message' value 'Configure FLEETFLOW_ARCGIS_AGENT_TOKEN as a separate server-side ArcGIS Routing and Geocoding credential for this Oracle agent.'
             returning clob)
      into l_result
      from dual;
    return l_result;
  end if;

  geocode_location(l_source, l_origin_longitude, l_origin_latitude);
  geocode_location(l_destination, l_destination_longitude, l_destination_latitude);
  if l_origin_longitude is null or l_origin_latitude is null or l_destination_longitude is null or l_destination_latitude is null then
    select json_object(
             'status' value 'NOT_FOUND',
             'source' value 'ArcGIS Route service',
             'tripId' value l_trip_id,
             'origin' value l_source,
             'destination' value l_destination,
             'message' value 'ArcGIS could not geocode one or both saved FleetFlow locations.'
             returning clob)
      into l_result
      from dual;
    return l_result;
  end if;

  l_payload := 'f=json&stops=' || form_value(
    coordinate_text(l_origin_longitude) || ',' || coordinate_text(l_origin_latitude) || ';' ||
    coordinate_text(l_destination_longitude) || ',' || coordinate_text(l_destination_latitude)
  ) || '&impedanceAttributeName=TravelTime&returnDirections=false&returnStops=true';
  l_response := dbms_cloud.send_request(
    credential_name => l_credential,
    uri => 'bearer://route-api.arcgis.com/arcgis/rest/services/World/Route/NAServer/Route_World/solve',
    method => dbms_cloud.method_post,
    headers => '{"Content-Type":"application/x-www-form-urlencoded"}',
    body => to_blob(utl_raw.cast_to_raw(l_payload))
  );
  l_status := dbms_cloud.get_response_status_code(l_response);
  l_response_text := dbms_cloud.get_response_text(l_response);
  if l_status < 200 or l_status > 299 or not json_exists(l_response_text, '$.routes.features[0]') then
    select json_object(
             'status' value 'UNAVAILABLE',
             'source' value 'ArcGIS Route service',
             'tripId' value l_trip_id,
             'origin' value l_source,
             'destination' value l_destination,
             'message' value 'ArcGIS Route service returned an unavailable response.'
             returning clob)
      into l_result
      from dual;
    return l_result;
  end if;

  select coalesce(
           json_value(l_response_text, '$.routes.features[0].attributes.Total_Kilometers' returning number null on error),
           json_value(l_response_text, '$.routes.features[0].attributes.TotalKilometers' returning number null on error)
         ),
         coalesce(
           json_value(l_response_text, '$.routes.features[0].attributes.Total_TravelTime' returning number null on error),
           json_value(l_response_text, '$.routes.features[0].attributes.Total_Minutes' returning number null on error)
         )
    into l_distance_km, l_duration_minutes
    from dual;

  select json_object(
           'status' value 'AVAILABLE',
           'source' value 'ArcGIS Route service',
           'tripId' value l_trip_id,
           'origin' value l_source,
           'destination' value l_destination,
           'route' value json_object(
             'distanceKm' value l_distance_km,
             'durationMinutes' value l_duration_minutes,
             'routeType' value 'Fastest primary driving route returned by ArcGIS'
           )
           returning clob)
    into l_result
    from dual;
  return l_result;
exception
  when no_data_found then
    select json_object('status' value 'NOT_FOUND', 'source' value 'ArcGIS Route service', 'tripId' value l_trip_id, 'message' value 'FleetFlow trip was not found.' returning clob) into l_result from dual;
    return l_result;
  when others then
    -- Preserve application authorization/validation errors instead of
    -- returning a route-service outage to an unauthorized caller.
    if sqlcode between -20999 and -20000 then raise; end if;
    select json_object('status' value 'UNAVAILABLE', 'source' value 'ArcGIS Route service', 'tripId' value l_trip_id, 'message' value 'ArcGIS route lookup failed.' returning clob) into l_result from dual;
    return l_result;
end;
/
show errors

-- fleetflow-bootstrap: begin integration
begin
  dbms_cloud_ai_agent.create_tool(
    tool_name => 'FLEETFLOW_TRIP_ROUTING_RECOMMENDATION_TOOL',
    attributes => q'~{
      "instruction":"Read the authoritative FleetFlow trip-routing record for the supplied trip ID. Return the trip_id, customer_name, driver_name, and the ai_recommendation value from the FF_TRIP_ROUTING record. This tool is read-only. Do not derive or rewrite the recommendation.",
      "function":"fleetflow_trip_routing_recommendation",
      "tool_inputs":[{"name":"p_trip_id","description":"FleetFlow Trip ID copied from FLEETFLOWUSER.FF_TRIP_ROUTING."}]
    }~',
    description => 'Read-only Oracle FleetFlow trip routing and AI recommendation lookup.'
  );
end;
/

begin
  dbms_cloud_ai_agent.create_tool(
    tool_name => 'FLEETFLOW_ARCGIS_ROUTE_TOOL',
    attributes => q'~{
      "instruction":"Return the live ArcGIS primary driving route for the supplied FleetFlow trip ID. Read the saved source and destination, geocode both locations, then solve the route. This tool is read-only and returns only route evidence; it does not approve or modify a trip.",
      "function":"fleetflow_arcgis_route_recommendation",
      "tool_inputs":[{"name":"p_trip_id","description":"FleetFlow Trip ID copied from FLEETFLOWUSER.FF_TRIP_ROUTING."}]
    }~',
    description => 'Read-only ArcGIS geocoding and primary route evidence lookup.'
  );
end;
/

begin
  dbms_cloud_ai_agent.create_agent(
    agent_name => 'FLEETFLOW_TRIP_STATUS_AGENT',
    attributes => q'~{
      "profile_name":"FLEETFLOW_SELECT_AI_PROFILE",
      "role":"You are FleetFlow Trip Status Agent. You produce a grounded Markdown trip-status report using only the results returned by the listed AI tools. You never connect directly to a database, issue SQL, query a table, call an external source directly, approve a route, or modify data.",
      "enable_human_tool":false
    }~',
    description => 'Tool-driven FleetFlow trip status report agent.'
  );

  dbms_cloud_ai_agent.create_task(
    task_name => 'FLEETFLOW_TRIP_STATUS_TASK',
    attributes => q'~{
      "instruction":"The user prompt contains exactly one FleetFlow trip ID: {query}. Use AI tools only and do not establish a direct database connection or issue SQL. Every tool receives the same P_TRIP_ID and derives its customer, route, and driver lookup keys only after validating that trip's current customer assignment. First call FLEETFLOW_TRIP_ROUTING_RECOMMENDATION_TOOL. If the trip is not found or is unauthorized, return Markdown stating that it is unavailable and stop. Call FLEETFLOW_ARCGIS_ROUTE_TOOL, FLEETFLOW_AZURE_SUBSCRIPTION_TOOL, FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL, and FLEETFLOW_MONGODB_DRIVER_STATUS_BY_NAME_TOOL with the same P_TRIP_ID. Use only returned tool facts. Return Markdown only with exactly these headings: # FleetFlow Trip Status Report; ## Best route recommendation; ## Route risk - Databricks; ## Customer subscription - Azure SQL; ## Driver status recommendation - MongoDB. Under Best route recommendation, when ArcGIS route status is AVAILABLE, state that its primary fastest driving route is the best live route recommendation and include its origin, destination, distanceKm, and durationMinutes. ArcGIS returns one primary route only, not a comparison of alternatives; do not claim otherwise. If ai_recommendation from FLEETFLOWUSER.FF_TRIP_ROUTING is non-empty, reproduce it exactly as saved prior recommendation evidence. If ArcGIS is NOT_FOUND, UNAVAILABLE, or CONFIGURATION_REQUIRED, label that state and use the saved ai_recommendation exactly when it is non-empty; when both are unavailable, say that a route recommendation is unavailable. Under Route risk - Databricks, report the returned risk level, confidence, and source state. Under Customer subscription - Azure SQL, report the returned customer and subscription status. Under Driver status recommendation - MongoDB, report driver_name, duty_status, and compliance_status. Derive only this bounded recommendation: assign the driver only when duty_status is AVAILABLE and compliance_status is VALID; otherwise state that the driver should be reviewed before assignment. Clearly label NOT_FOUND, UNAVAILABLE, or CONFIGURATION_REQUIRED results. Never claim approval and never modify any record. Do not include JSON, HTML, SQL, tool traces, or extra headings.",
      "tools":["FLEETFLOW_TRIP_ROUTING_RECOMMENDATION_TOOL","FLEETFLOW_ARCGIS_ROUTE_TOOL","FLEETFLOW_AZURE_SUBSCRIPTION_TOOL","FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL","FLEETFLOW_MONGODB_DRIVER_STATUS_BY_NAME_TOOL"],
      "enable_human_tool":false
    }~',
    description => 'Sequential tool-driven FleetFlow trip status report task.'
  );

  dbms_cloud_ai_agent.create_team(
    team_name => 'FLEETFLOW_TRIP_STATUS_TEAM',
    attributes => q'~{
      "agents":[{"name":"FLEETFLOW_TRIP_STATUS_AGENT","task":"FLEETFLOW_TRIP_STATUS_TASK"}],
      "process":"sequential"
    }~',
    description => 'Test team for the tool-driven FleetFlow Trip Status Agent.'
  );
end;
/

select tool_name, status
  from user_ai_agent_tools
 where tool_name = 'FLEETFLOW_TRIP_ROUTING_RECOMMENDATION_TOOL';

select agent_name, status
  from user_ai_agents
 where agent_name = 'FLEETFLOW_TRIP_STATUS_AGENT';

select task_name, status
  from user_ai_agent_tasks
 where task_name = 'FLEETFLOW_TRIP_STATUS_TASK';

select agent_team_name, status
  from user_ai_agent_teams
 where agent_team_name = 'FLEETFLOW_TRIP_STATUS_TEAM';
-- fleetflow-bootstrap: end integration
