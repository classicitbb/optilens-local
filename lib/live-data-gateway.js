const { getAppPool, getSourcePool } = require('./db');

const OPERATIONS = Object.freeze([
  'innovations.customer_account',
  'innovations.customer_statement',
  'innovations.customer_invoice',
  'innovations.customer_orders',
  'optilens.customer_deliveries',
  'innovations.all_orders',
  'innovations.staff_invoice_by_number',
  'optilens.all_deliveries',
]);

// Staff-only, not tied to any customer. The website queues these with
// target = { scope: 'all_customers' } and no customer identifiers.
const ALL_CUSTOMER_OPERATIONS = Object.freeze(['innovations.all_orders', 'optilens.all_deliveries', 'innovations.staff_invoice_by_number']);

const positiveInteger = (value) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const dateOnly = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
};

function normalizeRequest(request) {
  if (!request || typeof request !== 'object' || !OPERATIONS.includes(request.operation)) {
    throw Object.assign(new Error(`Unsupported live-data operation '${request && request.operation || ''}'.`), { code: 'unsupported_operation' });
  }
  const rawTarget = request.target && typeof request.target === 'object' ? request.target : {};
  if (ALL_CUSTOMER_OPERATIONS.includes(request.operation)) {
    // Never fall back to a customer-scoped read: the scope must be stated explicitly.
    if (rawTarget.scope !== 'all_customers') {
      throw Object.assign(new Error(`'${request.operation}' requires target scope 'all_customers'.`), { code: 'invalid_scope' });
    }
    const allArgs = request.arguments && typeof request.arguments === 'object' ? request.arguments : {};
    if (request.operation === 'innovations.staff_invoice_by_number') {
      const rawInvoiceId = allArgs.invoice_id;
      if (!(typeof rawInvoiceId === 'number' || (typeof rawInvoiceId === 'string' && /^\d+$/.test(rawInvoiceId.trim()))) ||
        !positiveInteger(rawInvoiceId)) throw Object.assign(new Error('invoice_id must be a positive integer.'), { code: 'invalid_invoice_id' });
      return { operation: request.operation, target: { scope: 'all_customers' }, args: { invoice_id: positiveInteger(allArgs.invoice_id) } };
    }
    return { operation: request.operation, target: { scope: 'all_customers' }, args: allArgs };
  }
  const target = {
    innovationsCustomerId: positiveInteger(rawTarget.innovations_customer_id),
    accountNumber: typeof rawTarget.account_number === 'string' ? rawTarget.account_number.trim().slice(0, 120) : '',
    orderLookup: rawTarget.order_lookup === 'bill_to' ? 'bill_to' : 'customer',
  };
  if (!target.innovationsCustomerId && !target.accountNumber) {
    throw Object.assign(new Error('The request has no customer mapping.'), { code: 'customer_mapping_missing' });
  }
  const args = request.arguments && typeof request.arguments === 'object' ? request.arguments : {};
  if (request.operation === 'innovations.customer_statement' && !positiveInteger(args.statement_id)) {
    throw Object.assign(new Error('statement_id must be a positive integer.'), { code: 'invalid_statement_id' });
  }
  if (request.operation === 'innovations.customer_invoice' && !positiveInteger(args.invoice_id)) {
    throw Object.assign(new Error('invoice_id must be a positive integer.'), { code: 'invalid_invoice_id' });
  }
  return { operation: request.operation, target, args };
}

function nullableNumber(value) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function statementPayload(row) {
  const discount = nullableNumber(row.discount);
  const allowance = nullableNumber(row.allowance);
  return {
    ...row,
    discounts_allowance: (discount || 0) + (allowance || 0),
  };
}

function statementLinePayload(row) {
  return {
    id: row.id ?? null,
    statement_id: row.statement_id ?? null,
    order_type_name: row.order_type_name || null,
    invoice_id: row.invoice_id ?? null,
    order_id: row.order_id ?? null,
    patient: row.patient || null,
    payment_method: row.payment_method || null,
    reference: row.reference || null,
    post_date: row.post_date ?? null,
    amount: nullableNumber(row.amount),
  };
}

function orderPayload(row) {
  return {
    order_id: row.order_id ?? null,
    invoice_id: row.invoice_id ?? null,
    amount: nullableNumber(row.amount),
    rx_number: row.rx_number || null,
    patient: row.patient || null,
    received_at: row.received_at ?? null,
    promise_date: row.promise_date ?? null,
    status_name: row.status_name || null,
  };
}

