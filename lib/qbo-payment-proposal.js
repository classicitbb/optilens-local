'use strict';
const crypto = require('node:crypto');
const { cents } = require('./qbo-payment-review');
const conflict = (message) => Object.assign(new Error(message), { statusCode: 409 });
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  return value;
}
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
function identity({ environment, realmId, sourcePaymentId }) {
  if (!['sandbox', 'production'].includes(environment) || !/^\d{1,80}$/.test(String(realmId)) || !/^\d{1,40}$/.test(String(sourcePaymentId))) throw new Error('A valid environment, company and source receipt are required.');
  return { sourceSystem: 'innovations', environment, realmId: String(realmId), sourcePaymentId: String(sourcePaymentId) };
}
function prepareProposal(row, scope, policy = {}) {
  const key = identity({ ...scope, sourcePaymentId: row.id });
  const holds = [...(row.reasons || [])];
  const amount = cents(row.amount), discount = cents(row.discount), allowance = cents(row.allowance);
  const allocated = (row.allocations || []).map((line) => cents(line.amount));
  if (amount === null || amount <= 0 || discount === null || discount < 0 || allowance === null || !allocated.length
    || allocated.some((value) => value === null || value <= 0) || allocated.reduce((sum, value) => sum + value, 0) !== amount + discount + allowance) holds.push('Receipt amounts and invoice allocations do not balance exactly.');
  if (row.pending || Number(row.reversalId) > 0 || Number(row.reversalTypeId) > 0) holds.push('Pending or reversed receipts cannot be approved.');
  // These values must come from verified server-side configuration, never a browser request.
  if (row.status !== 'ready') holds.push('Historical matches and exceptions require reconciliation, not a new payment.');
  if (!policy.currencyVerified || !policy.currency) holds.push('Currency has not been verified for this receipt.');
  if (!policy.sourceStatusVerified) holds.push('Source receipt status has not been verified.');
  if (!policy.customerId || String(policy.customerId) !== String(row.qboCustomerId)) holds.push('Confirmed customer mapping is missing or changed.');
  if (!policy.methodId) holds.push('Payment method mapping is unconfirmed.');
  if (!policy.bankAccountId || !policy.undepositedAccountId) holds.push('Bank or Undeposited Funds mapping is unconfirmed.');
  const cutover = new Date(`${policy.cutoverDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(policy.cutoverDate || '') || Number.isNaN(cutover.getTime()) || cutover.toISOString().slice(0,10) !== policy.cutoverDate || row.date < policy.cutoverDate) holds.push('Payment cutover is unset or receipt predates it.');
  if (!policy.manualEntryStopped) holds.push('Manual-entry ownership has not been confirmed.');
  if (discount && !policy.discountAccountId) holds.push('Discount account is unconfirmed.');
  if (allowance !== 0) holds.push('Allowance accounting has not been agreed.');
  const source = { id: String(row.id), account: row.account, date: row.date, amount: row.amount, discount: row.discount,
    allowance: row.allowance, methodCode: row.methodCode, pending: row.pending ?? false, sourceStatus: row.sourceStatus ?? null,
    reversalId: row.reversalId ?? null, reversalTypeId: row.reversalTypeId ?? null, lastUpdated: row.lastUpdated ?? null,
    allocations: [...(row.allocations || [])].map((a) => ({ invoiceNumber: a.invoiceNumber, amount: a.amount })).sort((a,b) => String(a.invoiceNumber).localeCompare(String(b.invoiceNumber))) };
  const evidence = { status: row.status, reasons: row.reasons || [], customerId: row.qboCustomerId ?? null,
    paymentId: row.qboPaymentId ?? null, depositIds: [...(row.qboDepositIds || [])].sort(), matchKind: row.matchKind ?? null,
    invoices: [...(row.invoices || [])].sort((a,b) => String(a.number).localeCompare(String(b.number))) };
  const configuration = { policyVersion: 2, currency: policy.currency ?? null, currencyVerified: policy.currencyVerified === true,
    sourceStatusVerified: policy.sourceStatusVerified === true, customerId: policy.customerId ?? null, methodId: policy.methodId ?? null,
    bankAccountId: policy.bankAccountId ?? null, undepositedAccountId: policy.undepositedAccountId ?? null,
    cutoverDate: policy.cutoverDate ?? null, manualEntryStopped: policy.manualEntryStopped === true,
    discountAccountId: discount ? policy.discountAccountId ?? null : null };
  const content = { source, evidence, configuration, holds: [...new Set(holds)].sort() };
  return { key, hash: hash(content), content, state: content.holds.length ? 'review_required' : 'ready_for_approval', postingEnabled: false };
}
function approve(current, fresh, { actorUserId, expectedVersion }) {
  if (!actorUserId) throw new Error('An authenticated approver is required.');
  if (!fresh?.content || fresh.hash !== hash(fresh.content) || fresh.content.holds.length) throw conflict('Fresh evidence is invalid or has unresolved holds.');
  if (!current || current.version !== expectedVersion || current.hash !== fresh.hash || hash(current.key) !== hash(fresh.key)) throw conflict('Receipt, company, configuration or accounting evidence changed. Save a fresh proposal and review again.');
  if (current.paymentId || current.depositId || current.state !== 'ready_for_approval' || fresh.state !== 'ready_for_approval') throw conflict('Only a fresh, unposted proposal without holds can be approved.');
  return { ...current, state: 'approved', approvedBy: actorUserId, approvedVersion: current.version,
    paymentRequestId: hash({ ...current.key, step: 'payment' }).slice(0, 40),
    depositRequestId: hash({ ...current.key, step: 'deposit' }).slice(0, 40), postingEnabled: false };
}
module.exports = { hash, identity, prepareProposal, approve };
