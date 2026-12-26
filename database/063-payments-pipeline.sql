-- Payments pipeline: walk-in staging and the QuickBooks payment ledger.
-- Private app database only. Nothing here writes to Innovations or QuickBooks.
-- Payments entered directly in Innovations are read live and are never staged here.
IF SCHEMA_ID(N'qbo') IS NULL EXEC(N'CREATE SCHEMA qbo AUTHORIZATION dbo');
GO
IF SCHEMA_ID(N'payments') IS NULL EXEC(N'CREATE SCHEMA payments AUTHORIZATION dbo');
GO

IF OBJECT_ID(N'payments.receipts', N'U') IS NULL
BEGIN
  CREATE TABLE payments.receipts (
    receipt_id uniqueidentifier NOT NULL CONSTRAINT DF_payments_receipts_id DEFAULT NEWID(),
    receipt_no int IDENTITY(1,1) NOT NULL,          -- shown and searched as OL-000123
    capture_key nvarchar(80) NOT NULL,              -- one per form opened; repeats return the same receipt
    capture_hash char(64) NOT NULL,
    state nvarchar(30) NOT NULL,
    version int NOT NULL CONSTRAINT DF_payments_receipts_version DEFAULT 1,
    customer_id int NULL,                           -- Innovations CustomerID
    customer_account nvarchar(60) NULL,
    customer_name nvarchar(200) NULL,
    payer_name nvarchar(160) NOT NULL,
    payer_contact nvarchar(200) NULL,
    is_new_customer bit NOT NULL CONSTRAINT DF_payments_receipts_new DEFAULT 0,
    amount decimal(12,2) NOT NULL,                  -- what was actually received
    currency char(3) NOT NULL,
    payment_date date NOT NULL,
    method_code tinyint NOT NULL,                   -- Innovations PaymentMethod: 1 cheque, 2 cash, 3 card, 4 direct debit
    reference nvarchar(36) NULL,
    note nvarchar(500) NULL,
    processor_fee decimal(12,2) NULL,               -- recorded only; never netted from amount
    invoice_hint nvarchar(200) NULL,                -- invoice numbers the payer gave
    unapplied_amount decimal(12,2) NULL,
    unapplied_reason nvarchar(300) NULL,
    post_request_id char(40) NULL,
    post_attempts int NOT NULL CONSTRAINT DF_payments_receipts_attempts DEFAULT 0,
    approved_by uniqueidentifier NULL,
    approved_at datetime2(0) NULL,
    innovations_payment_id nvarchar(40) NULL,
    innovations_verified_at datetime2(0) NULL,
    qbo_payment_id nvarchar(80) NULL,
    qbo_deposit_id nvarchar(80) NULL,
    qbo_synced_at datetime2(0) NULL,
    problem_code nvarchar(60) NULL,
    problem_detail nvarchar(1000) NULL,
    created_by uniqueidentifier NOT NULL,
    created_at datetime2(0) NOT NULL CONSTRAINT DF_payments_receipts_created DEFAULT SYSUTCDATETIME(),
    updated_at datetime2(0) NOT NULL CONSTRAINT DF_payments_receipts_updated DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_payments_receipts PRIMARY KEY (receipt_id),
    CONSTRAINT UQ_payments_receipts_no UNIQUE (receipt_no),
    CONSTRAINT UQ_payments_receipts_capture UNIQUE (capture_key),
    CONSTRAINT CK_payments_receipts_amount CHECK (amount > 0),
    CONSTRAINT CK_payments_receipts_fee CHECK (processor_fee IS NULL OR processor_fee >= 0),
    CONSTRAINT CK_payments_receipts_unapplied CHECK (unapplied_amount IS NULL OR (unapplied_amount >= 0 AND unapplied_amount <= amount)),
    CONSTRAINT CK_payments_receipts_method CHECK (method_code BETWEEN 1 AND 4),
    CONSTRAINT CK_payments_receipts_state CHECK (state IN (N'captured', N'awaiting_match', N'ready_for_review', N'posting_innovations', N'posted_innovations', N'synced_quickbooks', N'exception', N'cancelled')),
    CONSTRAINT CK_payments_receipts_posted CHECK (state NOT IN (N'posted_innovations', N'synced_quickbooks') OR (innovations_payment_id IS NOT NULL AND innovations_verified_at IS NOT NULL)),
    CONSTRAINT CK_payments_receipts_synced CHECK (state <> N'synced_quickbooks' OR qbo_payment_id IS NOT NULL)
  );
END;
GO
-- One Innovations receipt can satisfy one staged payment, and one only.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_payments_receipts_innovations' AND object_id = OBJECT_ID(N'payments.receipts'))
  CREATE UNIQUE INDEX UX_payments_receipts_innovations ON payments.receipts (innovations_payment_id) WHERE innovations_payment_id IS NOT NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_payments_receipts_state' AND object_id = OBJECT_ID(N'payments.receipts'))
  CREATE INDEX IX_payments_receipts_state ON payments.receipts (state, payment_date DESC) INCLUDE (customer_id);