// This intentionally mirrors the lab's WIP report: active Rx/stock work plus
// valid shipments created today. The portal only needs the four visible columns,
// so identifiers, tray data, and internal status metadata never leave the local
// connector. SYSDATETIME avoids the dbo.Now() execute permission that the
// read-only reporting login does not have.
const CUSTOMER_ORDER_STATUS_QUERY = `
  WITH matching_orders AS (
    SELECT
      a.OrderID AS order_id,
      a.CustomerOrdReference AS rx_number,
      a.PatientID AS patient,
      a.ReceivedTime AS received_at,
      a.PromisedTime AS promise_date,
      a.CurrentStatusID AS current_status_id
    FROM dbo.Orders a
    INNER JOIN dbo.GenStatus b ON b.GenStatus = a.GenStatus
    LEFT JOIN dbo.Customers bill_to_a ON bill_to_a.CustomerID = a.BillToID
    WHERE b.Active = 1
      AND a.JobID IS NOT NULL
      AND a.JobID <> ''
      AND a.OrderType IN (1, 3)
      AND (
        (@order_lookup = 'bill_to' AND @account_number IS NOT NULL AND bill_to_a.AccountNumber = @account_number)
        OR (@order_lookup <> 'bill_to' AND @customer_id IS NOT NULL AND a.CustomerID = @customer_id)
        OR (@order_lookup <> 'bill_to' AND @customer_id IS NULL AND @account_number IS NOT NULL AND a.CustomerAccount = @account_number)
      )

    UNION

    SELECT
      a.SerialNum AS order_id,
      b.CustomerOrdReference AS rx_number,
      b.PatientID AS patient,
      CAST(CONCAT(CONVERT(varchar, a.RxDate, 120), ' ', CONVERT(varchar, a.RxTime, 108)) AS datetimeoffset) AS received_at,
      b.PromisedTime AS promise_date,
      a.TermCode AS current_status_id
    FROM dbo.RxArchive a
    INNER JOIN dbo.Orders b ON b.OrderID = a.SerialNum
    LEFT JOIN dbo.Customers bill_to_b ON bill_to_b.CustomerID = b.BillToID
    WHERE a.ShipDate = CAST(SYSDATETIME() AS date)
      AND a.TermCode IN (
        SELECT StatusItemID
        FROM dbo.StatusItems
        WHERE Terminating = 1
          AND Cancellation = 0
      )
      AND (
        (@order_lookup = 'bill_to' AND @account_number IS NOT NULL AND bill_to_b.AccountNumber = @account_number)
        OR (@order_lookup <> 'bill_to' AND @customer_id IS NOT NULL AND b.CustomerID = @customer_id)
        OR (@order_lookup <> 'bill_to' AND @customer_id IS NULL AND @account_number IS NOT NULL AND b.CustomerAccount = @account_number)
      )
  )
  SELECT TOP (100)
    matching_orders.order_id,
    matching_orders.rx_number,
    matching_orders.patient,
    matching_orders.received_at,
    matching_orders.promise_date,
    invoice.InvoiceID AS invoice_id,
    invoice.Total AS amount,
    COALESCE(NULLIF(status_translation.TranslationText, ''), status_items.StatusItemName) AS status_name
  FROM matching_orders
  OUTER APPLY (
    SELECT TOP (1) i.InvoiceID, i.Total
    FROM dbo.Invoices i
    WHERE i.OrderID = matching_orders.order_id
      AND COALESCE(i.Status, 0) <> 99
    ORDER BY i.InvoiceID DESC
  ) invoice
  LEFT JOIN dbo.StatusItems status_items ON status_items.StatusItemID = matching_orders.current_status_id
  OUTER APPLY (
    -- Customer-facing override text, keyed off TypeID 19 (status external
    -- description) and scoped to English so multi-locale rows never fan out
    -- this join into duplicate order rows. Falls back to StatusItemName below
    -- when no English translation exists (or it's blank).
    SELECT TOP (1) t.TranslationText
    FROM dbo.Translations t
    INNER JOIN dbo.Locales l ON l.LocaleID = t.LocaleID
    WHERE t.ItemID = status_items.StatusItemID
      AND t.TypeID = 19
      AND l.ShortName IN ('en', 'en-us')
    ORDER BY t.LocaleID
  ) status_translation
  ORDER BY matching_orders.received_at DESC, matching_orders.order_id DESC;
`;

async function getInnovationsCustomerAccount(target) {
  const pool = await getSourcePool();
  const result = await pool.request()
    .input('customer_id', target.innovationsCustomerId)
    .input('account_number', target.accountNumber || null)
    .query(`
      SELECT TOP (1)
        c.CustomerID AS innovations_customer_id,
        CAST(c.AccountNumber AS nvarchar(120)) AS account_number,
        c.CustomerName AS customer_name,
        b.CreditLimit AS credit_limit,
        b.CurrentBalance AS current_balance,
        b.LastStatementAmount AS last_statement_amount,
        b.LastStatementDate AS last_statement_date,
        b.LastPaymentAmount AS last_payment_amount,
        b.LastPaymentDate AS last_payment_date
      FROM dbo.Customers c
      LEFT JOIN dbo.CustomerBalances b ON b.CustomerID = c.CustomerID
      WHERE (@customer_id IS NOT NULL AND c.CustomerID = @customer_id)
         OR (@customer_id IS NULL AND @account_number IS NOT NULL AND c.AccountNumber = @account_number);

      SELECT TOP (24)
        s.FinARStatementID AS id,
        CAST(c.AccountNumber AS nvarchar(120)) AS account_number,
        s.StatementDate AS statement_date,
        s.FromDate AS period_start,
        COALESCE(s.ToDate, p.PeriodEnd) AS period_end,
        c.VolumeDiscount AS volume_discount,
        s.OpeningBalance AS opening_balance,
        s.Transactions AS transactions,
        s.ClosingBalance AS closing_balance,
        s.Payments AS payments,
        s.FinanceCharges AS finance_charges,
        s.Discount AS discount,
        s.Allowance AS allowance,
        COALESCE(s.Discount, 0) + COALESCE(s.Allowance, 0) AS discounts_allowance,
        s.AgingAmount1 AS aging_amount_1,
        s.AgingAmount2 AS aging_amount_2,
        s.AgingAmount3 AS aging_amount_3,
        s.AgingAmount4 AS aging_amount_4,
        s.DueDate AS due_date,
        s.Status AS status,
        CAST(s.Void AS bit) AS void,
        CAST(s.Printed AS bit) AS printed
      FROM dbo.FinARStatements s
      INNER JOIN dbo.Customers c ON c.CustomerID = s.CustomerID
      LEFT JOIN dbo.FinARPeriods p ON p.FinARPeriodID = s.FinARPeriodID
      WHERE s.Void = 0
        AND ((@customer_id IS NOT NULL AND c.CustomerID = @customer_id)
          OR (@customer_id IS NULL AND @account_number IS NOT NULL AND c.AccountNumber = @account_number))
      ORDER BY COALESCE(s.StatementDate, s.ToDate, s.FromDate) DESC, s.FinARStatementID DESC;
    `);

  const customer = result.recordsets[0]?.[0] || null;
  if (!customer) throw Object.assign(new Error('Customer account was not found in Innovations.'), { code: 'customer_not_found' });
  return {
    customer: {
      innovations_customer_id: customer.innovations_customer_id,
      account_number: customer.account_number,
      name: customer.customer_name,
    },
    balance: {
      account_number: customer.account_number,
      credit_limit: customer.credit_limit,
      current_balance: customer.current_balance,
      last_statement_amount: customer.last_statement_amount,
      last_statement_date: customer.last_statement_date,
      last_payment_amount: customer.last_payment_amount,
      last_payment_date: customer.last_payment_date,
    },
    statements: (result.recordsets[1] || []).map(statementPayload),
    retrieved_at: new Date().toISOString(),
  };
}

