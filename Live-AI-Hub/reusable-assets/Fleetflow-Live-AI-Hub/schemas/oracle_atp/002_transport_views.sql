-- Narrow, read-only federation views. Grant these rather than base tables to the Live AI Hub.
create or replace view ff_v_trip_context as
select t.trip_id, t.status trip_status, t.version_no trip_version, l.load_id, l.shipment_id, s.order_id,
       l.equipment_type, l.capacity_qty, rp.route_plan_id, rp.constraint_json, t.planned_at
  from ff_trip t join ff_load l on l.load_id=t.load_id join ff_shipment s on s.shipment_id=l.shipment_id
  join ff_route_plan rp on rp.trip_id=t.trip_id;
create or replace view ff_v_load_candidates as
select l.load_id, l.shipment_id, s.order_id, l.equipment_type, l.capacity_qty, l.status
  from ff_load l join ff_shipment s on s.shipment_id=l.shipment_id where l.status in ('PLANNED','IN_TRANSIT');
create or replace view ff_v_lane_capacity as
select lane_id, origin_hub_id, destination_hub_id, region_code, capacity, restriction_json from ff_location_lane;
