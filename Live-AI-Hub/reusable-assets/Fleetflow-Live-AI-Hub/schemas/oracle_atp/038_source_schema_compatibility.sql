-- Schema compatibility objects from LOGISTICSDB FLEETFLOWUSER. No source DB connection is required at deploy time.
-- External lookup functions retain their source signatures; they return UNAVAILABLE until target integrations are configured.
CREATE TABLE IF NOT EXISTS fsi_runtime_config (
  config_key VARCHAR2(128 BYTE) PRIMARY KEY,
  config_value CLOB,
  updated_at TIMESTAMP(6) DEFAULT SYSTIMESTAMP NOT NULL
);

-- Match the source schema's nullable column; no existing data is changed.
DECLARE
  l_nullable USER_TAB_COLUMNS.NULLABLE%TYPE;
BEGIN
  SELECT nullable INTO l_nullable FROM user_tab_columns
   WHERE table_name = 'FF_AI_AGENT_REVIEW_CONTEXT' AND column_name = 'CREATED_BY_USERNAME';
  IF l_nullable = 'N' THEN
    EXECUTE IMMEDIATE 'ALTER TABLE ff_ai_agent_review_context MODIFY (created_by_username NULL)';
  END IF;
END;
/

CREATE OR REPLACE FUNCTION ff_trip_summary_embed(p_markdown IN CLOB)
RETURN VECTOR AUTHID DEFINER
IS
  l_credential VARCHAR2(128);
  l_url VARCHAR2(512);
  l_model VARCHAR2(256);
  l_options JSON_OBJECT_T := JSON_OBJECT_T();
BEGIN
  IF p_markdown IS NULL THEN RETURN NULL; END IF;
  SELECT credential_name, provider_url, embedding_model
    INTO l_credential, l_url, l_model
    FROM ff_trip_summary_vector_config WHERE config_key = 'ACTIVE';
  l_options.put('provider', 'ocigenai');
  l_options.put('credential_name', l_credential);
  l_options.put('url', l_url);
  l_options.put('model', l_model);
  RETURN dbms_vector.utl_to_embedding(
    TO_CLOB(dbms_lob.substr(p_markdown, 4000, 1)), JSON(l_options.to_string));
END;
/

CREATE OR REPLACE function fleetflow_azure_customer_lookup (
  p_customer_name in varchar2
) return clob
authid definer
as
  l_customer_name varchar2(240 char) := trim(p_customer_name);
  l_records clob;
  l_result clob;
begin
  if l_customer_name is null or length(l_customer_name) > 240 or regexp_like(l_customer_name, '[[:cntrl:]]') then
    raise_application_error(-20211, 'A customer name of at most 240 printable characters is required.');
  end if;

  /*
    This fixed statement is equivalent to:
      SELECT * FROM customer_account@AZURE_SQL_LINK WHERE "name" = :customer_name
    The ADMIN view owns the private database link and grants FLEETFLOWUSER
    only the required read-only projection. Dynamic SQL avoids an Oracle
    compiler limitation with the remote Azure column named NAME; the value is
    always passed as a bind variable.
  */
  begin
    execute immediate q'[
      select json_arrayagg(json_object(
             'customerId' value "customer_id",
             'name' value "name",
             'regionCode' value "region_code",
             'status' value "status",
             'createdAt' value to_char("created_at")
               returning clob) returning clob)
        from admin.fleetflow_customer_account_v
       where lower(trim("name")) = lower(trim(:customer_name))
    ]' into l_records using l_customer_name;
  exception
    when others then
      select json_object(
               'status' value 'UNAVAILABLE',
               'source' value 'Azure SQL via AZURE_SQL_LINK',
               'customerName' value l_customer_name,
               'message' value 'Azure SQL customer lookup is unavailable.'
               returning clob)
        into l_result
        from dual;
      return l_result;
  end;

  if l_records is null then
    select json_object(
             'status' value 'NOT_FOUND',
             'source' value 'Azure SQL via AZURE_SQL_LINK',
             'customerName' value l_customer_name,
             'message' value 'Customer not found.'
             returning clob)
      into l_result
      from dual;
    return l_result;
  end if;

  select json_object(
           'status' value 'FOUND',
           'source' value 'Azure SQL via AZURE_SQL_LINK',
           'customerName' value l_customer_name,
           'records' value l_records format json
           returning clob)
    into l_result
    from dual;
  return l_result;
end;

/

CREATE OR REPLACE function fleetflow_databricks_trip_lookup (
  p_trip_or_lane_id in varchar2
) return clob
authid definer
as
  l_trip_or_lane_id varchar2(500 char) := trim(p_trip_or_lane_id);
  l_records clob;
  l_result clob;