async function getInnovationsCustomerInvoice(target, invoiceId) {
  const pool = await getSourcePool();
  const result = await pool.request()
    .input('invoice_id', invoiceId)
    .input('customer_id', target.innovationsCustomerId)
    .input('account_number', target.accountNumber || null)
    .input('order_lookup', target.orderLookup)
    .query(`
      SELECT TOP (1)
        i.InvoiceID AS id,
        i.InvoiceTime AS invoice_date,
        o.PatientID AS patient,
        i.Total AS total
      FROM dbo.Invoices i
      INNER JOIN dbo.Orders o ON o.OrderID = i.OrderID
      LEFT JOIN dbo.Customers bill_to ON bill_to.CustomerID = o.BillToID
      WHERE i.InvoiceID = @invoice_id
        AND COALESCE(i.Status, 0) <> 99
        AND (
          (@order_lookup = 'bill_to' AND @account_number IS NOT NULL AND bill_to.AccountNumber = @account_number)
          OR (@order_lookup <> 'bill_to' AND @customer_id IS NOT NULL AND o.CustomerID = @customer_id)
          OR (@order_lookup <> 'bill_to' AND @customer_id IS NULL AND @account_number IS NOT NULL AND o.CustomerAccount = @account_number)
          OR EXISTS (
            SELECT 1
            FROM dbo.FinARStatementItems si
            INNER JOIN dbo.FinARStatements ss ON ss.FinARStatementID = si.FinARStatementID
            INNER JOIN dbo.Customers c ON c.CustomerID = ss.CustomerID
            WHERE si.InvoiceID = i.InvoiceID
              AND si.HideFromStatement = 0
              AND ss.Void = 0
              AND ((@customer_id IS NOT NULL AND c.CustomerID = @customer_id)
                OR (@customer_id IS NULL AND @account_number IS NOT NULL AND c.AccountNumber = @account_number))
          )
        );

      SELECT
        il.LineNumber AS id,
        il.Description AS description,
        il.Quantity AS quantity,
        il.InvoicePrice AS unit_price,
        CAST(COALESCE(il.Quantity, 0) * COALESCE(il.InvoicePrice, 0) AS decimal(18, 2)) AS amount
      FROM dbo.InvoiceLines il
      WHERE il.InvoiceID = @invoice_id
        AND COALESCE(il.Suppressed, 0) = 0
        AND EXISTS (
          SELECT 1
          FROM dbo.Invoices i
          INNER JOIN dbo.Orders o ON o.OrderID = i.OrderID
          LEFT JOIN dbo.Customers bill_to ON bill_to.CustomerID = o.BillToID
          WHERE i.InvoiceID = il.InvoiceID
            AND COALESCE(i.Status, 0) <> 99
            AND (
              (@order_lookup = 'bill_to' AND @account_number IS NOT NULL AND bill_to.AccountNumber = @account_number)
              OR (@order_lookup <> 'bill_to' AND @customer_id IS NOT NULL AND o.CustomerID = @customer_id)
              OR (@order_lookup <> 'bill_to' AND @customer_id IS NULL AND @account_number IS NOT NULL AND o.CustomerAccount = @account_number)
              OR EXISTS (
                SELECT 1 FROM dbo.FinARStatementItems si
                INNER JOIN dbo.FinARStatements ss ON ss.FinARStatementID = si.FinARStatementID
                INNER JOIN dbo.Customers c ON c.CustomerID = ss.CustomerID
                WHERE si.InvoiceID = i.InvoiceID
                  AND si.HideFromStatement = 0 AND ss.Void = 0
                  AND ((@customer_id IS NOT NULL AND c.CustomerID = @customer_id)
                    OR (@customer_id IS NULL AND @account_number IS NOT NULL AND c.AccountNumber = @account_number))
              )
            )
        )
      ORDER BY il.LineNumber;
    `);
  const invoice = result.recordsets[0]?.[0] || null;
  if (!invoice) throw Object.assign(new Error('Invoice was not found for this customer.'), { code: 'invoice_not_found' });
  return {
    invoice: { ...invoice, total: nullableNumber(invoice.total) },
    lines: (result.recordsets[1] || []).map((line) => ({
      id: line.id ?? null,
      description: line.description || null,
      quantity: nullableNumber(line.quantity),
      unit_price: nullableNumber(line.unit_price),
      amount: nullableNumber(line.amount),
    })),
    retrieved_at: new Date().toISOString(),
  };
}

