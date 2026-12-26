'use strict';

// Walk-in payments: capture, match, approve into Innovations, prove it arrived, then hand the
// Innovations receipt (never the staged copy) to the QuickBooks leg.
const model = require('./payments-model');
const { withAvailable } = require('./payments-store');
const { entryInstructions } = require('./payments-gateway');
const { cents } = require('./qbo-payment-review');

const { fail, receiptNumber } = model;
const QUEUE_DAYS = 30;
const barbadosDate = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Barbados', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const clear = { problemCode: null, problemDetail: null };
const problem = (code, detail) => ({ problemCode: code, problemDetail: detail.slice(0, 1000) });
// An Innovations receipt that quotes one of our numbers must pass that payment's checks before it goes anywhere.
const unverified = (number) => `This receipt quotes ${number} but has not been verified against it. Check ${number} first, or correct the reference in Innovations.`;
const isLive = (posted) => !posted.reversedById && !posted.reversalId;

function createPaymentsService({ store, source, gateway, postingEnabled, quickbooks, now = () => new Date() }) {
  const today = () => barbadosDate(now());
  const daysAgo = (days) => barbadosDate(new Date(now().getTime() - days * 86400000));

  async function requireCustomer(customerId, currency) {
    const customer = await source.getCustomer(customerId);
    if (!customer) throw fail('That customer is not active in Innovations.', 409);
    if (!customer.currency) throw fail(`Account ${customer.account} has no supported currency set in Innovations. Set it there first.`, 409);
    if (customer.currency !== currency) throw fail(`Account ${customer.account} is in ${customer.currency}; this payment is in ${currency}.`, 409);
    return customer;
  }
  async function detail(receiptId) {
    const receipt = await store.get(receiptId);
    return { receipt, instructions: receipt.state === 'posting_innovations' && !gateway.automatic ? entryInstructions(receipt) : null };
  }
  // Receipts another staged payment already accounts for are not duplicates of this one.
  async function similar(receipt) {
    const found = (await source.similarReceipts(receipt)).filter(isLive);
    const linked = await store.linkedTo(found.map((row) => row.id));
    return found.filter((row) => !linked.has(row.id)).map((row) => ({ id: row.id, date: row.date, amount: row.amount, reference: row.reference, method: model.METHODS[row.methodCode] || 'Unknown', invoices: row.allocations, differences: model.innovationsDifferences(receipt, row) }));
  }

  async function markPosted(receiptId, posted, actor, event = 'verified_in_innovations') {
    return store.change(receiptId, { actor }, (receipt) => {
      if (receipt.innovationsPaymentId === posted.id && ['posted_innovations', 'synced_quickbooks'].includes(receipt.state)) return null;
      const differences = model.innovationsDifferences(receipt, posted);
      if (differences.length) throw fail(`Innovations receipt ${posted.id} does not match: ${differences.join(' ')}`, 409);
      return { to: 'posted_innovations', event, set: { innovationsPaymentId: posted.id, innovationsVerifiedAt: now(), ...clear }, detail: { innovationsPaymentId: posted.id, reference: posted.reference } };
    }).catch((error) => {
      // Unique index: this Innovations receipt already belongs to another staged payment.
      if ([2601, 2627].includes(error.number)) throw fail(`Innovations receipt ${posted.id} is already linked to another payment.`, 409);
      throw error;
    });
  }
  const raise = (receiptId, actor, code, text, extra = {}) => store.change(receiptId, { actor }, (receipt) => (receipt.state === 'exception' && receipt.problemCode === code && receipt.problemDetail === text ? null
    : { to: 'exception', event: 'exception_raised', set: problem(code, text), detail: { code, text, ...extra } }));

  // Reads Innovations and settles where this payment really is. Safe to repeat.
  async function check(receiptId, actor) {
    const receipt = await store.get(receiptId);
    if (['captured', 'awaiting_match', 'ready_for_review', 'cancelled'].includes(receipt.state)) return { outcome: 'unchanged', ...(await detail(receiptId)) };
    if (receipt.innovationsPaymentId) {
      const posted = await source.receiptById(receipt.innovationsPaymentId);
      const differences = posted ? model.innovationsDifferences(receipt, posted) : [`Innovations receipt ${receipt.innovationsPaymentId} can no longer be found.`];
      if (differences.length) { await raise(receiptId, actor, posted?.reversedById ? 'innovations_reversed' : 'innovations_changed', differences.join(' ')); return { outcome: 'exception', ...(await detail(receiptId)) }; }
      if (receipt.state === 'exception') await markPosted(receiptId, posted, actor);
      return { outcome: 'verified', ...(await detail(receiptId)) };
    }
    const live = (await source.receiptsByNumber(receipt.receiptNo, receipt.number)).filter(isLive);
    if (!live.length) return { outcome: 'not_found', candidates: await similar(receipt), ...(await detail(receiptId)) };
    if (live.length > 1) await raise(receiptId, actor, 'innovations_duplicate', `${receipt.number} is on ${live.length} Innovations receipts (${live.map((row) => row.id).join(', ')}). Reverse the extra one in Innovations, then check again.`);
    else {
      const differences = model.innovationsDifferences(receipt, live[0]);
      if (differences.length) await raise(receiptId, actor, 'innovations_mismatch', `Innovations receipt ${live[0].id}: ${differences.join(' ')}`, { innovationsPaymentId: live[0].id });
      else { await markPosted(receiptId, live[0], actor); return { outcome: 'verified', ...(await detail(receiptId)) }; }
    }
    return { outcome: 'exception', ...(await detail(receiptId)) };
  }

  async function submit(receipt, actor) {
    let result;
    try { result = await gateway.submit({ requestId: receipt.postRequestId, receipt }); }
    catch (error) {
      await raise(receipt.receiptId, actor, error.rejected ? 'innovations_rejected' : 'innovations_outcome_unknown',
        error.rejected ? `Innovations refused the payment: ${error.message}` : 'Innovations did not confirm whether it recorded the payment. Check Innovations before trying again.');
      return { outcome: 'exception', ...(await detail(receipt.receiptId)) };
    }
    // Neither reply counts as posted. Only reading the receipt back does.
    if (result.status === 'awaiting_entry') return { outcome: 'awaiting_entry', ...(await detail(receipt.receiptId)) };
    const posted = await source.receiptById(result.innovationsPaymentId).catch(() => null);
    if (!posted) { await raise(receipt.receiptId, actor, 'innovations_outcome_unknown', `Innovations returned receipt ${result.innovationsPaymentId}, but it could not be read back.`); return { outcome: 'exception', ...(await detail(receipt.receiptId)) }; }
    const differences = model.innovationsDifferences(receipt, posted);
    if (differences.length) { await raise(receipt.receiptId, actor, 'innovations_mismatch', `Innovations receipt ${posted.id}: ${differences.join(' ')}`, { innovationsPaymentId: posted.id }); return { outcome: 'exception', ...(await detail(receipt.receiptId)) }; }
    await markPosted(receipt.receiptId, posted, actor);
    return { outcome: 'verified', ...(await detail(receipt.receiptId)) };
  }
  const requirePosting = () => { if (!postingEnabled()) throw fail('Posting to Innovations is switched off on this server. The payment stays ready for review.', 403); };

  const service = {
    detail,
    async queue() {
      const from = daysAgo(QUEUE_DAYS);
      const staged = await store.list({ from });
      const notices = [];
      let direct = [], ledger = new Map();
      try {
        const receipts = (await source.recentReceipts({ from, limit: 200 })).filter((row) => isLive(row) && cents(row.amount) > 0);
        const linked = await store.linkedTo(receipts.map((row) => row.id));
        direct = receipts.filter((row) => !linked.has(row.id));
        if (receipts.length === 200) notices.push('Showing the newest 200 Innovations receipts.');
      } catch { notices.push('Innovations could not be read, so payments entered there directly are not shown.'); }
      try { ledger = await quickbooks.states(direct.map((row) => row.id)); } catch { notices.push('QuickBooks status is unavailable for payments entered directly in Innovations.'); }
      const rows = [
        ...staged.map((r) => ({ origin: 'walk_in', key: r.receiptId, number: r.number, date: r.paymentDate, customer: r.customerName || r.payerName, account: r.customerAccount, method: model.METHODS[r.methodCode], amount: r.amount, currency: r.currency, allocated: r.allocatedAmount, unapplied: r.unappliedAmount, state: r.state, problem: r.problemDetail, innovationsPaymentId: r.innovationsPaymentId, qboPaymentId: r.qboPaymentId, version: r.version })),
        ...direct.map((r) => {
          const entry = ledger.get(r.id), claims = model.receiptNumberIn(r.reference);
          return { origin: 'innovations', key: `innovations-${r.id}`, number: `#${r.id}`, date: r.date, customer: r.customer, account: r.account, method: model.METHODS[r.methodCode] || 'Unknown', amount: r.amount, currency: r.currency, allocated: model.dollars(r.allocations.reduce((sum, line) => sum + (cents(line.amount) || 0), 0)), unapplied: null, discount: cents(r.discount) ? r.discount : null, reference: r.reference, allocations: r.allocations,
            state: entry?.state === 'posted' ? 'synced_quickbooks' : entry?.state === 'exception' || claims ? 'exception' : 'posted_innovations', problem: entry?.error || (claims ? unverified(claims) : null), innovationsPaymentId: r.id, qboPaymentId: entry?.paymentId || null };
        })
      ];
      const counts = Object.fromEntries(model.STATES.map((state) => [state, rows.filter((row) => row.state === state).length]));
      return { rows, counts, notices, posting: { enabled: postingEnabled(), automatic: gateway.automatic }, quickbooks: quickbooks.status() };
    },
    searchCustomers: (search) => source.searchCustomers(search),
    async capture(input, actor) {
      const capture = model.normalizeCapture(input, { today: today() });
      const customer = capture.customerId ? await requireCustomer(capture.customerId, capture.currency) : null;
      const { receipt, created } = await store.create(capture, customer, actor);
      return { created, ...(await detail(receipt.receiptId)) };
    },
    async assignCustomer(receiptId, { version, customerId }, actor) {
      const current = await store.get(receiptId);
      const customer = await requireCustomer(Number(customerId), current.currency);
      await store.change(receiptId, { version, actor }, () => ({ to: 'awaiting_match', event: 'customer_set', set: { customerId: customer.customerId, customerAccount: customer.account, customerName: customer.name, unappliedAmount: null, unappliedReason: null }, allocations: [], detail: { account: customer.account } }));
      return detail(receiptId);
    },
    async matching(receiptId) {
      const receipt = await store.get(receiptId);
      if (!receipt.customerId) throw fail('Choose the Innovations customer first.', 409);
      const invoices = withAvailable(await source.openInvoices(receipt.customerId), await store.reserved(receipt.customerId, receiptId));
      return { invoices, suggestion: model.suggestAllocations(receipt, invoices), oldestFirst: model.oldestFirst(receipt, invoices) };
    },
    async allocate(receiptId, { version, allocations, unappliedReason }, actor) {
      const { customerId } = await store.get(receiptId);
      if (!customerId) throw fail('Choose the Innovations customer first.', 409);
      const invoices = await source.openInvoices(customerId);
      await store.change(receiptId, { version, actor, customerLock: customerId }, async (receipt, tx) => {
        if (receipt.customerId !== customerId) throw fail('The customer changed. Refresh and match again.', 409);
        const result = model.checkAllocations(receipt, allocations, withAvailable(invoices, await store.reserved(customerId, receiptId, tx)), unappliedReason);
        return { to: result.state, event: 'allocations_saved', allocations: result.allocations, set: { unappliedAmount: result.unapplied, unappliedReason: result.unappliedReason }, detail: { allocations: result.allocations.map(({ invoiceId, amount }) => ({ invoiceId, amount })), unapplied: result.unapplied, reason: result.unappliedReason } };
      });
      return detail(receiptId);
    },
    async post(receiptId, { version, acceptSimilar }, actor) {
      requirePosting();
      const current = await store.get(receiptId);
      if (current.state !== 'ready_for_review') throw fail('Only a payment that is ready for review can be posted.', 409);
      await requireCustomer(current.customerId, current.currency);
      const existing = await similar(current);
      if (existing.length && acceptSimilar !== true) return { outcome: 'similar_found', candidates: existing, ...(await detail(receiptId)) };
      const invoices = await source.openInvoices(current.customerId);
      const approved = await store.change(receiptId, { version, actor, customerLock: current.customerId }, async (receipt, tx) => {
        // Balances may have moved since matching.
        const result = model.checkAllocations(receipt, receipt.allocations, withAvailable(invoices, await store.reserved(receipt.customerId, receiptId, tx)), receipt.unappliedReason);
        if (result.state !== 'ready_for_review') throw fail('Match this payment again before posting it.', 409);
        return { to: 'posting_innovations', event: 'approved_for_innovations', set: { postRequestId: model.requestId(receipt), postAttempts: receipt.postAttempts + 1, approvedBy: actor, approvedAt: now(), ...clear },
          detail: { approvedVersion: receipt.version, mode: gateway.mode, similarAccepted: existing.map((row) => row.id) } };
      });
      return submit(approved, actor);
    },
    // Only for an automatic gateway. The original request identity is reused, never replaced.
    async retry(receiptId, { version }, actor) {
      requirePosting();
      if (!gateway.automatic) throw fail('Check Innovations instead: staff enter this payment there.', 409);
      const found = await check(receiptId, actor);
      if (found.outcome !== 'not_found') return found;
      const { receipt } = found;
      if (receipt.version !== Number(version)) throw fail('This payment changed since you opened it. Refresh and check it again.', 409);
      if (receipt.problemCode !== 'innovations_rejected' && !gateway.idempotent) throw fail('Innovations may still have recorded this payment, and it cannot recognise a repeat. Confirm in Innovations first.', 409);
      const claimed = await store.change(receiptId, { version, actor }, (row) => ({ to: 'posting_innovations', event: 'innovations_retry', set: { postAttempts: row.postAttempts + 1, ...clear }, detail: { requestId: row.postRequestId } }));
      return submit(claimed, actor);
    },
    check,
    async checkPosting(actor) {
      const open = (await store.list({ from: today() })).filter((row) => row.state === 'posting_innovations').slice(0, 25);
      let verified = 0;
      for (const row of open) if ((await check(row.receiptId, actor)).outcome === 'verified') verified += 1;
      return { checked: open.length, verified };
    },
    // For a receipt typed into Innovations without its OptiLens number. Every field must still agree.
    async link(receiptId, { version, innovationsPaymentId }, actor) {
      const current = await store.get(receiptId);
      if (version !== undefined && Number(version) !== current.version) throw fail('This payment changed since you opened it. Refresh and check it again.', 409);
      if (current.innovationsPaymentId || !['ready_for_review', 'posting_innovations', 'exception'].includes(current.state)) throw fail('This payment cannot be linked now.', 409);
      const posted = await source.receiptById(innovationsPaymentId);
      if (!posted) throw fail(`Innovations receipt ${innovationsPaymentId} was not found.`, 404);
      await markPosted(receiptId, posted, actor, 'linked_to_innovations');
      return { outcome: 'verified', ...(await detail(receiptId)) };
    },
    async withdraw(receiptId, { version }, actor) {
      const current = await store.get(receiptId);
      if (!['posting_innovations', 'exception'].includes(current.state)) throw fail('This payment is not waiting on Innovations.', 409);
      if (current.qboPaymentId) throw fail('This payment reached QuickBooks. Correct it there and in Innovations, then cancel it here with a reason.', 409);
      await requireNotInInnovations(current);
      await store.change(receiptId, { version, actor }, () => ({ to: 'awaiting_match', event: 'withdrawn', set: { innovationsPaymentId: null, innovationsVerifiedAt: null, postRequestId: null, approvedBy: null, approvedAt: null, ...clear }, detail: { previousInnovationsPaymentId: current.innovationsPaymentId } }));
      return detail(receiptId);
    },
    async cancel(receiptId, { version, reason }, actor) {
      const why = String(reason || '').trim().slice(0, 300);
      if (why.length < 3) throw fail('Say why this payment is being cancelled.');
      const current = await store.get(receiptId);
      if (current.state === 'exception') await requireNotInInnovations(current);
      await store.change(receiptId, { version, actor }, () => ({ to: 'cancelled', event: 'cancelled', detail: { reason: why } }));
      return detail(receiptId);
    },
    async syncToQuickBooks(innovationsPaymentId, actor) {
      const owner = (await store.linkedTo([innovationsPaymentId])).get(String(innovationsPaymentId));
      if (owner) {
        const verified = await check(owner.receiptId, actor);
        if (verified.outcome !== 'verified') throw fail('Innovations no longer matches this payment. Resolve that first.', 409);
      }
      else {
        const claims = model.receiptNumberIn((await source.receiptById(innovationsPaymentId))?.reference);
        if (claims) throw fail(unverified(claims), 409);
      }
      const result = await quickbooks.sync(innovationsPaymentId, actor);
      if (owner && ['matched', 'posted'].includes(result.status)) await store.change(owner.receiptId, { actor }, (receipt) => (receipt.state === 'synced_quickbooks' && receipt.qboPaymentId === result.paymentId ? null
        : { to: 'synced_quickbooks', event: 'synced_to_quickbooks', set: { qboPaymentId: result.paymentId, qboDepositId: result.depositId, qboSyncedAt: now(), ...clear }, detail: result }));
      return { ...result, ...(owner ? await detail(owner.receiptId) : {}) };
    },
    async reconcile(options) {
      const review = await quickbooks.review(options);
      const staged = await store.list({ from: review.window.from });
      return { ...review, reconciliation: model.buildReconciliation({ staged, review }) };
    }
  };
  async function requireNotInInnovations(receipt) {
    if (gateway.automatic && receipt.problemCode !== 'innovations_rejected' && !receipt.innovationsPaymentId) throw fail('Innovations may still be processing this payment. Check it first.', 409);
    const found = await source.receiptsByNumber(receipt.receiptNo, receiptNumber(receipt.receiptNo));
    if (receipt.innovationsPaymentId) found.push(await source.receiptById(receipt.innovationsPaymentId));
    const live = found.filter((row) => row && isLive(row));
    if (live.length) throw fail(`Innovations still holds this payment as receipt ${live[0].id}. Reverse it in Innovations first.`, 409);
  }
  return service;
}

