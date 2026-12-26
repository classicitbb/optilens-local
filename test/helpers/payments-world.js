'use strict';

// Synthetic Innovations and QuickBooks ledgers. They enforce the behaviour the pipeline relies on
// (balances fall when paid, QuickBooks replays a repeated request identity) and count every write.
const { buildReview, cents } = require('../../lib/qbo-payment-review');
const { quickbooksOnly, reviewWindow } = require('../../lib/qbo-payment-service');
const { createPaymentsStore } = require('../../lib/payments-store');
const { createPaymentsService } = require('../../lib/payments-service');
const { assisted } = require('../../lib/payments-gateway');
const { createLedger } = require('../../lib/qbo-payment-ledger');
const { createPaymentPoster } = require('../../lib/qbo-payment-poster');
const { dollars, innovationsReference, hasReceiptNumber } = require('../../lib/payments-model');

function createWorld() {
  const customers = [{ customerId: 10, account: 'A10', name: 'Synthetic Optical', currency: 'BBD' }, { customerId: 11, account: 'A11', name: 'Sample Export', currency: 'USD' }, { customerId: 12, account: 'A12', name: 'No Currency', currency: null }];
  const invoices = [[1001, 60], [1002, 40], [1003, 250], [1004, 100]].map(([invoiceId, total], index) => ({ invoiceId, customerId: 10, date: `2026-12-0${index + 1}`, patient: 'TEST', total: total.toFixed(2), paid: '0.00', amountDue: total.toFixed(2) }));
  const receipts = [];
  const qbo = { payments: [], deposits: [], requests: new Map(), creates: { Payment: 0, Deposit: 0 }, failures: [] };
  const world = { customers, invoices, receipts, qbo, offline: false };

  world.enter = ({ customerId = 10, amount, date = '2026-12-24', methodCode = 2, reference = '', allocations, discount = '0.00', allowance = '0.00' }) => {
    const customer = customers.find((c) => c.customerId === customerId);
    const receipt = { id: String(7000 + receipts.length), customerId, account: customer.account, customer: customer.name, currency: customer.currency, date, amount, discount, allowance, methodCode, reference, comments: null, pending: false,
      reversalId: null, reversalTypeId: null, reversedById: null, lastUpdated: new Date('2026-12-24T12:00:00Z'), allocations: allocations.map((a) => ({ invoiceNumber: String(a.invoiceId), amount: a.amount })) };
    receipt.sourceStatus = allocations.reduce((sum, a) => sum + cents(a.amount), 0) === cents(amount) + cents(discount) + cents(allowance) ? 5 : 4;
    receipts.push(receipt);
    for (const a of allocations) { const invoice = invoices.find((i) => i.invoiceId === a.invoiceId); invoice.amountDue = dollars(cents(invoice.amountDue) - cents(a.amount)); }
    return receipt;
  };
  world.enterFrom = (receipt, changes = {}) => world.enter({ customerId: receipt.customerId, amount: receipt.amount, date: receipt.paymentDate, methodCode: receipt.methodCode, reference: innovationsReference(receipt), allocations: receipt.allocations, ...changes });
  world.reverse = (receipt) => {
    const reversal = { ...receipt, id: String(7000 + receipts.length), amount: `-${receipt.amount}`, reversalId: receipt.id, reversalTypeId: 3, allocations: receipt.allocations.map((a) => ({ ...a, amount: `-${a.amount}` })) };
    receipts.push(reversal);
    receipt.reversedById = reversal.id; // the real source derives this from ReversalID
    for (const a of receipt.allocations) { const invoice = invoices.find((i) => i.invoiceId === Number(a.invoiceNumber)); invoice.amountDue = dollars(cents(invoice.amountDue) + cents(a.amount)); }
    return reversal;
  };
  const online = (value) => { if (world.offline) throw new Error('synthetic network failure'); return structuredClone(value); };
  world.source = {
    searchCustomers: async (search) => online(customers.filter((c) => c.name.toLowerCase().includes(search.toLowerCase()))),
    getCustomer: async (id) => online(customers.find((c) => c.customerId === id) || null),
    openInvoices: async (id) => online(invoices.filter((i) => i.customerId === id && cents(i.amountDue) > 0)),
    receiptById: async (id) => online(receipts.find((r) => r.id === String(id)) || null),
    receiptsByNumber: async (no) => online(receipts.filter((r) => hasReceiptNumber(r.reference, no))),
    similarReceipts: async (r) => online(receipts.filter((x) => x.customerId === r.customerId && cents(x.amount) === cents(r.amount) && !x.reversalId)),
    recentReceipts: async () => online([...receipts].reverse())
  };

  const scope = { environment: 'sandbox', realmId: '123' };
  world.connection = async () => ({ ...scope, async query(statement) {
    if (world.offline) throw new Error('synthetic network failure');
    if (/FROM Invoice/.test(statement)) {
      const number = /DocNumber = '(\d+)'/.exec(statement)[1], invoice = invoices.find((i) => String(i.invoiceId) === number);
      const paid = qbo.payments.flatMap((p) => p.Line).filter((l) => l.LinkedTxn[0].TxnId === `Q${number}`).reduce((sum, l) => sum + cents(l.Amount), 0);
      return invoice ? { Invoice: [{ Id: `Q${number}`, DocNumber: number, CustomerRef: { value: '9' }, Balance: (cents(invoice.total) - paid) / 100 }] } : {};
    }
    if (/FROM Payment/.test(statement)) return { Payment: structuredClone(qbo.payments) };
    if (/FROM Deposit/.test(statement)) return { Deposit: structuredClone(qbo.deposits) };
    return {};
  } });
  // failures: 'timeout_after' records then drops the reply; 'timeout_before' drops the request; 'refused' is a 400.
  world.writer = async () => ({ ...scope, async create(resource, body, requestId) {
    const failure = qbo.failures.shift();
    if (failure === 'refused') throw Object.assign(new Error('Synthetic validation fault'), { statusCode: 400 });
    if (failure === 'timeout_before') throw new Error('synthetic timeout');
    let record = qbo.requests.get(requestId);
    if (!record) {
      const list = resource === 'Payment' ? qbo.payments : qbo.deposits;
      record = { ...structuredClone(body), Id: `${resource[0]}${list.length + 1}`, ...(resource === 'Payment' ? { UnappliedAmt: 0 } : {}) };
      list.push(record); qbo.requests.set(requestId, record); qbo.creates[resource] += 1;
    }
    if (failure === 'timeout_after') throw new Error('synthetic timeout');
    return structuredClone(record);
  } });
  // What the QuickBooks records add up to, by account. Debits are positive.
  world.books = () => {
    const totals = {}, add = (account, value) => { totals[account] = (totals[account] || 0) + value; };
    for (const p of qbo.payments) { add(p.DepositToAccountRef.value, cents(p.TotalAmt)); add('receivable', -cents(p.TotalAmt)); }
    for (const d of qbo.deposits) for (const line of d.Line) { add(d.DepositToAccountRef.value, cents(line.Amount)); add(line.LinkedTxn ? POLICY.OPTILENS_QBO_PAYMENT_UNDEPOSITED_ACCOUNT_ID : line.DepositLineDetail.AccountRef.value, -cents(line.Amount)); }
    return Object.fromEntries(Object.entries(totals).map(([account, value]) => [account, dollars(value)]));
  };
  return world;
}

