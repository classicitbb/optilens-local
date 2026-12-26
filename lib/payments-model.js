'use strict';

// Pure rules for the walk-in payment pipeline. No database, network or clock access.
const crypto = require('node:crypto');
const { cents } = require('./qbo-payment-review');

const STATES = ['captured', 'awaiting_match', 'ready_for_review', 'posting_innovations', 'posted_innovations', 'synced_quickbooks', 'exception', 'cancelled'];
const TRANSITIONS = {
  captured: ['awaiting_match', 'cancelled'],
  awaiting_match: ['awaiting_match', 'ready_for_review', 'cancelled'],
  ready_for_review: ['awaiting_match', 'ready_for_review', 'posting_innovations', 'posted_innovations', 'cancelled'],
  posting_innovations: ['awaiting_match', 'posting_innovations', 'posted_innovations', 'exception'],
  posted_innovations: ['synced_quickbooks', 'exception'],
  synced_quickbooks: ['exception'],
  exception: ['awaiting_match', 'posting_innovations', 'posted_innovations', 'synced_quickbooks', 'exception', 'cancelled'],
  cancelled: []
};
const METHODS = { 1: 'Cheque', 2: 'Cash', 3: 'Credit card', 4: 'Direct debit' };
// Innovations CurrencyID values confirmed read-only against its Currencies table.
const CURRENCIES = { 1: 'BBD', 6: 'USD' };
const REFERENCE_LIMIT = 36; // leaves room for the OptiLens number inside Innovations' 50-character field

const fail = (message, statusCode = 400, extra = {}) => Object.assign(new Error(message), { statusCode, ...extra });
const dollars = (value) => (value / 100).toFixed(2);
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function canMove(from, to) { return (TRANSITIONS[from] || []).includes(to); }
function receiptNumber(no) { return `OL-${String(no).padStart(6, '0')}`; }
function hasReceiptNumber(text, no) { return new RegExp(`(?:^|[^0-9A-Za-z])${receiptNumber(no)}(?![0-9])`, 'i').test(String(text || '')); }
function receiptNumberIn(text) { return /(?:^|[^0-9A-Za-z])(OL-\d{6,})(?![0-9])/i.exec(String(text || ''))?.[1].toUpperCase() || null; }
// What goes in the Innovations reference field: the cheque or card reference, then the OptiLens number.
function innovationsReference(receipt) { return [receipt.reference, receiptNumber(receipt.receiptNo)].filter(Boolean).join(' '); }

