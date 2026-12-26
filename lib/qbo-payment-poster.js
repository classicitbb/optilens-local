'use strict';

// The QuickBooks leg of the Innovations sync. It always starts from the receipt as Innovations holds it,
// so walk-in payments and payments typed straight into Innovations follow one route and cannot both post.
const model = require('./qbo-payment-proposal');
const { DEPOSIT_MISSING, cents } = require('./qbo-payment-review');

const setting = (env, name) => String(env[`OPTILENS_QBO_PAYMENT_${name}`] || '').trim() || null;
// "1:5,2:6" maps Innovations method codes to QuickBooks payment method IDs.
function methodIds(text) { return new Map([...String(text || '').matchAll(/(?:^|,)\s*(\d+)\s*:\s*(\d+)\s*(?=,|$)/g)].map(([, code, id]) => [Number(code), id])); }
function policyFor(row, env = process.env) {
  return {
    currency: 'BBD', currencyVerified: row.currency === 'BBD',
    // FinARStatus 5 is a fully applied receipt with no balance left (checked against all receipts, Dec 2026).
    sourceStatusVerified: Number(row.sourceStatus) === 5,
    customerId: row.qboCustomerId, methodId: methodIds(setting(env, 'METHOD_IDS')).get(Number(row.methodCode)) || null,
    bankAccountId: setting(env, 'BANK_ACCOUNT_ID'), undepositedAccountId: setting(env, 'UNDEPOSITED_ACCOUNT_ID'), discountAccountId: setting(env, 'DISCOUNT_ACCOUNT_ID'),
    cutoverDate: setting(env, 'CUTOVER_DATE'), manualEntryStopped: setting(env, 'MANUAL_ENTRY_STOPPED') === 'true'
  };
}
function missingSettings(env = process.env) {
  return ['METHOD_IDS', 'BANK_ACCOUNT_ID', 'UNDEPOSITED_ACCOUNT_ID', 'CUTOVER_DATE', 'MANUAL_ENTRY_STOPPED'].filter((name) => !setting(env, name)).map((name) => `OPTILENS_QBO_PAYMENT_${name}`);
}

// A discount follows Innovations' own ledger: receivables fall by the full amount, the bank gets the
// cash, and the difference goes to the discounts account. VAT on the invoices is not changed.
const grossCents = (source) => cents(source.amount) + cents(source.discount);
function paymentPayload(content, { memo, reference }) {
  const { source, evidence, configuration } = content;
  return {
    CustomerRef: { value: configuration.customerId }, TxnDate: source.date, TotalAmt: grossCents(source) / 100, CurrencyRef: { value: configuration.currency },
    PaymentMethodRef: { value: configuration.methodId }, DepositToAccountRef: { value: configuration.undepositedAccountId },
    ...(reference ? { PaymentRefNum: String(reference).slice(0, 21) } : {}), PrivateNote: memo,
    Line: evidence.invoices.map((invoice) => ({ Amount: invoice.applied, LinkedTxn: [{ TxnId: invoice.qboId, TxnType: 'Invoice' }] }))
  };
}
function depositPayload(content, { memo, paymentId }) {
  const { source, configuration } = content, discount = cents(source.discount);
  return {
    DepositToAccountRef: { value: configuration.bankAccountId }, TxnDate: source.date, CurrencyRef: { value: configuration.currency }, PrivateNote: memo,
    Line: [{ Amount: grossCents(source) / 100, LinkedTxn: [{ TxnId: String(paymentId), TxnType: 'Payment', TxnLineId: '0' }] },
      ...(discount ? [{ Amount: -discount / 100, DetailType: 'DepositLineDetail', Description: `Discount on Innovations payment ${source.id}`, DepositLineDetail: { AccountRef: { value: configuration.discountAccountId } } }] : [])]
  };
}
// These replies mean QuickBooks refused the request. Timeouts, dropped connections and 5xx do not.
const refused = (error) => [400, 401, 403, 404, 429].includes(error.statusCode);