async function getInnovationsStaffInvoiceByNumber(invoiceId) {
  const pool = await getSourcePool();
  // Invoice.CustomerID identifies the billed party; Order.CustomerID is not
  // authoritative for an invoice. No statement, portal, WIP or date filter.
  const result = await pool.request().input('invoice_id', invoiceId).query(`
    SELECT TOP (2) i.InvoiceID AS id, i.InvoiceTime AS invoice_date, i.Total AS total,
      i.CustomerID AS customer_id, CAST(c.AccountNumber AS nvarchar(120)) AS account_number,
      c.CustomerName AS customer_name
    FROM dbo.Invoices i
    LEFT JOIN dbo.Customers c ON c.CustomerID = i.CustomerID
    WHERE i.InvoiceID = @invoice_id AND COALESCE(i.Status, 0) <> 99;

    SELECT TOP (1001) il.LineNumber AS id, il.Description AS description,
      il.Quantity AS quantity, il.InvoicePrice AS unit_price,
      CAST(il.Quantity * il.InvoicePrice AS decimal(18, 2)) AS amount
    FROM dbo.InvoiceLines il
    WHERE il.InvoiceID = @invoice_id AND COALESCE(il.Suppressed, 0) = 0
      AND EXISTS (SELECT 1 FROM dbo.Invoices i WHERE i.InvoiceID = il.InvoiceID AND COALESCE(i.Status, 0) <> 99)
    ORDER BY il.LineNumber;
  `);
  const headers = result.recordsets[0] || [];
  const invoice = headers[0];
  if (!invoice) throw Object.assign(new Error('No non-void Innovations invoice exists for that number. An active unposted job is not an invoice.'), { code: 'invoice_not_found' });
  if (headers.length !== 1 || Number(invoice.id) !== invoiceId || !positiveInteger(invoice.customer_id) || !invoice.account_number || !invoice.customer_name) {
    throw Object.assign(new Error('The invoice or billed customer could not be identified uniquely.'), { code: 'invoice_identity_invalid' });
  }
  const rows = result.recordsets[1] || [];
  if (!rows.length || rows.length > 1000) throw Object.assign(new Error('Complete itemized invoice lines are unavailable.'), { code: 'invoice_lines_unavailable' });
  const lines = rows.map((line) => ({
    id: line.id ?? null,
    description: line.description || null,
    quantity: nullableNumber(line.quantity),
    unit_price: nullableNumber(line.unit_price),
    amount: nullableNumber(line.amount),
  }));
  if (lines.some(line => line.quantity == null || line.unit_price == null || line.amount == null)) {
    throw Object.assign(new Error('An invoice line has incomplete quantity or pricing.'), { code: 'invoice_lines_invalid' });
  }
  return {
    source_status: 'live',
    invoice: { id: invoice.id, invoice_date: invoice.invoice_date, total: nullableNumber(invoice.total) },
    customer: { innovations_customer_id: Number(invoice.customer_id), account_number: invoice.account_number, name: invoice.customer_name },
    lines,
    retrieved_at: new Date().toISOString(),
  };
}

async function getInnovationsCustomerStatement(target, statementId) {
  const pool = await getSourcePool();
  const result = await pool.request()
    .input('statement_id', statementId)
    .input('customer_id', target.innovationsCustomerId)
    .input('account_number', target.accountNumber || null)
    .query(`
      SELECT TOP (1)
        s.FinARStatementID AS id,
        CAST(c.AccountNumber AS nvarchar(120)) AS account_number,
        c.CustomerName AS customer_name,
        s.StatementDate AS statement_date,
        s.FromDate AS period_start,
        COALESCE(s.ToDate, p.PeriodEnd) AS period_end,
        c.VolumeDiscount AS volume_discount,
        s.OpeningBalance AS opening_balance,
        s.Transactions AS transactions,
        s.ClosingBalance AS closing_balance,
        s.Payments AS payments,
        s.FinanceCharges AS finance_charges,
        s.Discount AS discount,
        s.Allowance AS allowance,
        COALESCE(s.Discount, 0) + COALESCE(s.Allowance, 0) AS discounts_allowance,
        s.AgingAmount1 AS aging_amount_1,
        s.AgingAmount2 AS aging_amount_2,
        s.AgingAmount3 AS aging_amount_3,
        s.AgingAmount4 AS aging_amount_4,
        s.DueDate AS due_date,
        s.Status AS status,
        CAST(s.Void AS bit) AS void,
        CAST(s.Printed AS bit) AS printed
      FROM dbo.FinARStatements s
      INNER JOIN dbo.Customers c ON c.CustomerID = s.CustomerID
      LEFT JOIN dbo.FinARPeriods p ON p.FinARPeriodID = s.FinARPeriodID
      WHERE s.FinARStatementID = @statement_id
        AND s.Void = 0
        AND ((@customer_id IS NOT NULL AND c.CustomerID = @customer_id)
          OR (@customer_id IS NULL AND @account_number IS NOT NULL AND c.AccountNumber = @account_number));

      SELECT
        i.FinARStatementItemID AS id,
        i.FinARStatementID AS statement_id,
        COALESCE(t.OrderTypeName, CONVERT(nvarchar(50), i.OrderType)) AS order_type_name,
        i.InvoiceID AS invoice_id,
        i.OrderID AS order_id,
        i.Reference AS reference,
        i.Patient AS patient,
        i.PaymentMethod AS payment_method,
        i.PostDate AS post_date,
        i.Amount AS amount
      FROM dbo.FinARStatementItems i
      INNER JOIN dbo.FinARStatements s ON s.FinARStatementID = i.FinARStatementID
      INNER JOIN dbo.Customers c ON c.CustomerID = s.CustomerID
      LEFT JOIN dbo.OrderTypes t ON t.OrderType = i.OrderType
      WHERE i.FinARStatementID = @statement_id
        AND i.HideFromStatement = 0
        AND s.Void = 0
        AND ((@customer_id IS NOT NULL AND c.CustomerID = @customer_id)
          OR (@customer_id IS NULL AND @account_number IS NOT NULL AND c.AccountNumber = @account_number))
      ORDER BY i.PostDate ASC, i.FinARStatementItemID ASC;
    `);
  const statement = result.recordsets[0]?.[0] || null;
  if (!statement) throw Object.assign(new Error('Statement was not found for this customer.'), { code: 'statement_not_found' });
  return {
    statement: statementPayload(statement),
    lines: (result.recordsets[1] || []).map(statementLinePayload),
    retrieved_at: new Date().toISOString(),
  };
}

async function getInnovationsCustomerOrders(target, args) {
  if (!target.accountNumber) {
    throw Object.assign(new Error('Order lookup requires an LMS account number.'), { code: 'account_number_missing' });
  }

  const pool = await getSourcePool();
  const result = await pool.request()
    .input('customer_id', target.innovationsCustomerId)
    .input('account_number', target.accountNumber)
    .input('order_lookup', target.orderLookup)
    .query(CUSTOMER_ORDER_STATUS_QUERY);

  return {
    account_number: target.accountNumber,
    order_lookup: target.orderLookup,
    orders: (result.recordset || []).map(orderPayload),
    retrieved_at: new Date().toISOString(),
  };
}