begin
  if l_trip_or_lane_id is null or length(l_trip_or_lane_id) > 500 or regexp_like(l_trip_or_lane_id, '[[:cntrl:]]') then
    raise_application_error(-20221, 'A trip or lane ID of at most 500 printable characters is required.');
  end if;

  /*
    Fixed, read-only equivalent of:
      SELECT *
      FROM logi_gold.ETA_RISK_FEATURE@DBX_ICEBERG_CATALOG_JC
      WHERE trip_or_lane_id = :trip_or_lane_id
    JSON_OBJECT(*) preserves every column exposed by the Iceberg table. The
    input is always a bind variable and cannot change the source query.
  */
  begin
    execute immediate q'[
      select json_arrayagg(json_object(*) returning clob)
        from logi_gold.ETA_RISK_FEATURE@dbx_iceberg_catalog_jc
       where trip_or_lane_id = :trip_or_lane_id
    ]' into l_records using l_trip_or_lane_id;
  exception
    when others then
      select json_object(
               'status' value 'UNAVAILABLE',
               'source' value 'Databricks Unity Catalog Iceberg via DBX_ICEBERG_CATALOG_JC',
               'tripOrLaneId' value l_trip_or_lane_id,
               'message' value 'Databricks trip lookup is unavailable.'
               returning clob)
        into l_result
        from dual;
      return l_result;
  end;

  if l_records is null then
    select json_object(
             'status' value 'NOT_FOUND',
             'source' value 'Databricks Unity Catalog Iceberg via DBX_ICEBERG_CATALOG_JC',
             'tripOrLaneId' value l_trip_or_lane_id,
             'message' value 'Trip not found.'
             returning clob)
      into l_result
      from dual;
    return l_result;
  end if;

  select json_object(
           'status' value 'FOUND',
           'source' value 'Databricks Unity Catalog Iceberg via DBX_ICEBERG_CATALOG_JC',
           'tripOrLaneId' value l_trip_or_lane_id,
           'records' value l_records format json
           returning clob)
    into l_result
    from dual;
  return l_result;
end;

/

CREATE OR REPLACE function fleetflow_mongodb_driver_status_by_name (
  p_driver_name in varchar2
) return clob
authid definer
as
  l_driver_name varchar2(240 char) := trim(p_driver_name);
  l_result clob;
begin
  if l_driver_name is null
     or length(l_driver_name) > 240
     or regexp_like(l_driver_name, '[[:cntrl:]]') then
    raise_application_error(-20231, 'A driver name of at most 240 printable characters is required.');
  end if;

  begin
    execute immediate q'[
      select json_object(
               'status' value 'FOUND',
               'source' value 'MongoDB Atlas via MONGODB_ATLAS_LINK_CO2',
               'driver_name' value payload_driver_name,
               'duty_status' value payload_duty_status,
               'compliance_status' value payload_compliance_status
               returning clob)
        from driver_statuses@mongodb_atlas_link_co2
       where lower(trim(payload_driver_name)) = lower(trim(:driver_name))
         and rownum = 1
    ]' into l_result using l_driver_name;
  exception
    when no_data_found then
      select json_object(
               'status' value 'NOT_FOUND',
               'source' value 'MongoDB Atlas via MONGODB_ATLAS_LINK_CO2',
               'driver_name' value l_driver_name,
               'message' value 'Driver status was not found.'
               returning clob)
        into l_result
        from dual;
      return l_result;
    when others then
      select json_object(
               'status' value 'UNAVAILABLE',
               'source' value 'MongoDB Atlas via MONGODB_ATLAS_LINK_CO2',
               'driver_name' value l_driver_name,
               'message' value 'MongoDB driver-status lookup is unavailable.'
               returning clob)
        into l_result
        from dual;
      return l_result;
  end;

  return l_result;
end;

/

DECLARE
  l_missing VARCHAR2(4000);
  l_nullable USER_TAB_COLUMNS.NULLABLE%TYPE;
BEGIN
  SELECT LISTAGG(required.column_value, ', ') WITHIN GROUP (ORDER BY required.column_value)
    INTO l_missing
    FROM TABLE(sys.odcivarchar2list(
      'FSI_RUNTIME_CONFIG', 'FF_TRIP_SUMMARY_EMBED', 'FLEETFLOW_AZURE_CUSTOMER_LOOKUP',
      'FLEETFLOW_DATABRICKS_TRIP_LOOKUP', 'FLEETFLOW_MONGODB_DRIVER_STATUS_BY_NAME'
    )) required
   WHERE NOT EXISTS (SELECT 1 FROM user_objects o
                      WHERE o.object_name = required.column_value AND o.status = 'VALID');
  IF l_missing IS NOT NULL THEN
    dbms_output.put_line('FLEETFLOW_COMPAT_MISSING ' || l_missing);
    raise_application_error(-20094, 'Source compatibility objects are missing or invalid.');
  END IF;
  SELECT nullable INTO l_nullable FROM user_tab_columns
   WHERE table_name = 'FF_AI_AGENT_REVIEW_CONTEXT' AND column_name = 'CREATED_BY_USERNAME';
  IF l_nullable <> 'Y' THEN raise_application_error(-20094, 'Source compatibility column does not match.'); END IF;
END;
/
