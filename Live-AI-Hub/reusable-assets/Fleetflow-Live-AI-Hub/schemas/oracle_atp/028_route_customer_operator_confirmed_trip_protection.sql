-- Preserve confirmed shipment-order attribution when a customer is assigned
-- to a different operator.  This repeats the trigger definition so it can be
-- safely applied to databases that already ran migration 027.
-- Run as FLEETFLOWUSER.

CREATE OR REPLACE TRIGGER ff_route_customers_operator_au
AFTER UPDATE OF operator_name ON ff_route_customers
FOR EACH ROW
BEGIN
  IF :OLD.operator_name <> :NEW.operator_name THEN
    UPDATE ff_trip_routing
       SET operator_name = :NEW.operator_name
     WHERE route_customer_id = :NEW.route_customer_id
       AND NVL(UPPER(status), 'NEW') <> 'CONFIRMED';
  END IF;
END;
/

COMMIT;
