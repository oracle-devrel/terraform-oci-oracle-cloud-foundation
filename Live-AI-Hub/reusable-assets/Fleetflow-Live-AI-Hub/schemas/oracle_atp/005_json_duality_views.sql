-- Requires Oracle Database 23ai / Autonomous AI Database JSON Relational Duality View support.
-- These are read-only source representations; ADB decision-plane duality views remain separate.
CREATE OR REPLACE JSON RELATIONAL DUALITY VIEW ff_trip_context_dv AS
SELECT JSON {
  '_id' : t.trip_id, 'status' : t.status, 'version' : t.version_no,
  UNNEST (
    SELECT JSON {
      'loadId' : l.load_id,
      UNNEST (SELECT JSON {'shipmentId' : s.shipment_id, 'orderId' : s.order_id} FROM ff_shipment s WHERE s.shipment_id = l.shipment_id)
    } FROM ff_load l WHERE l.load_id = t.load_id
  ),
  UNNEST (
    SELECT JSON {'routePlanId' : rp.route_plan_id, 'constraints' : rp.constraint_json}
    FROM ff_route_plan rp WHERE rp.trip_id = t.trip_id
  )
} FROM ff_trip t;

CREATE OR REPLACE JSON RELATIONAL DUALITY VIEW ff_load_assignment_dv AS
SELECT JSON {
  '_id' : l.load_id, 'equipmentType' : l.equipment_type,
  'capacityQty' : l.capacity_qty, 'status' : l.status,
  UNNEST (SELECT JSON {'shipmentId' : s.shipment_id, 'orderId' : s.order_id} FROM ff_shipment s WHERE s.shipment_id = l.shipment_id)
} FROM ff_load l;
