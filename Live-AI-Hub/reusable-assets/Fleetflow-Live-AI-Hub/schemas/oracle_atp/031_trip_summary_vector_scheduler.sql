-- Asynchronous semantic indexing for completed FleetFlow route reports.
-- Run as FLEETFLOWUSER after 015_trip_summary_vector_rag.sql.
-- The deployment runner supplies the OCI Vector credential and updates this
-- configuration for the current OCI region. Safe to rerun.

declare
  l_table_count number;
begin
  select count(*) into l_table_count
    from user_tables
   where table_name = 'FF_TRIP_SUMMARY_VECTOR_CONFIG';

  if l_table_count = 0 then
    execute immediate q'[
      create table ff_trip_summary_vector_config (
        config_key varchar2(30 char) primary key,
        credential_name varchar2(128 char) not null,
        provider_url varchar2(512 char) not null,
        embedding_model varchar2(256 char) not null,
        output_dimensions number(4) default 1024 not null,
        updated_at timestamp with time zone default systimestamp not null,
        constraint ff_trip_summary_vector_config_ck check (config_key = 'ACTIVE'),
        constraint ff_trip_summary_vector_dimensions_ck check (output_dimensions = 1024)
      )
    ]';
  end if;
end;
/

declare
  l_column_count number;
begin
  select count(*) into l_column_count
    from user_tab_columns
   where table_name = 'FF_TRIP_SUMMARY_VECTOR_CONFIG'
     and column_name = 'OUTPUT_DIMENSIONS';
  if l_column_count = 0 then
    execute immediate 'alter table ff_trip_summary_vector_config add (output_dimensions number(4) default 1024 not null)';
    execute immediate 'alter table ff_trip_summary_vector_config add constraint ff_trip_summary_vector_dimensions_ck check (output_dimensions = 1024)';
  end if;
end;
/

-- These defaults make a standard us-chicago-1 deployment self-documenting.
-- deploy_trip_summary_vector_scheduler.mjs replaces them with the configured
-- region and embedding model before the procedure is used.
merge into ff_trip_summary_vector_config target
using (
  select
    'ACTIVE' as config_key,
    'FLEETFLOW_VECTOR_OCI_CRED' as credential_name,
    'https://inference.generativeai.us-chicago-1.oci.oraclecloud.com/20231130/actions/embedText' as provider_url,
    'cohere.embed-english-v3.0' as embedding_model,
    1024 as output_dimensions
  from dual
) source
on (target.config_key = source.config_key)
when not matched then insert (config_key, credential_name, provider_url, embedding_model, output_dimensions)
values (source.config_key, source.credential_name, source.provider_url, source.embedding_model, source.output_dimensions);
/

create or replace procedure process_report_vector (
  p_trip_id in varchar2
) authid definer
is
  l_trip_id           varchar2(128 char) := trim(p_trip_id);
  l_text              varchar2(16000);
  l_routing_id        ff_trip_routing.trip_routing_id%type;
  l_report_revision   ff_trip_summary.updated_at%type;
  l_config_revision   ff_trip_summary_vector_config.updated_at%type;
  l_credential_name   varchar2(128 char);
  l_provider_url      varchar2(512 char);
  l_embedding_model   varchar2(256 char);
  l_output_dimensions number;
  l_parameters        varchar2(32767 char);
  l_parameters_json   json_object_t;
  l_embedding         vector;
  l_rows              pls_integer;
  procedure log_outcome(p_outcome varchar2) is
    l_event json_object_t := json_object_t();
  begin
    l_event.put('event', 'approval.vector_worker');
    if l_routing_id is not null then
      l_event.put('tripRoutingId', l_routing_id);
    end if;
    l_event.put('outcome', p_outcome);
    dbms_output.put_line(l_event.to_string);
  exception
    when others then null;
  end log_outcome;
begin
  if l_trip_id is null then
    raise_application_error(-20141, 'A trip ID is required for FleetFlow vector indexing.');
  end if;

  -- Snapshot the exact input and its revision. No database row is held
  -- locked while the model provider is generating the embedding.
  select dbms_lob.substr(summary.trip_summary_markdown, 4000, 1), summary.updated_at, routing.trip_routing_id
    into l_text, l_report_revision, l_routing_id
    from ff_trip_summary summary
    join ff_trip_routing routing on routing.trip_id = summary.trip_id
   where summary.trip_id = l_trip_id;

  if l_text is null then
    raise_application_error(-20142, 'FleetFlow cannot index an empty trip report.');
  end if;

  select credential_name, provider_url, embedding_model, output_dimensions, updated_at
    into l_credential_name, l_provider_url, l_embedding_model, l_output_dimensions, l_config_revision
    from ff_trip_summary_vector_config
   where config_key = 'ACTIVE';

  l_parameters_json := json_object_t();
  l_parameters_json.put('provider', 'ocigenai');
  l_parameters_json.put('credential_name', l_credential_name);
  l_parameters_json.put('url', l_provider_url);
  l_parameters_json.put('model', l_embedding_model);
  l_parameters_json.put('outputDimensions', l_output_dimensions);
  l_parameters := l_parameters_json.to_string;

  -- UTL_TO_EMBEDDING accepts up to 4,000 characters. This preserves the
  -- previous OCI SDK behavior of using the beginning of a report when it is
  -- longer than one embedding request can accept.
  select dbms_vector_chain.utl_to_embedding(
           l_text,
           json(l_parameters)
         )
    into l_embedding
    from dual;

  if vector_dimension_count(l_embedding) <> 1024 then
    raise_application_error(-20143, 'FleetFlow received an embedding with an unexpected dimension.');
  end if;

  update ff_trip_summary
     set trip_summary_embedding = l_embedding,
         updated_at = systimestamp
   where trip_id = l_trip_id
     and updated_at = l_report_revision
     and exists (
       select 1 from ff_trip_summary_vector_config
        where config_key = 'ACTIVE' and updated_at = l_config_revision
     );

  -- A newer report/configuration or a competing worker can win. Leave the
  -- new revision untouched so the existing reconciler can queue it again.
  l_rows := sql%rowcount;
  commit;
  log_outcome(case when l_rows = 1 then 'indexed' else 'superseded' end);
exception
  when others then
    rollback;
    log_outcome('failed');
    raise;
end process_report_vector;
/

create or replace procedure enqueue_report_vector (
  p_trip_id in varchar2
) authid definer
is
  l_trip_id  varchar2(128 char) := trim(p_trip_id);
  l_job_name varchar2(128 char) := 'ASYNC_VECTOR_JOB_' || rawtohex(sys_guid());
begin
  if l_trip_id is null or not regexp_like(l_trip_id, '^[[:alnum:]][[:alnum:]_.:-]{0,127}$') then
    raise_application_error(-20144, 'FleetFlow received an invalid trip ID for vector indexing.');
  end if;

  dbms_scheduler.create_job(
    job_name   => l_job_name,
    job_type   => 'PLSQL_BLOCK',
    job_action => 'BEGIN process_report_vector(''' || replace(l_trip_id, '''', '''''') || '''); END;',
    start_date => systimestamp,
    job_class  => 'TP',
    enabled    => true,
    auto_drop  => true
  );
end enqueue_report_vector;
/