// Customer-facing tracking links: match on the shipping method name and prefill
// the carrier's tracking page with the number. Unknown carriers return null and
// the portal falls back to showing the bare tracking number.
const TRACKING_URL_TEMPLATES = [
  { match: /fedex/i, url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}` },
  { match: /dhl/i, url: (n) => `https://www.dhl.com/en/express/tracking.html?AWB=${encodeURIComponent(n)}` },
  { match: /ups/i, url: (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}` },
  { match: /usps/i, url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(n)}` },
  { match: /amerijet/i, url: (n) => `https://www.amerijet.com/track-shipment/?tracking=${encodeURIComponent(n)}` },
];

function trackingUrlFor(shippingMethodName, trackingNumber) {
  const number = String(trackingNumber || '').trim();
  if (!number) return null;
  const method = String(shippingMethodName || '');
  const carrier = TRACKING_URL_TEMPLATES.find((entry) => entry.match.test(method));
  return carrier ? carrier.url(number) : null;
}

async function getOptilensCustomerDeliveries(target, args) {
  if (!target.accountNumber) {
    throw Object.assign(new Error('OptiLens delivery lookup requires an account number.'), { code: 'account_number_missing' });
  }
  // Portal contract: open shipments always show, regardless of age; closed
  // shipments remain visible for 45 days (or the caller's closed_since), then
  // drop off.
  const today = new Date();
  const closedFloor = new Date(today);
  closedFloor.setDate(closedFloor.getDate() - 45);
  const closedSince = dateOnly(args.closed_since) || dateOnly(args.from_date) || closedFloor.toISOString().slice(0, 10);
  const pool = await getAppPool();
  const result = await pool.request()
    .input('account_number', target.accountNumber)
    .input('closed_since', closedSince)
    .query(`
      SELECT TOP (100)
        s.shipment_session_id,
        s.source_shipment_id,
        s.customer_account,
        s.app_status,
        s.source_shipped,
        s.started_at,
        s.closed_at,
        s.reopened_at,
        s.last_edited_at,
        s.legacy_delivery_no,
        s.tracking_number,
        s.shipping_method_name,
        s.source_item_count,
        s.source_synced_at,
        COUNT(i.shipment_session_item_id) AS item_count
      FROM delivery.shipment_sessions s
      LEFT JOIN delivery.shipment_session_items i
        ON i.shipment_session_id = s.shipment_session_id AND i.removed_at IS NULL
      WHERE s.customer_account = @account_number
        AND (s.closed_at IS NULL OR s.closed_at >= TRY_CONVERT(date, @closed_since))
      GROUP BY
        s.shipment_session_id, s.source_shipment_id, s.customer_account,
        s.app_status, s.source_shipped, s.started_at, s.closed_at,
        s.reopened_at, s.last_edited_at, s.legacy_delivery_no,
        s.tracking_number, s.shipping_method_name, s.source_item_count,
        s.source_synced_at
      ORDER BY (CASE WHEN s.closed_at IS NULL THEN 0 ELSE 1 END), COALESCE(s.closed_at, s.started_at) DESC;
    `);

  const sessions = result.recordset || [];

  // The portal expands each shipment to show the orders it contains.
  const itemsResult = await pool.request()
    .input('account_number', target.accountNumber)
    .input('closed_since', closedSince)
    .query(`
      SELECT
        i.shipment_session_id,
        i.source_order_id,
        i.invoice_number,
        i.price,
        i.patient_name,
        i.item_state
      FROM delivery.shipment_session_items i
      INNER JOIN delivery.shipment_sessions s ON s.shipment_session_id = i.shipment_session_id
      WHERE s.customer_account = @account_number
        AND (s.closed_at IS NULL OR s.closed_at >= TRY_CONVERT(date, @closed_since))
        AND i.removed_at IS NULL
      ORDER BY i.created_at;
    `);

  const itemsBySession = new Map();
  for (const item of itemsResult.recordset || []) {
    const key = String(item.shipment_session_id);
    if (!itemsBySession.has(key)) itemsBySession.set(key, []);
    itemsBySession.get(key).push({
      order_id: item.source_order_id,
      rx_number: null,
      patient: item.patient_name,
      description: item.invoice_number ? `Invoice ${item.invoice_number}` : null,
      invoice_id: item.invoice_number ?? null,
      amount: nullableNumber(item.price),
      quantity: null,
      status_name: item.item_state,
    });
  }

  // Sessions synced from Innovations often have no locally-scanned items yet —
  // their lines live in the source system (that's also what the delivery
  // checklist shows and how buildShipmentItems() in server.js fetches them
  // for the admin view). Fall back to source shipment items per shipment ID.
  // A single unfiltered account-wide query (no shipmentId) previously landed
  // here, capped at TOP(250) ordered oldest-first — for any account with
  // more than ~250 shipment items ever recorded, that returns only ancient
  // rows and never reaches a recent shipment, so every current delivery
  // silently rendered with zero items on the customer portal even though the
  // exact same data is one shipmentId-scoped query away (proven by the admin
  // path, which always passes shipmentId and always works).
  const sessionsNeedingSourceItems = sessions.filter(
    (session) => session.source_shipment_id && !itemsBySession.has(String(session.shipment_session_id)),
  );
  const sourceItemsByShipment = new Map();
  const uniqueSourceShipmentIds = [...new Set(sessionsNeedingSourceItems.map((session) => session.source_shipment_id))];
  if (uniqueSourceShipmentIds.length) {
    const { listShipmentItems } = require('./source-innovations');
    await Promise.all(uniqueSourceShipmentIds.map(async (shipmentId) => {
      try {
        const sourceItems = await listShipmentItems({ customerAccount: target.accountNumber, shipmentId });
        sourceItemsByShipment.set(String(shipmentId), (sourceItems || []).map((item) => ({
          order_id: item.orderId,
          rx_number: item.rxNumber ?? null,
          patient: item.patientName ?? null,
          description: [item.orderTypeName, item.invoiceNumber ? `Invoice ${item.invoiceNumber}` : null].filter(Boolean).join(' · ') || null,
          invoice_id: item.invoiceNumber ?? null,
          amount: nullableNumber(item.price),
          quantity: null,
          status_name: item.sourceShipped ? 'Shipped' : 'In shipment',
        })));
      } catch {
        // Source lookup is best-effort — this shipment still renders with its count.
      }
    }));
  }

  return {
    account_number: target.accountNumber,
    closed_since: closedSince,
    deliveries: sessions.map((session) => ({
      ...session,
      tracking_url: trackingUrlFor(session.shipping_method_name, session.tracking_number),
      orders: itemsBySession.get(String(session.shipment_session_id))
        || (session.source_shipment_id ? sourceItemsByShipment.get(String(session.source_shipment_id)) : null)
        || [],
    })),
    retrieved_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// All-customer (staff) operations
//
// `innovations.all_orders` and `optilens.all_deliveries` feed the website's
// Admin > Orders > Active Rx and Shipments tabs. They are the same reads as the
// per-customer operations above with the customer filter removed, and every row
// carries its customer. They are read-only, take no customer input, and the
// website edge function only queues them for staff.
// ---------------------------------------------------------------------------

const ALL_ORDER_ROW_CAP = 5000;
const ALL_DELIVERY_ROW_CAP = 2000;
// The gateway rejects responses over 1 MB. Stay well under it and flag the
// answer as truncated instead of failing.
const RESPONSE_BUDGET_BYTES = 800 * 1024;
const IN_LIST_CHUNK = 1000;

/** Keeps leading rows until the JSON budget is spent. Rows are ordered newest/most important first. */
function fitToBudget(rows, budgetBytes = RESPONSE_BUDGET_BYTES) {
  let used = 0;
  const kept = [];
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (used + size > budgetBytes) return { rows: kept, truncated: true };
    used += size;
    kept.push(row);
  }
  return { rows: kept, truncated: false };
}

const text = (value) => (value == null || value === '' ? null : String(value));

function allOrderPayload(row) {
  return {
    order_id: row.order_id ?? null,
    invoice_id: row.invoice_id ?? null,
    rx_number: text(row.rx_number),
    patient: text(row.patient),
    received_at: row.received_at ?? null,
    promise_date: row.promise_date ?? null,
    status_name: text(row.status_name),
    account_number: text(row.account_number),
    customer_name: text(row.customer_name),
  };
}

// Same active-WIP rules as CUSTOMER_ORDER_STATUS_QUERY (active GenStatus Rx/stock
// jobs, plus valid shipments made today) with no customer filter. The customer is
// the order's own account, not the Bill To payer. Keep the two queries' WIP rules
// in step; a test compares them.
const ALL_ORDER_STATUS_QUERY = `
  WITH wip AS (
    SELECT
      a.OrderID AS order_id,
      a.CustomerOrdReference AS rx_number,
      a.PatientID AS patient,
      a.ReceivedTime AS received_at,
      a.PromisedTime AS promise_date,
      a.CurrentStatusID AS current_status_id,
      a.CustomerID AS customer_id,
      a.CustomerAccount AS account_number
    FROM dbo.Orders a
    INNER JOIN dbo.GenStatus b ON b.GenStatus = a.GenStatus
    WHERE b.Active = 1
      AND a.JobID IS NOT NULL
      AND a.JobID <> ''
      AND a.OrderType IN (1, 3)

    UNION

    SELECT
      a.SerialNum AS order_id,
      b.CustomerOrdReference AS rx_number,
      b.PatientID AS patient,
      CAST(CONCAT(CONVERT(varchar, a.RxDate, 120), ' ', CONVERT(varchar, a.RxTime, 108)) AS datetimeoffset) AS received_at,
      b.PromisedTime AS promise_date,
      a.TermCode AS current_status_id,
      b.CustomerID AS customer_id,
      b.CustomerAccount AS account_number
    FROM dbo.RxArchive a
    INNER JOIN dbo.Orders b ON b.OrderID = a.SerialNum
    WHERE a.ShipDate = CAST(SYSDATETIME() AS date)
      AND a.TermCode IN (
        SELECT StatusItemID
        FROM dbo.StatusItems
        WHERE Terminating = 1
          AND Cancellation = 0
      )
  )
  SELECT TOP (@max_rows)
    wip.order_id,
    wip.rx_number,
    wip.patient,
    wip.received_at,
    wip.promise_date,
    invoice.InvoiceID AS invoice_id,
    COALESCE(NULLIF(status_translation.TranslationText, ''), status_items.StatusItemName) AS status_name,
    COALESCE(CAST(wip.account_number AS nvarchar(120)), CAST(customer.AccountNumber AS nvarchar(120))) AS account_number,
    customer.CustomerName AS customer_name
  FROM wip
  LEFT JOIN dbo.Customers customer ON customer.CustomerID = wip.customer_id
  OUTER APPLY (
    SELECT TOP (1) i.InvoiceID
    FROM dbo.Invoices i
    WHERE i.OrderID = wip.order_id
      AND COALESCE(i.Status, 0) <> 99
    ORDER BY i.InvoiceID DESC
  ) invoice
  LEFT JOIN dbo.StatusItems status_items ON status_items.StatusItemID = wip.current_status_id
  OUTER APPLY (
    SELECT TOP (1) t.TranslationText
    FROM dbo.Translations t
    INNER JOIN dbo.Locales l ON l.LocaleID = t.LocaleID
    WHERE t.ItemID = status_items.StatusItemID
      AND t.TypeID = 19
      AND l.ShortName IN ('en', 'en-us')
    ORDER BY t.LocaleID
  ) status_translation
  WHERE (@from_date IS NULL OR wip.received_at >= TRY_CONVERT(date, @from_date))
    AND (@to_date IS NULL OR wip.received_at < DATEADD(day, 1, TRY_CONVERT(date, @to_date)))
  ORDER BY wip.received_at DESC, wip.order_id DESC;
`;

async function getInnovationsAllOrders(args) {
  const pool = await getSourcePool();
  const result = await pool.request()
    .input('max_rows', ALL_ORDER_ROW_CAP + 1)
    .input('from_date', dateOnly(args.from_date))
    .input('to_date', dateOnly(args.to_date))
    .query(ALL_ORDER_STATUS_QUERY);
  const rows = result.recordset || [];
  const hitCap = rows.length > ALL_ORDER_ROW_CAP;
  const fitted = fitToBudget(rows.slice(0, ALL_ORDER_ROW_CAP).map(allOrderPayload));
  return {
    orders: fitted.rows,
    retrieved_at: new Date().toISOString(),
    source_status: 'live',
    truncated: hitCap || fitted.truncated,
  };
}

// Runs `buildSql(placeholders)` once per chunk of `values`, each bound as a
// parameter (never concatenated), and joins the rows.
async function queryInChunks(pool, values, buildSql) {
  const rows = [];
  for (let start = 0; start < values.length; start += IN_LIST_CHUNK) {
    const chunk = values.slice(start, start + IN_LIST_CHUNK);
    const request = pool.request();
    chunk.forEach((value, index) => request.input(`v${index}`, value));
    const result = await request.query(buildSql(chunk.map((_, index) => `@v${index}`).join(', ')));
    rows.push(...(result.recordset || []));
  }
  return rows;
}

const ALL_DELIVERY_FILTER = `
  (
    (@include_open = 1 AND s.closed_at IS NULL)
    OR s.closed_at >= TRY_CONVERT(date, @closed_since)
  )
  AND (@from_date IS NULL OR s.started_at >= TRY_CONVERT(date, @from_date))
  AND (@to_date IS NULL OR s.started_at < DATEADD(day, 1, TRY_CONVERT(date, @to_date)))
`;

function allDeliveryInputs(request, filter) {
  return request
    .input('include_open', filter.includeOpen ? 1 : 0)
    .input('closed_since', filter.closedSince)
    .input('from_date', filter.fromDate)
    .input('to_date', filter.toDate);
}

async function getOptilensAllDeliveries(args) {
  // Same contract as the customer portal: open shipments always show; closed
  // ones from `closed_since` (default 45 days back).
  const closedFloor = new Date();
  closedFloor.setDate(closedFloor.getDate() - 45);
  const filter = {
    includeOpen: args.include_open === true,
    closedSince: dateOnly(args.closed_since) || closedFloor.toISOString().slice(0, 10),
    fromDate: dateOnly(args.from_date),
    toDate: dateOnly(args.to_date),
  };

  const appPool = await getAppPool();
  const sessionsResult = await allDeliveryInputs(appPool.request(), filter)
    .input('max_rows', ALL_DELIVERY_ROW_CAP + 1)
    .query(`
      SELECT TOP (@max_rows)
        s.shipment_session_id,
        s.source_shipment_id,
        s.customer_account,
        s.app_status,
        s.started_at,
        s.closed_at,
        s.tracking_number,
        s.shipping_method_name,
        s.source_item_count,
        COUNT(i.shipment_session_item_id) AS item_count
      FROM delivery.shipment_sessions s
      LEFT JOIN delivery.shipment_session_items i
        ON i.shipment_session_id = s.shipment_session_id AND i.removed_at IS NULL
      WHERE ${ALL_DELIVERY_FILTER}
      GROUP BY
        s.shipment_session_id, s.source_shipment_id, s.customer_account,
        s.app_status, s.started_at, s.closed_at, s.tracking_number,
        s.shipping_method_name, s.source_item_count
      ORDER BY (CASE WHEN s.closed_at IS NULL THEN 0 ELSE 1 END), COALESCE(s.closed_at, s.started_at) DESC;
    `);
  const allSessions = sessionsResult.recordset || [];
  const hitCap = allSessions.length > ALL_DELIVERY_ROW_CAP;
  const sessions = allSessions.slice(0, ALL_DELIVERY_ROW_CAP);

  // Contents scanned in the delivery app.
  const localItemsResult = await allDeliveryInputs(appPool.request(), filter).query(`
    SELECT
      i.shipment_session_id,
      i.source_order_id,
      i.invoice_number,
      i.patient_name,
      i.item_state
    FROM delivery.shipment_session_items i
    INNER JOIN delivery.shipment_sessions s ON s.shipment_session_id = i.shipment_session_id
    WHERE ${ALL_DELIVERY_FILTER}
      AND i.removed_at IS NULL
    ORDER BY i.created_at;
  `);
  const localBySession = new Map();
  for (const item of localItemsResult.recordset || []) {
    const key = String(item.shipment_session_id);
    if (!localBySession.has(key)) localBySession.set(key, []);
    localBySession.get(key).push(item);
  }

  // Sessions synced from Innovations often have nothing scanned locally yet; their
  // lines live in the source shipment (as in the per-customer operation).
  const sourceShipmentIds = [...new Set(sessions
    .filter((s) => positiveInteger(s.source_shipment_id) && !localBySession.has(String(s.shipment_session_id)))
    .map((s) => positiveInteger(s.source_shipment_id)))];
  const localOrderIds = [...new Set([...localBySession.values()].flat()
    .map((item) => positiveInteger(item.source_order_id)).filter(Boolean))];

  const sourcePool = sessions.length ? await getSourcePool() : null;
  const sourceRows = sourceShipmentIds.length
    ? await queryInChunks(sourcePool, sourceShipmentIds, (ids) => `
        SELECT
          si.ShipmentID AS shipment_id,
          si.OrderID AS order_id,
          CAST(o.CustomerAccount AS nvarchar(120)) AS account_number,
          c.CustomerName AS customer_name,
          o.CustomerOrdReference AS rx_number,
          o.PatientID AS patient,
          o.ReceivedTime AS received_at,
          ot.OrderTypeName AS order_type_name,
          inv.InvoiceID AS invoice_id,
          s.Shipped AS source_shipped
        FROM dbo.ShipmentItems si
        INNER JOIN dbo.Shipments s ON s.ShipmentID = si.ShipmentID
        LEFT JOIN dbo.Orders o ON o.OrderID = si.OrderID
        LEFT JOIN dbo.Customers c ON c.CustomerID = o.CustomerID
        LEFT JOIN dbo.OrderTypes ot ON ot.OrderType = o.OrderType
        OUTER APPLY (
          SELECT TOP (1) i.InvoiceID
          FROM dbo.Invoices i
          WHERE i.OrderID = si.OrderID AND COALESCE(i.Status, 0) <> 99
          ORDER BY i.InvoiceID DESC
        ) inv
        WHERE si.ShipmentID IN (${ids})
        ORDER BY si.ShipmentItemID;
      `)
    : [];
  const sourceByShipment = new Map();
  for (const row of sourceRows) {
    const key = String(row.shipment_id);
    if (!sourceByShipment.has(key)) sourceByShipment.set(key, []);
    sourceByShipment.get(key).push(row);
  }

  // Customer, Rx and received time for scanned items come from the order itself.
  const orderRows = localOrderIds.length
    ? await queryInChunks(sourcePool, localOrderIds, (ids) => `
        SELECT
          o.OrderID AS order_id,
          CAST(o.CustomerAccount AS nvarchar(120)) AS account_number,
          c.CustomerName AS customer_name,
          o.CustomerOrdReference AS rx_number,
          o.ReceivedTime AS received_at
        FROM dbo.Orders o
        LEFT JOIN dbo.Customers c ON c.CustomerID = o.CustomerID
        WHERE o.OrderID IN (${ids});
      `)
    : [];
  const orderById = new Map(orderRows.map((row) => [String(row.order_id), row]));

  // A shipment's own account is the fallback customer for lines the order lookup could not place.
  const fallbackAccounts = [...new Set(sessions.map((s) => text(s.customer_account)).filter(Boolean))];
  const fallbackRows = fallbackAccounts.length
    ? await queryInChunks(sourcePool, fallbackAccounts, (ids) => `
        SELECT CAST(AccountNumber AS nvarchar(120)) AS account_number, CustomerName AS customer_name
        FROM dbo.Customers
        WHERE CAST(AccountNumber AS nvarchar(120)) IN (${ids});
      `)
    : [];
  const nameByAccount = new Map(fallbackRows.map((row) => [String(row.account_number), row.customer_name]));

  const deliveries = sessions.map((session) => {
    const key = String(session.shipment_session_id);
    const fallbackAccount = text(session.customer_account);
    const fallbackName = fallbackAccount ? text(nameByAccount.get(fallbackAccount)) : null;

    let orders;
    if (localBySession.has(key)) {
      orders = localBySession.get(key).map((item) => {
        const order = orderById.get(String(positiveInteger(item.source_order_id))) || {};
        return {
          order_id: item.source_order_id ?? null,
          invoice_id: item.invoice_number ?? null,
          rx_number: text(order.rx_number),
          patient: text(item.patient_name),
          description: item.invoice_number ? `Invoice ${item.invoice_number}` : null,
          quantity: null,
          status_name: text(item.item_state),
          received_at: order.received_at ?? null,
          account_number: text(order.account_number) || fallbackAccount,
          customer_name: text(order.customer_name) || fallbackName,
        };
      });
    } else {
      orders = (sourceByShipment.get(String(session.source_shipment_id)) || []).map((row) => ({
        order_id: row.order_id ?? null,
        invoice_id: row.invoice_id ?? null,
        rx_number: text(row.rx_number),
        patient: text(row.patient),
        description: text(row.order_type_name),
        quantity: null,
        status_name: row.source_shipped ? 'Shipped' : 'In shipment',
        received_at: row.received_at ?? null,
        account_number: text(row.account_number) || fallbackAccount,
        customer_name: text(row.customer_name) || fallbackName,
      }));
    }

    return {
      shipment_session_id: key,
      source_shipment_id: session.source_shipment_id ?? null,
      app_status: session.app_status ?? null,
      started_at: session.started_at ?? null,
      closed_at: session.closed_at ?? null,
      tracking_number: text(session.tracking_number),
      tracking_url: trackingUrlFor(session.shipping_method_name, session.tracking_number),
      shipping_method_name: text(session.shipping_method_name),
      item_count: orders.length || nullableNumber(session.item_count) || nullableNumber(session.source_item_count) || 0,
      orders,
    };
  });

  const fitted = fitToBudget(deliveries);
  return {
    deliveries: fitted.rows,
    retrieved_at: new Date().toISOString(),
    source_status: 'live',
    truncated: hitCap || fitted.truncated,
  };
}

async function dispatch(request) {
  const normalized = normalizeRequest(request);
  if (normalized.operation === 'innovations.customer_account') return getInnovationsCustomerAccount(normalized.target);
  if (normalized.operation === 'innovations.customer_statement') {
    return getInnovationsCustomerStatement(normalized.target, positiveInteger(normalized.args.statement_id));
  }
  if (normalized.operation === 'innovations.customer_invoice') {
    return getInnovationsCustomerInvoice(normalized.target, positiveInteger(normalized.args.invoice_id));
  }
  if (normalized.operation === 'innovations.customer_orders') {
    return getInnovationsCustomerOrders(normalized.target, normalized.args);
  }
  if (normalized.operation === 'innovations.staff_invoice_by_number') return getInnovationsStaffInvoiceByNumber(normalized.args.invoice_id);
  if (normalized.operation === 'innovations.all_orders') return getInnovationsAllOrders(normalized.args);
  if (normalized.operation === 'optilens.all_deliveries') return getOptilensAllDeliveries(normalized.args);
  return getOptilensCustomerDeliveries(normalized.target, normalized.args);
}

module.exports = { OPERATIONS, ALL_CUSTOMER_OPERATIONS, ALL_ORDER_STATUS_QUERY, allOrderPayload, fitToBudget, dispatch, normalizeRequest, positiveInteger, dateOnly, statementPayload, statementLinePayload, orderPayload, CUSTOMER_ORDER_STATUS_QUERY };
