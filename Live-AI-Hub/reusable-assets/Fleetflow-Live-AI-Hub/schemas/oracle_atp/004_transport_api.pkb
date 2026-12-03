create or replace package body ff_transport_api as
  procedure create_approved_plan_change(
    p_trip_id in varchar2, p_expected_version in number, p_route_constraints in json,
    p_idempotency_key in varchar2, p_actor_id in varchar2, p_result out clob) is
    l_version number;
  begin
    if p_idempotency_key is null or p_actor_id is null then raise_application_error(-20901, 'Approved caller and idempotency key are required'); end if;
    select version_no into l_version from ff_trip where trip_id=p_trip_id for update;
    if l_version <> p_expected_version then raise_application_error(-20902, 'CONFLICT: trip version is stale'); end if;
    update ff_route_plan set constraint_json=p_route_constraints, version_no=version_no+1, planned_at=systimestamp where trip_id=p_trip_id;
    update ff_trip set version_no=version_no+1 where trip_id=p_trip_id;
    select json_object('tripId' value p_trip_id, 'status' value 'PROPOSED_CHANGE_CREATED', 'idempotencyKey' value p_idempotency_key returning clob)
      into p_result from dual;
  end;
end ff_transport_api;
/
