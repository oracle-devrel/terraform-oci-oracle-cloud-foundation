create or replace package ff_transport_api authid definer as
  procedure create_approved_plan_change(
    p_trip_id in varchar2, p_expected_version in number, p_route_constraints in json,
    p_idempotency_key in varchar2, p_actor_id in varchar2, p_result out clob);
end ff_transport_api;
/