function money(value, label) {
  const result = cents(value);
  if (result === null) throw fail(`${label} must be an amount with at most two decimals.`);
  return result;
}
function text(value, label, max, required = false) {
  const result = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (required && !result) throw fail(`${label} is required.`);
  if (result.length > max) throw fail(`${label} can be at most ${max} characters.`);
  return result || null;
}
function calendarDate(value) {
  const result = String(value || '');
  const parsed = new Date(`${result}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) throw fail('Payment date must be a valid date.');
  return result;
}

function normalizeCapture(input = {}, { today }) {
  // A payment link, email or pending gateway reply is not a receipt. Someone has to vouch for the money.
  if (input.receivedConfirmed !== true) throw fail('Confirm that the money was actually received before recording it.');
  const captureKey = String(input.captureKey || '');
  if (!/^[A-Za-z0-9-]{16,80}$/.test(captureKey)) throw fail('This form is missing its submission key. Reload the page and try again.');
  const amount = money(input.amount, 'Amount');
  if (amount <= 0 || amount > 999999999) throw fail('Amount must be more than zero.');
  const currency = String(input.currency || '').toUpperCase();
  if (!Object.values(CURRENCIES).includes(currency)) throw fail('Currency must be BBD or USD.');
  const paymentDate = calendarDate(input.paymentDate);
  if (paymentDate > today) throw fail('Payment date cannot be in the future.');
  const methodCode = Number(input.methodCode);
  if (!METHODS[methodCode]) throw fail('Choose a payment method.');
  const reference = text(input.reference, 'Reference', REFERENCE_LIMIT, methodCode !== 2);
  const fee = input.processorFee == null || input.processorFee === '' ? null : money(input.processorFee, 'Processor fee');
  if (fee !== null && (fee < 0 || fee >= amount)) throw fail('Processor fee must be zero or more, and less than the amount received.');
  if (fee && methodCode !== 3) throw fail('A processor fee only applies to card payments.');
  const customerId = input.customerId == null || input.customerId === '' ? null : Number(input.customerId);
  if (customerId !== null && (!Number.isInteger(customerId) || customerId <= 0)) throw fail('Choose the customer from the search results.');
  const isNewCustomer = input.isNewCustomer === true;
  if (isNewCustomer === (customerId !== null)) throw fail('Choose an existing customer, or mark the payer as new.');
  const content = {
    customerId, isNewCustomer,
    payerName: text(input.payerName, 'Payer name', 160, true),
    payerContact: text(input.payerContact, 'Payer contact', 200, isNewCustomer),
    amount: dollars(amount), currency, paymentDate, methodCode, reference,
    note: text(input.note, 'Note', 500), processorFee: fee === null ? null : dollars(fee),
    invoiceHint: text(input.invoiceHint, 'Invoice numbers', 200)
  };
  return { captureKey, captureHash: hash(content), ...content };
}

const hintedInvoices = (hint) => [...new Set((String(hint || '').match(/\d{3,}/g) || []).map(Number))];

// A starting point for staff. It is never saved or posted without someone confirming it.
function suggestAllocations(receipt, invoices) {
  const amount = money(receipt.amount, 'Amount');
  const open = invoices.map((invoice) => ({ ...invoice, free: cents(invoice.available) })).filter((invoice) => invoice.free > 0);
  const spread = (list) => {
    let left = amount;
    const lines = [];
    for (const invoice of list) {
      const applied = Math.min(left, invoice.free);
      if (applied > 0) lines.push({ invoiceId: invoice.invoiceId, amount: dollars(applied) });
      left -= applied;
    }
    return { lines, left };
  };
  const hinted = hintedInvoices(receipt.invoiceHint);
  if (hinted.length) {
    const named = hinted.map((id) => open.find((invoice) => invoice.invoiceId === id));
    const { lines, left } = spread(named.filter(Boolean));
    const missing = hinted.filter((_, index) => !named[index]);
    return { basis: 'named', allocations: lines, remaining: dollars(left), note: missing.length ? `Not open on this account: ${missing.join(', ')}.` : null };
  }
  const exact = open.filter((invoice) => invoice.free === amount);
  if (exact.length === 1) return { basis: 'exact', allocations: [{ invoiceId: exact[0].invoiceId, amount: dollars(amount) }], remaining: '0.00', note: null };
  const total = open.reduce((sum, invoice) => sum + invoice.free, 0);
  if (open.length && total === amount) { const all = spread(open); return { basis: 'full_balance', allocations: all.lines, remaining: '0.00', note: null }; }
  return { basis: 'none', allocations: [], remaining: dollars(amount),
    note: exact.length > 1 ? `${exact.length} open invoices have exactly this balance. Choose the right one.` : 'No clear match. Choose the invoices this payment covers.' };
}
// Offered as a separate, deliberate button because paying the oldest first is a policy, not evidence.
function oldestFirst(receipt, invoices) {
  let left = money(receipt.amount, 'Amount');
  const allocations = [];
  for (const invoice of [...invoices].sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.invoiceId - b.invoiceId)) {
    const applied = Math.min(left, Math.max(0, cents(invoice.available) || 0));
    if (applied) allocations.push({ invoiceId: invoice.invoiceId, amount: dollars(applied) });
    left -= applied;
  }
  return { allocations, remaining: dollars(left) };
}

// invoices: fresh open items for the customer, with `available` already net of other staged payments.
function checkAllocations(receipt, requested, invoices, unappliedReason) {
  if (!Array.isArray(requested) || requested.length > 500) throw fail('Choose the invoices this payment covers.');
  const amount = money(receipt.amount, 'Amount');
  const seen = new Set();
  let allocated = 0;
  const allocations = requested.map((line) => {
    const invoiceId = Number(line?.invoiceId);
    const invoice = invoices.find((item) => item.invoiceId === invoiceId);
    if (!invoice) throw fail(`Invoice ${line?.invoiceId} is not open on this account.`, 409);
    if (seen.has(invoiceId)) throw fail(`Invoice ${invoiceId} is listed twice.`);
    seen.add(invoiceId);
    const applied = money(line.amount, `Invoice ${invoiceId} amount`);
    if (applied <= 0) throw fail(`Invoice ${invoiceId} needs an amount above zero.`);
    if (applied > cents(invoice.available)) throw fail(`Invoice ${invoiceId} has ${invoice.available} left to pay${invoice.reserved !== '0.00' ? ` after ${invoice.reserved} held by other payments in this queue` : ''}.`, 409);
    allocated += applied;
    return { invoiceId, amount: dollars(applied), amountDue: invoice.amountDue };
  });
  if (allocated > amount) throw fail(`Invoices add up to ${dollars(allocated)}, more than the ${dollars(amount)} received.`);
  const unapplied = amount - allocated;
  const reason = text(unappliedReason, 'Reason', 300);
  const complete = unapplied === 0 || Boolean(reason);
  return { allocations, unapplied: dollars(unapplied), unappliedReason: unapplied ? reason : null, state: complete ? 'ready_for_review' : 'awaiting_match' };
}

// Compares what was approved with what Innovations actually holds. Any difference is returned in words.
function innovationsDifferences(receipt, posted) {
  const problems = [];
  if (posted.reversedById) problems.push(`Reversed in Innovations by receipt ${posted.reversedById}.`);
  if (posted.reversalId || posted.reversalTypeId) problems.push('This Innovations entry is itself a reversal.');
  if (posted.pending) problems.push('Still marked pending in Innovations.');
  if (Number(posted.customerId) !== Number(receipt.customerId)) problems.push(`Posted to account ${posted.account || 'unknown'}, not ${receipt.customerAccount}.`);
  if (cents(posted.amount) !== cents(receipt.amount)) problems.push(`Amount is ${dollars(cents(posted.amount) ?? 0)}, not ${receipt.amount}.`);
  if (cents(posted.discount) !== 0 || cents(posted.allowance) !== 0) problems.push('A discount or allowance was added.');
  if (posted.currency !== receipt.currency) problems.push(`Account currency is ${posted.currency || 'not set'}, not ${receipt.currency}.`);
  if (posted.date !== receipt.paymentDate) problems.push(`Dated ${posted.date}, not ${receipt.paymentDate}.`);
  if (Number(posted.methodCode) !== Number(receipt.methodCode)) problems.push(`Method is ${METHODS[posted.methodCode] || 'unknown'}, not ${METHODS[receipt.methodCode]}.`);
  const actual = new Map();
  for (const line of posted.allocations || []) actual.set(Number(line.invoiceNumber), (actual.get(Number(line.invoiceNumber)) || 0) + cents(line.amount));
  for (const line of receipt.allocations) {
    const applied = actual.get(line.invoiceId);
    if (applied === undefined) problems.push(`Invoice ${line.invoiceId} was not paid.`);
    else if (applied !== cents(line.amount)) problems.push(`Invoice ${line.invoiceId} was paid ${dollars(applied)}, not ${line.amount}.`);
    actual.delete(line.invoiceId);
  }
  for (const [invoiceId, applied] of actual) if (applied !== 0) problems.push(`Invoice ${invoiceId} was paid ${dollars(applied)} but is not on this payment.`);
  return problems;
}

function requestId(receipt) {
  return hash({ receipt: receipt.receiptId, version: receipt.version, step: 'innovations' }).slice(0, 40);
}

// Every payment that needs a person, in one list. `review` is the QuickBooks comparison.
function buildReconciliation({ staged = [], review = null }) {
  const issues = [];
  const add = (kind, item) => issues.push({ kind, ...item });
  const byInnovationsId = new Map(staged.filter((r) => r.innovationsPaymentId).map((r) => [String(r.innovationsPaymentId), r]));
  const label = (r) => ({ receiptId: r.receiptId, number: receiptNumber(r.receiptNo), innovationsPaymentId: r.innovationsPaymentId, customer: r.customerName || r.payerName, amount: r.amount, currency: r.currency, date: r.paymentDate, updatedAt: r.updatedAt });
  for (const r of staged) {
    if (r.state === 'posting_innovations') add('missing_innovations', { ...label(r), detail: ['Approved, but not found in Innovations yet.'] });
    if (r.state === 'exception') add('failed', { ...label(r), detail: [r.problemDetail || 'Needs review.'] });
  }
  const live = staged.filter((r) => r.state !== 'cancelled');
  const groups = Map.groupBy ? Map.groupBy(live, (r) => `${r.customerId || r.payerName.toLowerCase()}|${r.amount}|${r.currency}|${r.paymentDate}`) : live.reduce((map, r) => { const key = `${r.customerId || r.payerName.toLowerCase()}|${r.amount}|${r.currency}|${r.paymentDate}`; map.set(key, [...(map.get(key) || []), r]); return map; }, new Map());
  for (const group of groups.values()) if (group.length > 1) add('duplicate_risk', { ...label(group[0]), detail: [`Same payer, amount and date as ${group.slice(1).map((r) => receiptNumber(r.receiptNo)).join(', ')}.`] });
  for (const row of review?.rows || []) {
    const own = byInnovationsId.get(String(row.id));
    const item = { receiptId: own?.receiptId || null, number: own ? receiptNumber(own.receiptNo) : null, innovationsPaymentId: String(row.id), qboPaymentId: row.qboPaymentId, customer: row.customer, amount: row.amount, currency: row.currency || null, date: row.date, updatedAt: row.lastUpdated || null, detail: row.reasons };
    if (row.status === 'matched') continue;
    if (row.status === 'ready' || (!row.qboPaymentId && row.reasons.every((reason) => /not posted for the mapped customer|QuickBooks customer mapping/.test(reason)))) add('missing_quickbooks', { ...item, detail: row.reasons.length ? row.reasons : ['In Innovations, not in QuickBooks yet.'] });
    else add('discrepancy', item);
  }
  for (const payment of review?.quickbooksOnly || []) add('missing_innovations', { receiptId: null, number: null, innovationsPaymentId: null, qboPaymentId: payment.id, customer: payment.customer, amount: payment.amount, currency: payment.currency, date: payment.date, updatedAt: payment.updatedAt, detail: ['In QuickBooks with no matching Innovations receipt in this date range.'] });
  const counts = { missing_innovations: 0, missing_quickbooks: 0, discrepancy: 0, failed: 0, duplicate_risk: 0 };
  for (const issue of issues) counts[issue.kind]++;
  return { issues, counts };
}

module.exports = { STATES, METHODS, CURRENCIES, REFERENCE_LIMIT, buildReconciliation, canMove, checkAllocations, dollars, fail, hasReceiptNumber, innovationsDifferences, innovationsReference, normalizeCapture, oldestFirst, receiptNumber, receiptNumberIn, requestId, suggestAllocations };
