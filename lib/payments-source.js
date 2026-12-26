'use strict';

// Read-only view of customers, open invoices and receipts in Innovations. SELECT only.
const sql = require('mssql');
const { CURRENCIES, hasReceiptNumber } = require('./payments-model');

const PAYABLE_TYPES = [1, 2, 3]; // the only invoice types Innovations has ever allocated receipts to
const receiptColumns = `p.FinARPaymentID AS id, p.CustomerID AS customerId, c.AccountNumber AS account, c.CustomerName AS customer,
  c.CurrencyID AS currencyId, CONVERT(char(10), p.PaymentDate, 23) AS date, CONVERT(varchar(40), p.Amount, 2) AS amount,
  CONVERT(varchar(40), p.Discount, 2) AS discount, CONVERT(varchar(40), p.Allowance, 2) AS allowance,
  p.PaymentMethod AS methodCode, p.ReferenceNumber AS reference, p.Comments AS comments, p.Pending AS pending, p.FinARStatus AS sourceStatus,
  p.ReversalID AS reversalId, p.FinARReversalTypeID AS reversalTypeId,
  -- Innovations leaves the original untouched when it is reversed; only the reversing entry points back.
  (SELECT MIN(r.FinARPaymentID) FROM dbo.FinARPayments r WHERE r.ReversalID = p.FinARPaymentID) AS reversedById,
  p.LastUpdated AS lastUpdated`;

// `where` and `top` are fixed strings from this module or qbo-payment-service, never request input.
async function readReceipts(request, where, { top = '', order = 'p.PaymentDate DESC, p.FinARPaymentID DESC' } = {}) {
  const { recordsets } = await request.query(`
    SELECT ${top} ${receiptColumns}
    INTO #paymentReceipts
    FROM dbo.FinARPayments p LEFT JOIN dbo.Customers c ON c.CustomerID = p.CustomerID
    WHERE ${where}
    ORDER BY ${order};
    SELECT * FROM #paymentReceipts ORDER BY date DESC, id DESC;
    SELECT l.FinARPaymentID AS paymentId, l.InvoiceID AS invoiceNumber, CONVERT(varchar(40), l.AmountPaid, 2) AS amount
    FROM dbo.FinARPaymentLinks l JOIN #paymentReceipts p ON p.id = l.FinARPaymentID;
    DROP TABLE #paymentReceipts;`);
  const [rows = [], links = []] = recordsets;
  const byPayment = new Map();
  for (const link of links) {
    const key = String(link.paymentId);
    if (!byPayment.has(key)) byPayment.set(key, []);
    byPayment.get(key).push({ invoiceNumber: link.invoiceNumber == null ? null : String(link.invoiceNumber), amount: link.amount });
  }
  return rows.map((row) => ({ ...row, id: String(row.id), currency: CURRENCIES[row.currencyId] || null, allocations: byPayment.get(String(row.id)) || [] }));
}

function createPaymentsSource(getPool) {
  const request = async () => (await getPool()).request();
  const customerColumns = `CustomerID AS customerId, AccountNumber AS account, CustomerName AS name, CurrencyID AS currencyId`;
  const customer = (row) => row && ({ customerId: row.customerId, account: row.account, name: row.name, currency: CURRENCIES[row.currencyId] || null });
  return {
    async searchCustomers(search) {
      const term = String(search || '').trim().slice(0, 80).replace(/[[\]%_]/g, (c) => `[${c}]`);
      if (term.length < 2) return [];
      const { recordset } = await (await request()).input('term', sql.NVarChar(200), `%${term}%`).query(`
        SELECT TOP (20) ${customerColumns} FROM dbo.Customers
        WHERE IsActive = 1 AND (CustomerName LIKE @term OR AccountNumber LIKE @term) ORDER BY CustomerName`);
      return recordset.map(customer);
    },
    async getCustomer(customerId) {
      const { recordset } = await (await request()).input('id', sql.Int, customerId).query(`SELECT ${customerColumns} FROM dbo.Customers WHERE CustomerID = @id AND IsActive = 1`);
      return customer(recordset[0]) || null;
    },
    async openInvoices(customerId) {
      const { recordset } = await (await request()).input('id', sql.Int, customerId).query(`
        SELECT TOP (500) InvoiceID AS invoiceId, CONVERT(char(10), MIN(InvoiceTime), 23) AS date, MIN(Patient) AS patient,
          CONVERT(varchar(20), CONVERT(decimal(14,2), SUM(Total))) AS total, CONVERT(varchar(20), CONVERT(decimal(14,2), SUM(PaymentAmount))) AS paid,
          CONVERT(varchar(20), CONVERT(decimal(14,2), SUM(AmountDue))) AS amountDue
        FROM dbo.FinAROpenItems WHERE CustomerID = @id AND InvoiceID IS NOT NULL AND InvoiceType IN (${PAYABLE_TYPES.join(',')})
        GROUP BY InvoiceID HAVING SUM(AmountDue) > 0 ORDER BY MIN(InvoiceTime), InvoiceID`);
      return recordset;
    },
    async receiptById(id) {
      if (!/^\d{1,9}$/.test(String(id))) return null;
      return (await readReceipts((await request()).input('id', sql.Int, Number(id)), 'p.FinARPaymentID = @id'))[0] || null;
    },
    async receiptsByNumber(receiptNo, number) {
      const rows = await readReceipts((await request()).input('number', sql.NVarChar(60), `%${number}%`), '(p.ReferenceNumber LIKE @number OR p.Comments LIKE @number)');
      return rows.filter((row) => hasReceiptNumber(row.reference, receiptNo) || hasReceiptNumber(row.comments, receiptNo));
    },
    async similarReceipts({ customerId, amount, paymentDate }) {
      return readReceipts((await request()).input('customer', sql.Int, customerId).input('amount', sql.Decimal(12, 2), amount).input('date', sql.VarChar(10), paymentDate),
        `p.CustomerID = @customer AND p.Amount = @amount AND p.ReversalID IS NULL
         AND CONVERT(date, p.PaymentDate) BETWEEN DATEADD(day, -7, CONVERT(date, @date)) AND DATEADD(day, 7, CONVERT(date, @date))`, { top: 'TOP (20)' });
    },
    async recentReceipts({ from, limit = 100 }) {
      return readReceipts((await request()).input('from', sql.VarChar(10), from).input('take', sql.Int, limit), 'CONVERT(date, p.PaymentDate) >= CONVERT(date, @from)', { top: 'TOP (@take)' });
    }
  };
}

module.exports = { createPaymentsSource, readReceipts };
