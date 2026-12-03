-- Road-route distance and driving duration using the ArcGIS Route /solve API.
--
-- Deploy as FLEETFLOWUSER after creating the FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED
-- DBMS_CLOUD credential.  The credential holds the ArcGIS API key and is sent
-- as an HTTP Bearer token; it is never included in the request body or result.

set define off verify off feedback on serveroutput on size unlimited
whenever sqlerror exit sql.sqlcode rollback

create or replace package fleetflow_arcgis_route authid definer as
  /**
   * Finds the road distance and travel time between exactly two WGS84 points.
   * Longitude is x and latitude is y, matching ArcGIS's `stops=x,y;x,y` format.
   *
   * p_distance_km       Road distance in kilometres.
   * p_duration_minutes  Drive time in minutes, using live traffic where available.
   */
  procedure get_route_metrics(
    p_from_longitude  in  number,
    p_from_latitude   in  number,
    p_to_longitude    in  number,
    p_to_latitude     in  number,
    p_distance_km     out number,
    p_duration_minutes out number
  );
end fleetflow_arcgis_route;
/
show errors

create or replace package body fleetflow_arcgis_route as
  c_route_solve_url constant varchar2(1000 char) :=
    'https://route-api.arcgis.com/arcgis/rest/services/World/Route/NAServer/Route_World/solve';
  c_credential_name constant varchar2(128 char) := 'FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED';

  procedure require_wgs84_point(
    p_longitude in number,
    p_latitude  in number,
    p_label     in varchar2
  ) is
  begin
    if p_longitude is null or p_latitude is null
       or p_longitude < -180 or p_longitude > 180
       or p_latitude < -90 or p_latitude > 90 then
      raise_application_error(-20120, p_label || ' must be a valid WGS84 longitude and latitude.');
    end if;
  end require_wgs84_point;

  function coordinate_text(p_value in number) return varchar2 is
  begin
    -- TM9 retains precision while the explicit numeric characters prevent a
    -- session locale from turning decimal points into commas in the REST body.
    return to_char(p_value, 'TM9', 'NLS_NUMERIC_CHARACTERS = ''.,''');
  end coordinate_text;

  procedure get_route_metrics(
    p_from_longitude  in  number,
    p_from_latitude   in  number,
    p_to_longitude    in  number,
    p_to_latitude     in  number,
    p_distance_km     out number,
    p_duration_minutes out number
  ) is
    l_credential_count number;
    l_payload          varchar2(32767 char);
    l_response         dbms_cloud_types.resp;
    l_status           pls_integer;
    l_response_text    clob;
  begin
    require_wgs84_point(p_from_longitude, p_from_latitude, 'Origin');
    require_wgs84_point(p_to_longitude, p_to_latitude, 'Destination');

    select count(*)
      into l_credential_count
      from user_credentials
     where credential_name = c_credential_name;
    if l_credential_count <> 1 then
      raise_application_error(-20121, 'ArcGIS routing is not configured. Create the FLEETFLOW_ARCGIS_ROUTE_METRICS_CRED credential first.');
    end if;

    -- POST fields follow the ArcGIS Route /solve direct-request contract.
    -- TravelTime selects the fastest route; Kilometers is accumulated as the
    -- route distance; startTime=now uses live traffic where it is available.
    l_payload := 'f=json'
      || '&stops=' || coordinate_text(p_from_longitude) || ',' || coordinate_text(p_from_latitude)
      || ';' || coordinate_text(p_to_longitude) || ',' || coordinate_text(p_to_latitude)
      || '&impedanceAttributeName=TravelTime'
      || '&accumulateAttributeNames=Kilometers'
      || '&startTime=now'
      || '&returnDirections=false'
      || '&returnRoutes=true'
      || '&outputLines=esriNAOutputLineNone';

    l_response := dbms_cloud.send_request(
      credential_name => c_credential_name,
      uri             => 'bearer://' || substr(c_route_solve_url, length('https://') + 1),
      method          => dbms_cloud.method_post,
      headers         => '{"Content-Type":"application/x-www-form-urlencoded"}',
      body            => to_blob(utl_raw.cast_to_raw(l_payload))
    );
    l_status := dbms_cloud.get_response_status_code(l_response);
    l_response_text := dbms_cloud.get_response_text(l_response);

    if l_status < 200 or l_status > 299 then
      raise_application_error(-20122, 'ArcGIS Route /solve returned HTTP status ' || l_status || '.');
    end if;
    if l_response_text is null or not json_exists(l_response_text, '$.routes.features[0].attributes') then
      raise_application_error(-20123, 'ArcGIS Route /solve did not return route metrics for the supplied points.');
    end if;

    p_distance_km := json_value(
      l_response_text,
      '$.routes.features[0].attributes.Total_Kilometers'
      returning number null on error
    );
    p_duration_minutes := json_value(
      l_response_text,
      '$.routes.features[0].attributes.Total_TravelTime'
      returning number null on error
    );
    if p_distance_km is null or p_duration_minutes is null then
      raise_application_error(-20124, 'ArcGIS Route /solve returned a route without distance or duration.');
    end if;
  exception
    when others then
      if sqlcode between -20124 and -20120 then raise; end if;
      raise_application_error(-20125, 'ArcGIS Route /solve call failed. ' || substr(sqlerrm, 1, 800));
  end get_route_metrics;
end fleetflow_arcgis_route;
/
show errors

-- Example:
-- declare
--   l_distance_km number;
--   l_duration_minutes number;
-- begin
--   fleetflow_arcgis_route.get_route_metrics(
--     p_from_longitude => 77.5946, p_from_latitude => 12.9716,
--     p_to_longitude => 80.2707, p_to_latitude => 13.0827,
--     p_distance_km => l_distance_km, p_duration_minutes => l_duration_minutes
--   );
--   dbms_output.put_line('Distance (km): ' || l_distance_km);
--   dbms_output.put_line('Duration (minutes): ' || l_duration_minutes);
-- end;
-- /