function createPaymentPoster({ evidence, getLedger, openWriter, applyEnabled, env = process.env }) {
  async function step(ledger, key, name, actor, create) {
    await ledger.claim(key, name, actor);
    let created;
    try { created = await create(); }
    catch (error) {
      await ledger.failStep(key, name, { rejected: refused(error), message: error.message }, actor);
      return { failed: refused(error) ? `QuickBooks refused the ${name}: ${error.message}` : `QuickBooks did not confirm the ${name}. Check again before anything else; the same request will be reused.` };
    }
    if (!created?.Id) {
      await ledger.failStep(key, name, { rejected: false, message: 'Reply had no transaction ID.' }, actor);
      return { failed: `QuickBooks did not confirm the ${name}. Check again before anything else; the same request will be reused.` };
    }
    await ledger.finishStep(key, name, created.Id, actor);
    return { id: String(created.Id) };
  }

  return async function sync(innovationsPaymentId, actor) {
    const ledger = await getLedger();
    const { row, scope } = await evidence(innovationsPaymentId);
    const key = model.identity({ ...scope, sourcePaymentId: row.id });
    const held = (reasons) => ({ status: 'held', reasons: reasons.length ? reasons : ['Needs review before it can go to QuickBooks.'] });
    const matched = async (found, status) => {
      const result = { paymentId: found.qboPaymentId, depositId: found.qboDepositIds[0], matchKind: found.matchKind };
      await ledger.recordMatched(key, result, actor);
      return { status, ...result };
    };
    if (row.status === 'matched') return matched(row, 'matched');

    let entry = await ledger.load(key);
    const proposal = model.prepareProposal(row, scope, policyFor(row, env));
    const approved = entry && entry.approved_version !== null && entry.approved_version === entry.current_version;
    const depositOnly = row.qboPaymentId && row.matchKind === 'marker' && row.reasons.every((reason) => reason === DEPOSIT_MISSING);
    if (!approved) {
      const saved = await ledger.save(proposal, actor);
      if (proposal.content.holds.length || saved.state !== 'ready_for_approval') return held(proposal.content.holds);
      if (!applyEnabled(scope.environment)) return { status: 'disabled', reasons: ['Ready for QuickBooks. Posting payments is switched off on this server.'] };
      await ledger.approve(key, proposal, actor, saved.version);
      entry = await ledger.load(key);
    } else if (!applyEnabled(scope.environment)) return { status: 'disabled', reasons: ['Posting payments to QuickBooks is switched off on this server.'] };
    else if (entry.payment_id && String(row.qboPaymentId) !== String(entry.payment_id)) return held([`QuickBooks payment ${entry.payment_id} was recorded for this receipt but no longer matches it.`, ...row.reasons]);
    else if (!entry.payment_id && !depositOnly && proposal.hash !== entry.snapshot_hash) return held(['The receipt or QuickBooks changed after approval, so nothing was sent.', ...row.reasons]);

    // Always build from the approved snapshot, not from whatever was read a moment ago.
    const content = JSON.parse(entry.snapshot_json);
    const writer = await openWriter();
    if (writer.environment !== scope.environment || writer.realmId !== scope.realmId) throw Object.assign(new Error('The QuickBooks company changed during this request. Nothing was sent.'), { statusCode: 409 });
    let paymentId = entry.payment_id;
    if (entry.payment_state !== 'verified') {
      const result = await step(ledger, key, 'payment', actor, async () => (depositOnly ? { Id: row.qboPaymentId }
        : writer.create('Payment', paymentPayload(content, { memo: row.memo, reference: row.reference }), entry.payment_request_id)));
      if (result.failed) return { status: 'failed', reasons: [result.failed] };
      paymentId = result.id;
    }
    if (entry.deposit_state !== 'verified') {
      const result = await step(ledger, key, 'deposit', actor, () => writer.create('Deposit', depositPayload(content, { memo: row.memo, paymentId }), entry.deposit_request_id));
      if (result.failed) return { status: 'failed', paymentId, reasons: [result.failed] };
    }
    // Success is what QuickBooks says when asked again, not what the create call returned.
    const after = (await evidence(innovationsPaymentId)).row;
    if (after.status !== 'matched' || cents(after.amount) !== cents(content.source.amount)) return { status: 'failed', paymentId, reasons: ['Sent, but QuickBooks does not match the receipt yet.', ...after.reasons] };
    return matched(after, 'posted');
  };
}

module.exports = { createPaymentPoster, depositPayload, methodIds, missingSettings, paymentPayload, policyFor };
