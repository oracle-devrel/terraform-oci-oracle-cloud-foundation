/*
  Read-only FleetFlow CRM projection for the Azure SQL database link.
  Run as ADMIN after AzureLink.sql. FLEETFLOWUSER receives access only to the
  two intended result sets, not to the Azure link or administrator schema.
*/

CREATE OR REPLACE VIEW fleetflow_customer_account_v AS
SELECT * FROM customer_account@AZURE_SQL_LINK;

GRANT SELECT ON fleetflow_customer_account_v TO FLEETFLOWUSER;

/* Azure NVARCHAR(MAX) is exposed through the link as LONG, which Oracle
   cannot project through a view. The procedure returns the exact query as a
   read-only ref cursor under ADMIN's link ownership. */
CREATE OR REPLACE PROCEDURE fleetflow_customer_contacts (
  p_rows OUT SYS_REFCURSOR
) AUTHID DEFINER AS
BEGIN
  OPEN p_rows FOR
    SELECT contact_id, customer_id, name, email, preference_json, subscription
    FROM customer_contact@AZURE_SQL_LINK
    ORDER BY contact_id DESC;
END;
/

GRANT EXECUTE ON fleetflow_customer_contacts TO FLEETFLOWUSER;

/* SQLcl's PRINT command limits a ref cursor to 49 displayed rows. This
   function consumes the preceding read-only cursor inside ADMIN and
   serializes all rows for the local API without granting FLEETFLOWUSER the
   Azure database link. */
CREATE OR REPLACE FUNCTION fleetflow_customer_contacts_json
  (p_limit IN PLS_INTEGER DEFAULT NULL)
  RETURN CLOB
  AUTHID DEFINER
AS
  l_rows             SYS_REFCURSOR;
  l_contact_id       VARCHAR2(32767);
  l_customer_id      VARCHAR2(32767);
  l_name             VARCHAR2(32767);
  l_email            VARCHAR2(32767);
  l_preference       VARCHAR2(32767);
  l_subscription     VARCHAR2(32767);
  l_result           CLOB;
  l_row              CLOB;
  l_first            BOOLEAN := TRUE;
  l_count            PLS_INTEGER := 0;
  l_limit            PLS_INTEGER := CASE WHEN p_limit IS NULL THEN NULL ELSE GREATEST(p_limit, 1) END;
BEGIN
  fleetflow_customer_contacts(l_rows);
  DBMS_LOB.CREATETEMPORARY(l_result, TRUE);
  DBMS_LOB.APPEND(l_result, '[');
  LOOP
    EXIT WHEN l_limit IS NOT NULL AND l_count >= l_limit;
    FETCH l_rows INTO l_contact_id, l_customer_id, l_name, l_email, l_preference, l_subscription;
    EXIT WHEN l_rows%NOTFOUND;

    SELECT JSON_OBJECT(
      'contact_id' VALUE l_contact_id,
      'customer_id' VALUE l_customer_id,
      'name' VALUE l_name,
      'email' VALUE l_email,
      'preference_json' VALUE l_preference,
      'subscription' VALUE l_subscription
      RETURNING CLOB
    )
    INTO l_row
    FROM dual;

    IF NOT l_first THEN DBMS_LOB.APPEND(l_result, ','); END IF;
    DBMS_LOB.APPEND(l_result, l_row);
    l_first := FALSE;
    l_count := l_count + 1;
  END LOOP;
  CLOSE l_rows;
  DBMS_LOB.APPEND(l_result, ']');
  RETURN l_result;
EXCEPTION
  WHEN OTHERS THEN
    IF DBMS_LOB.ISTEMPORARY(l_result) = 1 THEN DBMS_LOB.FREETEMPORARY(l_result); END IF;
    RAISE;
END;
/

GRANT EXECUTE ON fleetflow_customer_contacts_json TO FLEETFLOWUSER;

/* OMS projections use the same ADMIN-owned Azure database link as CRM. */
CREATE OR REPLACE VIEW fleetflow_sales_order_v AS
SELECT * FROM sales_order@AZURE_SQL_LINK;

GRANT SELECT ON fleetflow_sales_order_v TO FLEETFLOWUSER;

CREATE OR REPLACE VIEW fleetflow_order_line_v AS
SELECT * FROM order_line@AZURE_SQL_LINK;

GRANT SELECT ON fleetflow_order_line_v TO FLEETFLOWUSER;

CREATE OR REPLACE VIEW fleetflow_delivery_commitment_v AS
SELECT * FROM delivery_commitment@AZURE_SQL_LINK;

GRANT SELECT ON fleetflow_delivery_commitment_v TO FLEETFLOWUSER;

BEGIN
  EXECUTE IMMEDIATE 'DROP VIEW fleetflow_customer_contact_v';
EXCEPTION
  WHEN OTHERS THEN
    IF SQLCODE != -942 THEN RAISE; END IF;
END;
/