const POLICY = { OPTILENS_QBO_PAYMENT_METHOD_IDS: '1:5,2:6,3:7,4:8', OPTILENS_QBO_PAYMENT_BANK_ACCOUNT_ID: '20', OPTILENS_QBO_PAYMENT_UNDEPOSITED_ACCOUNT_ID: '21', OPTILENS_QBO_PAYMENT_DISCOUNT_ACCOUNT_ID: '22', OPTILENS_QBO_PAYMENT_CUTOVER_DATE: '2026-12-01', OPTILENS_QBO_PAYMENT_MANUAL_ENTRY_STOPPED: 'true' };

// The real service, store, ledger and QuickBooks poster, joined to a synthetic world.
function createDesk(pool, { world = createWorld(), gateway = assisted, posting = false, apply = true, env = POLICY, now } = {}) {
  const getLedger = async () => createLedger(pool);
  async function review(receipts) {
    const connection = await world.connection();
    const numbers = [...new Set(receipts.flatMap((r) => r.allocations.map((a) => a.invoiceNumber)))];
    const invoices = [];
    for (const number of numbers) invoices.push(...(await connection.query(`SELECT * FROM Invoice WHERE DocNumber = '${number}'`)).Invoice || []);
    const payments = (await connection.query('FROM Payment')).Payment;
    return { scope: { environment: connection.environment, realmId: connection.realmId }, payments,
      result: buildReview(receipts, { mappings: [{ source_account: 'A10', qbo_customer_id: '9' }], invoices, payments, deposits: (await connection.query('FROM Deposit')).Deposit, discountAccountId: env.OPTILENS_QBO_PAYMENT_DISCOUNT_ACCOUNT_ID }) };
  }
  const evidence = async (id) => { const { scope, result } = await review([await world.source.receiptById(id)]); return { row: result.rows[0], scope }; };
  const quickbooks = {
    sync: createPaymentPoster({ evidence, getLedger, openWriter: world.writer, applyEnabled: () => apply, env }),
    states: async (ids) => (await getLedger()).states('sandbox', ids), status: () => ({ enabled: apply, missing: [] }),
    async review(options) {
      const window = reviewWindow(options);
      const { result, payments } = await review(await world.source.recentReceipts());
      return { ...result, environment: 'sandbox', checkedAt: new Date().toISOString(), window, comparisonComplete: true, notices: ['Synthetic data.'], quickbooksOnly: quickbooksOnly(result.rows, payments, window) };
    }
  };
  return { world, service: createPaymentsService({ store: createPaymentsStore(async () => pool), source: world.source, gateway, postingEnabled: () => posting, quickbooks, now }) };
}
async function prepareDatabase(db, userId) {
  await db.exec('CREATE SCHEMA core');
  await db.exec(`CREATE TABLE core.users (user_id uniqueidentifier PRIMARY KEY, display_name nvarchar(200) NOT NULL);
    CREATE TABLE core.audit_events (audit_event_id bigint IDENTITY PRIMARY KEY, module_code nvarchar(100), actor_user_id uniqueidentifier, event_type nvarchar(120), entity_type nvarchar(120), entity_id nvarchar(160), event_data nvarchar(max));
    INSERT INTO core.users VALUES ('${userId}', N'Test Clerk');`);
  await db.migrate('063-payments-pipeline.sql');
}
module.exports = { createDesk, createWorld, POLICY, prepareDatabase };
