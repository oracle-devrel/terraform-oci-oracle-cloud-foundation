/*
  FleetFlow Order Management System tables for the existing logi schema in Azure SQL Database.
  Safe to rerun: existing tables, constraints, and indexes are preserved.
*/

SET XACT_ABORT ON;
GO

IF SCHEMA_ID(N'logi') IS NULL
  THROW 50000, 'The required logi schema does not exist in this database.', 1;
GO

IF OBJECT_ID(N'logi.customer_account', N'U') IS NULL
BEGIN
  CREATE TABLE logi.customer_account (
    customer_id varchar(64) NOT NULL CONSTRAINT pk_logi_customer_account PRIMARY KEY,
    name nvarchar(240) NOT NULL,
    region_code varchar(32) NOT NULL,
    status varchar(32) NOT NULL CONSTRAINT ck_logi_customer_status CHECK (status IN ('ACTIVE', 'SUSPENDED', 'EXPIRED')),
    created_at datetimeoffset NOT NULL CONSTRAINT df_logi_customer_created DEFAULT sysdatetimeoffset()
  );
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints WHERE parent_object_id = OBJECT_ID(N'logi.customer_account')
    AND name = N'ck_logi_customer_status' AND definition LIKE N'%''EXPIRED''%'
)
BEGIN
  BEGIN TRANSACTION;
  ALTER TABLE logi.customer_account DROP CONSTRAINT IF EXISTS ck_logi_customer_status;
  ALTER TABLE logi.customer_account ADD CONSTRAINT ck_logi_customer_status CHECK (status IN ('ACTIVE', 'SUSPENDED', 'EXPIRED'));
  COMMIT TRANSACTION;
END;
GO

IF OBJECT_ID(N'logi.customer_contact', N'U') IS NULL
BEGIN
  CREATE TABLE logi.customer_contact (
    contact_id varchar(64) NOT NULL CONSTRAINT pk_logi_customer_contact PRIMARY KEY,
    customer_id varchar(64) NOT NULL,
    name nvarchar(240) NOT NULL,
    email varchar(320) NOT NULL,
    preference_json nvarchar(max) NOT NULL CONSTRAINT ck_logi_contact_preferences_json CHECK (isjson(preference_json) = 1),
    subscription varchar(16) NOT NULL CONSTRAINT ck_logi_contact_subscription CHECK (subscription IN ('Active', 'Expired')),
    CONSTRAINT fk_logi_contact_customer FOREIGN KEY (customer_id) REFERENCES logi.customer_account(customer_id)
  );
END;
GO

IF COL_LENGTH(N'logi.customer_contact', N'subscription') IS NULL
  ALTER TABLE logi.customer_contact ADD subscription varchar(16) NOT NULL CONSTRAINT df_logi_contact_subscription DEFAULT ('Active') CONSTRAINT ck_logi_contact_subscription CHECK (subscription IN ('Active', 'Expired'));
GO

IF OBJECT_ID(N'logi.sales_order', N'U') IS NULL
BEGIN
  CREATE TABLE logi.sales_order (
    order_id varchar(64) NOT NULL CONSTRAINT pk_logi_sales_order PRIMARY KEY,
    customer_id varchar(64) NOT NULL,
    order_status varchar(32) NOT NULL CONSTRAINT ck_logi_order_status CHECK (order_status IN ('CREATED', 'ALLOCATED', 'IN_TRANSIT', 'DELIVERED')),
    created_at datetimeoffset NOT NULL,
    CONSTRAINT fk_logi_order_customer FOREIGN KEY (customer_id) REFERENCES logi.customer_account(customer_id)
  );
END;
GO

IF OBJECT_ID(N'logi.order_line', N'U') IS NULL
BEGIN
  CREATE TABLE logi.order_line (
    order_line_id varchar(64) NOT NULL CONSTRAINT pk_logi_order_line PRIMARY KEY,
    order_id varchar(64) NOT NULL,
    quantity decimal(18,3) NOT NULL CONSTRAINT ck_logi_line_quantity CHECK (quantity > 0),
    equipment_type varchar(64) NOT NULL,
    CONSTRAINT fk_logi_line_order FOREIGN KEY (order_id) REFERENCES logi.sales_order(order_id)
  );
END;
GO

IF OBJECT_ID(N'logi.delivery_commitment', N'U') IS NULL
BEGIN
  CREATE TABLE logi.delivery_commitment (
    commitment_id varchar(64) NOT NULL CONSTRAINT pk_logi_delivery_commitment PRIMARY KEY,
    order_id varchar(64) NOT NULL,
    window_start datetimeoffset NOT NULL,
    window_end datetimeoffset NOT NULL,
    penalty_ref varchar(128) NOT NULL,
    source_version varchar(64) NOT NULL,
    CONSTRAINT uq_logi_commitment_order UNIQUE (order_id),
    CONSTRAINT fk_logi_commitment_order FOREIGN KEY (order_id) REFERENCES logi.sales_order(order_id),
    CONSTRAINT ck_logi_commitment_window CHECK (window_end > window_start)
  );
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'logi.customer_contact') AND name = N'ix_logi_contact_customer')
  CREATE INDEX ix_logi_contact_customer ON logi.customer_contact(customer_id);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'logi.sales_order') AND name = N'ix_logi_sales_order_customer')
  CREATE INDEX ix_logi_sales_order_customer ON logi.sales_order(customer_id, created_at);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'logi.delivery_commitment') AND name = N'ix_logi_commitment_window')
  CREATE INDEX ix_logi_commitment_window ON logi.delivery_commitment(window_start, window_end);
GO
