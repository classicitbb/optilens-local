-- Private app-side calculation history. No QuickBooks or source-system write.
IF OBJECT_ID(N'core.inventory_change_runs', N'U') IS NULL
BEGIN
    CREATE TABLE core.inventory_change_runs (
        run_id bigint IDENTITY(1,1) NOT NULL PRIMARY KEY,
        operation_id uniqueidentifier NOT NULL UNIQUE,
        period char(7) NOT NULL,
        input_json nvarchar(2000) NOT NULL,
        created_by_user_id uniqueidentifier NOT NULL,
        created_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX IX_inventory_change_runs_period ON core.inventory_change_runs (period DESC, run_id DESC);
END;
GO
