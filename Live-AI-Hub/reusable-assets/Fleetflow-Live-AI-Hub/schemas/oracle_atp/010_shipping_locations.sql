-- Editable shipping operating locations. Run as the FLEETFLOWUSER schema owner.
create table if not exists ff_shipping_locations (
  route_id number generated always as identity primary key,
  origin_region varchar2(200 char) not null,
  destination_region varchar2(200 char) not null,
  created_at timestamp with time zone default systimestamp not null,
  updated_at timestamp with time zone default systimestamp not null,
  constraint ff_shipping_locations_lane_uk unique (origin_region, destination_region)
);

select * from FF_TRIP_ROUTING;

select * from FF_route_drivers;

select * from FF_equipments;

SELECT table_name 
FROM user_tables 
ORDER BY table_name;