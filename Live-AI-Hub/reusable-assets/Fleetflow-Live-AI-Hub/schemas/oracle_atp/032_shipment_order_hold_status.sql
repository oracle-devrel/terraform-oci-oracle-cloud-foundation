-- Add HOLD as a valid Trip Routing status for dispatch-approved shipment orders.
-- This migration is safe to rerun and supports existing deployments that ran
-- the earlier status upgrade before the Shipment Order hold action existed.
DECLARE
  l_constraint_name user_constraints.constraint_name%TYPE;
BEGIN
  SELECT constraint_name
    INTO l_constraint_name
    FROM user_constraints
   WHERE table_name = 'FF_TRIP_ROUTING'
     AND constraint_type = 'C'
     AND search_condition_vc LIKE '%RECOMMENDED%'
     AND search_condition_vc LIKE '%APPROVED%'
     AND search_condition_vc LIKE '%CONFIRMED%'
     AND search_condition_vc NOT LIKE '%HOLD%';
  EXECUTE IMMEDIATE 'ALTER TABLE ff_trip_routing DROP CONSTRAINT ' || dbms_assert.simple_sql_name(l_constraint_name);
EXCEPTION
  WHEN NO_DATA_FOUND THEN NULL;
END;
/

BEGIN
  EXECUTE IMMEDIATE q'[ALTER TABLE ff_trip_routing ADD CONSTRAINT ff_trip_routing_status_ck CHECK (status IN ('NEW', 'RECOMMENDED', 'APPROVED', 'CONFIRMED', 'HOLD'))]';
EXCEPTION
  WHEN OTHERS THEN
    IF sqlcode != -2264 THEN RAISE; END IF;
END;
/
