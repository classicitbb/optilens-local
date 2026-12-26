'use strict';

const { buildReview, cents, dateOnly } = require('./qbo-payment-review');
const { readReceipts } = require('./payments-source');
const MAX_RECEIPTS = 100;
const MAX_INVOICES = 3000;
// One lookup per invoice ran past the two-minute limit on live data.
const INVOICE_BATCH = 100;
function dateParameter(value, fallback) {
  const text = value || fallback;
  const parsed = new Date(`${text}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) throw Object.assign(new Error('Use a valid YYYY-MM-DD date.'), { statusCode: 400 });
  return text;
}
function reviewWindow({ from, to, limit } = {}) {
  const calendarDate = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Barbados', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const today = calendarDate(new Date());
  const start = calendarDate(new Date(Date.now() - 90 * 86400000));
  const window = { from: dateParameter(from, start), to: dateParameter(to, today), limit: limit == null || limit === '' ? 50 : Number(limit) };
  if (window.from > window.to || (Date.parse(window.to) - Date.parse(window.from)) / 86400000 > 366) throw Object.assign(new Error('Choose an ordered receipt date range of at most 366 days.'), { statusCode: 400 });
  if (!Number.isInteger(window.limit) || window.limit < 1 || window.limit > MAX_RECEIPTS) throw Object.assign(new Error('Receipt limit must be between 1 and 100.'), { statusCode: 400 });
  return window;
}
async function sourceReceipts(pool, window) {
  const request = pool.request().input('from', window.from).input('to', window.to).input('take', window.limit + 1);
  // The shared projection excludes payment instrument, card and expiry fields.
  const rows = await readReceipts(request, `CONVERT(date, p.PaymentDate) BETWEEN CONVERT(date, @from) AND CONVERT(date, @to)`, { top: 'TOP (@take)' });
  return { truncated: rows.length > window.limit, rows: rows.slice(0, window.limit) };
}
async function readPages(connection, resource) {
  const rows = [];
  for (let start = 1; start <= 10000; start += 1000) {
    const result = await connection.query(`SELECT * FROM ${resource} ORDERBY Id STARTPOSITION ${start} MAXRESULTS 1000`);
    const page = result[resource] || [];
    rows.push(...page);
    if (page.length < 1000) return { rows, complete: true };
  }
  return { rows, complete: false };
}
// QuickBooks payments dated in the window that no Innovations receipt accounts for.
function quickbooksOnly(rows, payments, window) {
  const claimed = new Set(rows.map((row) => row.qboPaymentId).filter(Boolean));
  const described = new Set(rows.flatMap((row) => [cents(row.amount), cents(row.amount) + cents(row.discount)].map((amount) => `${row.qboCustomerId}|${amount}|${row.date}`)));
  return payments.filter((payment) => {
    const date = dateOnly(payment.TxnDate), amount = cents(payment.TotalAmt);
    // Zero-value payments only apply existing credits; no money was received.
    return amount > 0 && date >= window.from && date <= window.to && !claimed.has(String(payment.Id)) && !described.has(`${payment.CustomerRef?.value}|${amount}|${date}`);
  }).slice(0, 200).map((payment) => ({ id: String(payment.Id), date: dateOnly(payment.TxnDate), amount: payment.TotalAmt, currency: payment.CurrencyRef?.value || 'BBD', customer: payment.CustomerRef?.name || 'Unknown', updatedAt: payment.MetaData?.LastUpdatedTime || null }));
}
function createPaymentService({ getSourcePool, getAppPool, openQboReadConnection, discountAccountId = () => String(process.env.OPTILENS_QBO_PAYMENT_DISCOUNT_ACCOUNT_ID || '').trim() || null }) {
  let active = null;
  async function connect() {
    const opened = await openQboReadConnection();
    const deadline = Date.now() + 120000;
    const connection = { ...opened, query(statement) {
      if (Date.now() > deadline) throw Object.assign(new Error('Comparison exceeded two minutes; choose fewer receipts or a narrower range.'), { statusCode: 409 });
      return opened.query(statement);
    } };
    // Harmless connection read, never a transaction create/update.
    await connection.query('SELECT * FROM CompanyInfo MAXRESULTS 1');
    return connection;
  }
  async function compare(connection, rows) {
    const appPool = await getAppPool();
    const { recordset: mappings } = await appPool.request().input('realm', connection.realmId).query(`SELECT source_account,qbo_customer_id FROM qbo.customer_mappings WHERE qbo_realm_id=@realm AND mapping_state=N'confirmed'`);
    const paymentEvidence = await readPages(connection, 'Payment');
    const depositEvidence = await readPages(connection, 'Deposit');
    const numbers = [...new Set(rows.flatMap((r) => r.allocations.map((a) => a.invoiceNumber)).filter((n) => /^\d+$/.test(n)))];
    const invoices = [];
    // Exact DocNumber reads include pre-cutover/manual invoices; do not reuse the invoice discovery exclusions.
    const wanted = numbers.slice(0, MAX_INVOICES);
    for (let start = 0; start < wanted.length; start += INVOICE_BATCH) {
      const list = wanted.slice(start, start + INVOICE_BATCH).map((number) => `'${number}'`).join(',');
      const result = await connection.query(`SELECT * FROM Invoice WHERE DocNumber IN (${list}) MAXRESULTS 1000`);
      const page = result.Invoice || [];
      if (page.length === 1000) throw Object.assign(new Error('Invoice lookup is incomplete; narrow the receipt range.'), { statusCode: 409 });
      invoices.push(...page);
    }
    const complete = paymentEvidence.complete && depositEvidence.complete && numbers.length <= MAX_INVOICES;
    return { complete, payments: paymentEvidence.rows, review: buildReview(rows, { mappings, invoices, payments: paymentEvidence.rows, deposits: depositEvidence.rows, complete, discountAccountId: discountAccountId() }) };
  }
  return {
    async review(options = {}) {
      const window = reviewWindow(options);
      if (active) throw Object.assign(new Error('A payment comparison is already running. Try again when it finishes.'), { statusCode: 409 });
      active = true;
      try {
        const source = await sourceReceipts(await getSourcePool(), window);
        const connection = await connect();
        const { complete, payments, review } = await compare(connection, source.rows);
        // A partial receipt list would make ordinary payments look unmatched.
        const unmatchedKnown = complete && !source.truncated;
        return { ...review,
          environment: connection.environment, checkedAt: new Date().toISOString(), window,
          sourceTruncated: source.truncated, comparisonComplete: complete,
          quickbooksOnly: unmatchedKnown ? quickbooksOnly(review.rows, payments, window) : [], quickbooksOnlyChecked: unmatchedKnown,
          notices: ['Comparing never changes a receipt or an accounting entry.',
            'Historical matches are candidates for confirmation; no QuickBooks memos have been changed.',
            ...(source.truncated ? ['Only the newest receipts in this date range are shown, so QuickBooks payments without a receipt were not checked. Narrow the dates to review the remainder.'] : [])] };
      } finally { active = null; }
    },
    // Fresh evidence for one Innovations receipt, whichever way it was entered.
    async evidence(innovationsPaymentId) {
      const id = String(innovationsPaymentId);
      if (!/^\d{1,9}$/.test(id)) throw Object.assign(new Error('Choose an Innovations receipt.'), { statusCode: 400 });
      const [receipt] = await readReceipts((await getSourcePool()).request().input('id', Number(id)), 'p.FinARPaymentID = @id');
      if (!receipt) throw Object.assign(new Error(`Innovations receipt ${id} was not found.`), { statusCode: 404 });
      const connection = await connect();
      const { review } = await compare(connection, [receipt]);
      return { row: review.rows[0], scope: { environment: connection.environment, realmId: String(connection.realmId) } };
    }
  };
}
let service;
function paymentService() {
  if (!service) service = createPaymentService({ ...require('./db'), openQboReadConnection: require('./qbo-invoice-sync').openQboReadConnection });
  return service;
}
const loadPaymentReview = (options) => paymentService().review(options);
module.exports = { createPaymentService, loadPaymentReview, paymentService, quickbooksOnly, reviewWindow, sourceReceipts, readPages };
