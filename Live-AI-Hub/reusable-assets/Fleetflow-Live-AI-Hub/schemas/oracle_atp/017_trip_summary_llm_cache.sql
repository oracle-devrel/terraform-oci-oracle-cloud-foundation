-- Caches the executive-ready Grok rendering of each approved trip report.
-- Run as FLEETFLOWUSER. Safe to rerun against an existing FleetFlow schema.

declare
  l_column_count number;
begin
  select count(*) into l_column_count
    from user_tab_columns
   where table_name = 'FF_TRIP_SUMMARY'
     and column_name = 'TRIP_SUMMARY_LLM';

  if l_column_count = 0 then
    execute immediate 'alter table ff_trip_summary add (trip_summary_llm clob)';
  end if;
end;
/
