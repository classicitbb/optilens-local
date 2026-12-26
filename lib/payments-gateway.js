'use strict';

// How an approved payment gets into Innovations.
//
// InnovaAPI publishes no operation that creates an accounts-receivable receipt, and the tables behind
// it carry no procedures or constraints that would make a direct SQL insert safe. So the supported
// route is "assisted": staff key the receipt in Innovations with the OptiLens number in the reference
// field, and OptiLens proves it arrived by reading it back. When the vendor provides an operation,
// add a gateway here with the same shape; nothing else in the pipeline changes.
//
// Contract: submit({ requestId, receipt }) returns { status: 'awaiting_entry' } or
// { status: 'submitted', innovationsPaymentId }. Throw an error with `rejected: true` only when
// Innovations definitely did not record the payment. Any other error means the outcome is unknown.
const { METHODS, fail, innovationsReference } = require('./payments-model');

const assisted = {
  mode: 'assisted', automatic: false, idempotent: false,
  async submit() { return { status: 'awaiting_entry' }; }
};
const GATEWAYS = { assisted };

function gatewayFromEnv(env = process.env) {
  const mode = String(env.OPTILENS_PAYMENTS_INNOVATIONS_MODE || 'assisted').trim().toLowerCase();
  if (!GATEWAYS[mode]) throw fail(`Innovations posting mode '${mode}' is not available on this server.`, 503);
  return GATEWAYS[mode];
}
function postingEnabled(env = process.env) { return String(env.OPTILENS_PAYMENTS_POSTING_ENABLED || '').toLowerCase() === 'true'; }

function entryInstructions(receipt) {
  return {
    reference: innovationsReference(receipt), account: receipt.customerAccount, customer: receipt.customerName,
    date: receipt.paymentDate, method: METHODS[receipt.methodCode], amount: receipt.amount, currency: receipt.currency,
    allocations: receipt.allocations.map(({ invoiceId, amount }) => ({ invoiceId, amount })), unapplied: receipt.unappliedAmount || '0.00'
  };
}

module.exports = { assisted, entryInstructions, gatewayFromEnv, postingEnabled };