let shared;
function paymentsService() {
  if (shared) return shared;
  const db = require('./db');
  const invoiceSync = require('./qbo-invoice-sync');
  const { gatewayFromEnv, postingEnabled } = require('./payments-gateway');
  const { paymentService } = require('./qbo-payment-service');
  const { createLedger } = require('./qbo-payment-ledger');
  const { createPaymentPoster, missingSettings } = require('./qbo-payment-poster');
  const comparison = paymentService();
  const getLedger = async () => createLedger(await db.getAppPool());
  shared = createPaymentsService({
    store: require('./payments-store').createPaymentsStore(db.getAppPool),
    source: require('./payments-source').createPaymentsSource(db.getSourcePool),
    gateway: gatewayFromEnv(), postingEnabled: () => postingEnabled(),
    quickbooks: {
      review: (options) => comparison.review(options),
      sync: createPaymentPoster({ evidence: (id) => comparison.evidence(id), getLedger, openWriter: invoiceSync.openQboPaymentWriter, applyEnabled: invoiceSync.paymentsApplyEnabled }),
      states: async (ids) => (await getLedger()).states(invoiceSync.configuredEnvironment(), ids),
      status: () => ({ enabled: invoiceSync.paymentsApplyEnabled(), missing: missingSettings() })
    }
  });
  return shared;
}

module.exports = { createPaymentsService, paymentsService };
