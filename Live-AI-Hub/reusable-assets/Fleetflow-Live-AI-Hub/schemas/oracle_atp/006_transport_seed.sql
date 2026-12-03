-- 50 source-master records per table; IDs align with Azure CRM/OMS and MongoDB fixtures.
begin
  /* Lanes form a ring, so create every hub before inserting lane references. */
  for i in 1..50 loop
    merge into ff_hub t using (select 'HUB-'||lpad(i,4,'0') id from dual) s on(t.hub_id=s.id)
    when not matched then insert values(s.id,'US-CENTRAL','FleetFlow Hub '||i,1000+i,json_object('restrictionVersion' value 'net-v1','temperatureControlled' value case when mod(i,2)=0 then 'true' else 'false' end format json));
  end loop;

  for i in 1..50 loop
    merge into ff_shipment t using (select 'SHP-'||lpad(i,4,'0') id, 'ORD-'||lpad(i,4,'0') oid from dual) s on(t.shipment_id=s.id)
    when not matched then insert values(s.id,s.oid,case when mod(i,4)=0 then 'IN_TRANSIT' else 'PLANNED' end,1,systimestamp-i/24);
    merge into ff_load t using (select 'LOAD-'||lpad(i,4,'0') id, 'SHP-'||lpad(i,4,'0') sid from dual) s on(t.load_id=s.id)
    when not matched then insert values(s.id,s.sid,case when mod(i,2)=0 then 'REEFER_53FT' else 'DRY_VAN_53FT' end,100+i,'PLANNED');
    merge into ff_stop t using (select 'STOP-'||lpad(i,4,'0') id, 'LOAD-'||lpad(i,4,'0') lid, 'HUB-'||lpad(i,4,'0') hid from dual) s on(t.stop_id=s.id)
    when not matched then insert values(s.id,s.lid,s.hid,1,systimestamp+i/24,systimestamp+(i+2)/24);
    merge into ff_trip t using (select 'TRIP-'||lpad(i,4,'0') id, 'LOAD-'||lpad(i,4,'0') lid from dual) s on(t.trip_id=s.id)
    when not matched then insert values(s.id,s.lid,'PLANNED',1,systimestamp);
    merge into ff_route_plan t using (select 'RTE-'||lpad(i,4,'0') id, 'TRIP-'||lpad(i,4,'0') tid from dual) s on(t.route_plan_id=s.id)
    when not matched then insert values(s.id,s.tid,'PLANNED',1,systimestamp,json_object('routeProvider' value 'OpenRouteService','maxStops' value 5,'trafficApplicable' value 'false' format json));
    merge into ff_inventory_availability t using (select 'AVL-'||lpad(i,4,'0') id, 'ORD-'||lpad(i,4,'0') oid from dual) s on(t.availability_id=s.id)
    when not matched then insert values(s.id,s.oid,10+i,systimestamp-i/24,'wms-v1');
    merge into ff_outbound_shipment t using (select 'OUT-'||lpad(i,4,'0') id, 'ORD-'||lpad(i,4,'0') oid, 'SHP-'||lpad(i,4,'0') sid from dual) s on(t.outbound_shipment_id=s.id)
    when not matched then insert values(s.id,s.oid,s.sid,'RELEASED',systimestamp-i/24);
    merge into ff_location_lane t using (select 'LANE-'||lpad(i,4,'0') id, 'HUB-'||lpad(i,4,'0') oh, 'HUB-'||lpad(case when i=50 then 1 else i+1 end,4,'0') dh from dual) s on(t.lane_id=s.id)
    when not matched then insert values(s.id,s.oh,s.dh,'US-CENTRAL',500+i,json_object('restrictionVersion' value 'lane-v1','hazmatAllowed' value 'true' format json));
  end loop;
  commit;
end;
/