GO

IF OBJECT_ID(N'payments.allocations', N'U') IS NULL
BEGIN
  CREATE TABLE payments.allocations (
    receipt_id uniqueidentifier NOT NULL CONSTRAINT FK_payments_allocations_receipt REFERENCES payments.receipts (receipt_id),
    invoice_id int NOT NULL,
    amount decimal(12,2) NOT NULL,
    amount_due_when_matched decimal(12,2) NOT NULL,
    CONSTRAINT PK_payments_allocations PRIMARY KEY (receipt_id, invoice_id),
    CONSTRAINT CK_payments_allocations_amount CHECK (amount > 0)
  );
  CREATE INDEX IX_payments_allocations_invoice ON payments.allocations (invoice_id) INCLUDE (amount);
END;
GO

-- Append-only history of every state change, alongside core.audit_events.
IF OBJECT_ID(N'payments.receipt_events', N'U') IS NULL
BEGIN
  CREATE TABLE payments.receipt_events (
    event_id bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_payments_receipt_events PRIMARY KEY,
    receipt_id uniqueidentifier NOT NULL CONSTRAINT FK_payments_events_receipt REFERENCES payments.receipts (receipt_id),
    version int NOT NULL,
    event_type nvarchar(60) NOT NULL,
    from_state nvarchar(30) NULL,
    to_state nvarchar(30) NOT NULL,
    actor_user_id uniqueidentifier NULL,
    detail_json nvarchar(max) NULL CONSTRAINT CK_payments_events_json CHECK (detail_json IS NULL OR ISJSON(detail_json) = 1),
    created_at datetime2(3) NOT NULL CONSTRAINT DF_payments_events_created DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_payments_events_receipt ON payments.receipt_events (receipt_id, event_id);
END;
GO

-- One row per Innovations receipt and QuickBooks company, whichever way it entered Innovations.
IF OBJECT_ID(N'qbo.payment_ledger', N'U') IS NULL
BEGIN
  CREATE TABLE qbo.payment_ledger (
    ledger_id uniqueidentifier NOT NULL CONSTRAINT PK_payment_ledger PRIMARY KEY DEFAULT NEWID(),
    source_system nvarchar(30) NOT NULL DEFAULT N'innovations' CHECK (source_system = N'innovations'),
    environment nvarchar(12) NOT NULL CHECK (environment IN (N'sandbox', N'production')),
    realm_id nvarchar(80) NOT NULL,
    source_payment_id nvarchar(40) NOT NULL,
    current_version int NOT NULL DEFAULT 0,
    state nvarchar(30) NOT NULL DEFAULT N'review_required',
    approved_version int NULL,
    approved_by uniqueidentifier NULL,
    approved_at datetime2 NULL,
    payment_state nvarchar(30) NOT NULL DEFAULT N'not_started',
    deposit_state nvarchar(30) NOT NULL DEFAULT N'not_started',
    payment_id nvarchar(80) NULL,
    deposit_id nvarchar(80) NULL,
    payment_request_id nvarchar(40) NULL,
    deposit_request_id nvarchar(40) NULL,
    payment_attempts int NOT NULL DEFAULT 0,
    deposit_attempts int NOT NULL DEFAULT 0,
    match_kind nvarchar(30) NULL,
    last_error nvarchar(1000) NULL,
    claimed_at datetime2 NULL,
    updated_at datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_payment_ledger_scope UNIQUE (environment, realm_id, source_payment_id),
    CONSTRAINT CK_payment_ledger_state CHECK (state IN (N'review_required', N'ready_for_approval', N'approved', N'payment_pending', N'deposit_pending', N'posted', N'exception')),
    CONSTRAINT CK_payment_ledger_steps CHECK (payment_state IN (N'not_started', N'in_progress', N'unknown', N'verified') AND deposit_state IN (N'not_started', N'in_progress', N'unknown', N'verified'))
  );
END;
GO
IF OBJECT_ID(N'qbo.payment_proposal_versions', N'U') IS NULL
BEGIN
  CREATE TABLE qbo.payment_proposal_versions (
    ledger_id uniqueidentifier NOT NULL REFERENCES qbo.payment_ledger (ledger_id),
    version int NOT NULL,
    snapshot_hash char(64) NOT NULL,
    snapshot_json nvarchar(max) NOT NULL CHECK (ISJSON(snapshot_json) = 1),
    actor_user_id uniqueidentifier NOT NULL,
    created_at datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_payment_proposal_versions PRIMARY KEY (ledger_id, version)
  );
END;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'qbo.payment_ledger') AND name = N'UX_payment_ledger_destination')
  CREATE UNIQUE INDEX UX_payment_ledger_destination ON qbo.payment_ledger (environment, realm_id, payment_id) WHERE payment_id IS NOT NULL;
GO
