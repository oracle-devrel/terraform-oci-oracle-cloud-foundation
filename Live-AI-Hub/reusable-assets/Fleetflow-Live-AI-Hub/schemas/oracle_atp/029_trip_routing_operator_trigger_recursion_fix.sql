-- Avoid a mutating-table error when FF_ROUTE_CUSTOMERS operator propagation
-- updates FF_TRIP_ROUTING.  Customer changes still normalize both customer
-- name and operator name, while operator-only propagation bypasses this
-- trigger and retains the value supplied by FF_ROUTE_CUSTOMERS_OPERATOR_AU.
-- Run as FLEETFLOWUSER.

CREATE OR REPLACE TRIGGER ff_trip_routing_operator_biu
BEFORE INSERT OR UPDATE OF route_customer_id, customer_name ON ff_trip_routing
FOR EACH ROW
DECLARE
  l_customer_name ff_route_customers.customer_name%TYPE;
  l_operator_name ff_route_customers.operator_name%TYPE;
BEGIN
  SELECT customer_name, operator_name
    INTO l_customer_name, l_operator_name
    FROM ff_route_customers
   WHERE route_customer_id = :NEW.route_customer_id;

  :NEW.customer_name := l_customer_name;
  :NEW.operator_name := l_operator_name;
END;
/

COMMIT;
