-- Persists the dispatcher decision and rendered AI Agent Review evidence.
-- Run as FLEETFLOWUSER. Safe to rerun against an existing FleetFlow schema.

declare
  l_column_count number;
begin
  select count(*) into l_column_count
    from user_tab_columns
   where table_name = 'FF_TRIP_ROUTING'
     and column_name = 'APPROVER_COMMENT';
  if l_column_count = 0 then
    execute immediate 'alter table ff_trip_routing add (approver_comment clob)';
  end if;

  select count(*) into l_column_count
    from user_tab_columns
   where table_name = 'FF_TRIP_ROUTING'
     and column_name = 'TRIP_STATUS';
  if l_column_count = 0 then
    execute immediate q'[alter table ff_trip_routing add (trip_status varchar2(32 char) check (trip_status in ('PRIMARY', 'ALTERNATIVE 1', 'ALTERNATIVE 2'))) ]';
  end if;
end;
/

begin
  execute immediate q'[
    create table ff_trip_summary (
      trip_id varchar2(64 char) primary key references ff_trip_routing(trip_id) on delete cascade,
      trip_summary_markdown clob not null,
      trip_summary_llm clob,
      created_at timestamp with time zone default systimestamp not null,
      updated_at timestamp with time zone default systimestamp not null
    )
  ]';
exception
  when others then
    if sqlcode <> -955 then raise; end if;
end;
/

update ff_trip_routing
   set approver_comment = approver_comments
 where approver_comment is null
   and approver_comments is not null;

update ff_trip_routing
   set trip_status = selected_route
 where trip_status is null
   and selected_route is not null;

commit;
