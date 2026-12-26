'use strict';

// End-to-end against a real, throwaway SQL Server LocalDB database with synthetic ledgers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { available, createTestDatabase } = require('./helpers/localdb');
const { createDesk, createWorld, POLICY, prepareDatabase } = require('./helpers/payments-world');

const actor = randomUUID();
const NOW = new Date('2026-12-24T15:00:00Z');

test('payments pipeline', { skip: available() ? false : 'SQL Server LocalDB is not installed', timeout: 170000 }, async (t) => {
  const db = await createTestDatabase();
  t.after(() => db.drop());
  await prepareDatabase(db, actor);
  await db.migrate('063-payments-pipeline.sql'); // an interrupted update may run it again

  const desk = (options) => createDesk(db.pool, { posting: true, now: () => NOW, ...options });
  const form = (changes = {}) => ({ receivedConfirmed: true, captureKey: randomUUID(), customerId: 10, payerName: 'Test Payer', amount: '100.00', currency: 'BBD', paymentDate: '2026-12-24', methodCode: 2, ...changes });
  const count = async (table, where = '1=1') => (await db.pool.request().query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)).recordset[0].n;
  async function ready(service, changes = {}, allocations = [{ invoiceId: 1001, amount: '60.00' }, { invoiceId: 1002, amount: '40.00' }], unappliedReason) {
    const { receipt } = await service.capture(form(changes), actor);
    return (await service.allocate(receipt.receiptId, { version: receipt.version, allocations, unappliedReason }, actor)).receipt;
  }
  // The synthetic world numbers receipts from 7000 every time; give each scenario its own ledger scope.
  const reset = () => db.exec('DELETE FROM qbo.payment_proposal_versions; DELETE FROM qbo.payment_ledger; DELETE FROM payments.receipt_events; DELETE FROM payments.allocations; DELETE FROM payments.receipts;');

  await t.test('walk-in payment across two invoices appears once in each ledger', async () => {
    const { world, service } = desk();
    let receipt = await ready(service);
    assert.equal(receipt.state, 'ready_for_review');
    const posted = await service.post(receipt.receiptId, { version: receipt.version }, actor);
    assert.equal(posted.outcome, 'awaiting_entry');
    assert.equal(posted.receipt.state, 'posting_innovations');
    assert.equal(posted.instructions.reference, receipt.number);
    assert.equal((await service.check(receipt.receiptId, actor)).outcome, 'not_found');
    await assert.rejects(service.syncToQuickBooks('7000', actor)); // nothing in Innovations yet
    const entered = world.enterFrom(posted.receipt);
    assert.equal((await service.check(receipt.receiptId, actor)).receipt.state, 'posted_innovations');
    const results = await Promise.allSettled([service.syncToQuickBooks(entered.id, actor), service.syncToQuickBooks(entered.id, actor)]);
    assert.ok(results.some((r) => r.status === 'fulfilled' && r.value.status === 'posted'), JSON.stringify(results.map((r) => r.reason?.message || r.value)));
    assert.equal((await service.syncToQuickBooks(entered.id, actor)).status, 'matched');
    receipt = (await service.detail(receipt.receiptId)).receipt;
    assert.equal(receipt.state, 'synced_quickbooks');
    assert.deepEqual(world.qbo.creates, { Payment: 1, Deposit: 1 });
    assert.equal(world.receipts.length, 1);
    const [payment] = world.qbo.payments;
    assert.equal(payment.TotalAmt, 100);
    assert.deepEqual(payment.Line.map((l) => [l.LinkedTxn[0].TxnId, l.Amount]), [['Q1001', 60], ['Q1002', 40]]);
    assert.equal(world.qbo.deposits[0].Line[0].Amount, 100);
    assert.deepEqual(receipt.history.map((h) => h.toState), ['awaiting_match', 'ready_for_review', 'posting_innovations', 'posted_innovations', 'synced_quickbooks']);
    assert.equal(receipt.history[0].actor, 'Test Clerk');
    assert.equal(await count('core.audit_events', `entity_id = '${receipt.receiptId}'`), 5);
    await reset();
  });

  await t.test('payment typed directly into Innovations is visible, never staged, and posts to QuickBooks once', async () => {
    const { world, service } = desk();
    const direct = world.enter({ amount: '250.00', methodCode: 1, reference: '001238', allocations: [{ invoiceId: 1003, amount: '250.00' }] });
    let row = (await service.queue()).rows.find((r) => r.innovationsPaymentId === direct.id);
    assert.equal(row.origin, 'innovations'); assert.equal(row.state, 'posted_innovations');
    assert.equal((await service.syncToQuickBooks(direct.id, actor)).status, 'posted');
    assert.equal((await service.syncToQuickBooks(direct.id, actor)).status, 'matched');
    row = (await service.queue()).rows.find((r) => r.innovationsPaymentId === direct.id);
    assert.equal(row.state, 'synced_quickbooks');
    assert.equal(world.receipts.length, 1); assert.equal(await count('payments.receipts'), 0);
    assert.deepEqual(world.qbo.creates, { Payment: 1, Deposit: 1 });
    assert.equal(world.qbo.payments[0].PaymentMethodRef.value, '5');
    await reset();
  });

  await t.test('repeated and simultaneous form submissions create one payment', async () => {
    const { service } = desk();
    const input = form();
    const results = await Promise.all(Array.from({ length: 4 }, () => service.capture(input, actor)));
    assert.equal(new Set(results.map((r) => r.receipt.receiptId)).size, 1);
    assert.equal(results.filter((r) => r.created).length, 1);
    await assert.rejects(service.capture({ ...input, amount: '101.00' }, actor), { statusCode: 409 });
    assert.equal(await count('payments.receipts'), 1);
    await reset();
  });

  await t.test('partial payments work and two staged payments cannot claim the same balance', async () => {
    const { world, service } = desk();
    const first = await ready(service, { amount: '150.00' }, [{ invoiceId: 1003, amount: '150.00' }]);
    const second = (await service.capture(form({ amount: '150.00' }), actor)).receipt;
    const { invoices } = await service.matching(second.receiptId);
    assert.deepEqual([invoices.find((i) => i.invoiceId === 1003).reserved, invoices.find((i) => i.invoiceId === 1003).available], ['150.00', '100.00']);
    await assert.rejects(service.allocate(second.receiptId, { version: second.version, allocations: [{ invoiceId: 1003, amount: '150.00' }] }, actor), { statusCode: 409 });
    const posted = await service.post(first.receiptId, { version: first.version }, actor);
    world.enterFrom(posted.receipt);
    assert.equal((await service.check(first.receiptId, actor)).receipt.state, 'posted_innovations');
    assert.equal(world.invoices.find((i) => i.invoiceId === 1003).amountDue, '100.00');
    await reset();
    // Same rule when both arrive at the same instant.
    const racing = desk().service;
    const [a, b] = [(await racing.capture(form({ amount: '60.00' }), actor)).receipt, (await racing.capture(form({ amount: '60.00' }), actor)).receipt];
    const claims = await Promise.allSettled([a, b].map((r) => racing.allocate(r.receiptId, { version: r.version, allocations: [{ invoiceId: 1001, amount: '60.00' }] }, actor)));
    assert.deepEqual(claims.map((c) => c.status).sort(), ['fulfilled', 'rejected']);
    await reset();
  });

  await t.test('unmatched and new-customer payments wait, and credit left over needs a reason and stays out of QuickBooks', async () => {
    const { world, service } = desk();
    const captured = (await service.capture(form({ customerId: null, isNewCustomer: true, payerContact: '555-0100' }), actor)).receipt;
    assert.equal(captured.state, 'captured');
    await assert.rejects(service.matching(captured.receiptId), { statusCode: 409 });
    await assert.rejects(service.assignCustomer(captured.receiptId, { version: captured.version, customerId: 11 }, actor), /is in USD/);
    await assert.rejects(service.assignCustomer(captured.receiptId, { version: captured.version, customerId: 12 }, actor), /no supported currency/);
    let receipt = (await service.assignCustomer(captured.receiptId, { version: captured.version, customerId: 10 }, actor)).receipt;
    receipt = (await service.allocate(receipt.receiptId, { version: receipt.version, allocations: [{ invoiceId: 1001, amount: '60.00' }] }, actor)).receipt;
    assert.equal(receipt.state, 'awaiting_match'); assert.equal(receipt.unappliedAmount, '40.00');
    await assert.rejects(service.post(receipt.receiptId, { version: receipt.version }, actor), { statusCode: 409 });
    receipt = (await service.allocate(receipt.receiptId, { version: receipt.version, allocations: [{ invoiceId: 1001, amount: '60.00' }], unappliedReason: 'Deposit on next order' }, actor)).receipt;
    assert.equal(receipt.state, 'ready_for_review');
    const posted = await service.post(receipt.receiptId, { version: receipt.version }, actor);
    const entered = world.enterFrom(posted.receipt);
    assert.equal((await service.check(receipt.receiptId, actor)).receipt.state, 'posted_innovations');
    assert.equal((await service.syncToQuickBooks(entered.id, actor)).status, 'held');
    assert.deepEqual(world.qbo.creates, { Payment: 0, Deposit: 0 });
    await reset();
  });

  await t.test('stale versions, double approval and changed balances are refused', async () => {
    const { world, service } = desk();
    const receipt = await ready(service);
    await assert.rejects(service.allocate(receipt.receiptId, { version: receipt.version - 1, allocations: [] }, actor), { statusCode: 409 });
    const approvals = await Promise.allSettled([1, 2, 3].map(() => service.post(receipt.receiptId, { version: receipt.version }, actor)));
    assert.equal(approvals.filter((a) => a.status === 'fulfilled').length, 1);
    assert.equal((await service.detail(receipt.receiptId)).receipt.postAttempts, 1);
    const other = await ready(service, { amount: '100.00' }, [{ invoiceId: 1004, amount: '100.00' }]);
    world.enter({ amount: '30.00', allocations: [{ invoiceId: 1004, amount: '30.00' }] });
    await assert.rejects(service.post(other.receiptId, { version: other.version }, actor), /70\.00 left to pay/);
    await reset();
  });

  await t.test('a wrong entry in Innovations is caught, and fixing it there resolves it', async () => {
    const { world, service } = desk();
    const receipt = await ready(service);
    const posted = await service.post(receipt.receiptId, { version: receipt.version }, actor);
    const wrong = world.enterFrom(posted.receipt, { allocations: [{ invoiceId: 1004, amount: '100.00' }] });
    const result = await service.check(receipt.receiptId, actor);
    assert.equal(result.receipt.state, 'exception'); assert.match(result.receipt.problemDetail, /Invoice 1001 was not paid/);
    await assert.rejects(service.withdraw(receipt.receiptId, { version: result.receipt.version }, actor), /Reverse it in Innovations/);
    await assert.rejects(service.syncToQuickBooks(wrong.id, actor), /has not been verified/);
    assert.equal((await service.queue()).rows.find((r) => r.innovationsPaymentId === wrong.id).state, 'exception');
    world.reverse(wrong);
    const right = world.enterFrom(posted.receipt);
    assert.equal((await service.check(receipt.receiptId, actor)).receipt.innovationsPaymentId, right.id);
    world.enterFrom(posted.receipt, { allocations: [{ invoiceId: 1004, amount: '100.00' }] });
    world.reverse(right);
    const reversed = await service.check(receipt.receiptId, actor);
    assert.equal(reversed.receipt.problemCode, 'innovations_reversed');
    await assert.rejects(service.syncToQuickBooks(right.id, actor), { statusCode: 409 });
    await reset();
  });

  await t.test('the same receipt number on two Innovations receipts is an exception', async () => {
    const { world, service } = desk();
    const receipt = await ready(service, { amount: '50.00' }, [{ invoiceId: 1003, amount: '50.00' }]);
    const posted = await service.post(receipt.receiptId, { version: receipt.version }, actor);
    world.enterFrom(posted.receipt); world.enterFrom(posted.receipt);
    assert.equal((await service.check(receipt.receiptId, actor)).receipt.problemCode, 'innovations_duplicate');
    await reset();
  });

  await t.test('a similar receipt already in Innovations stops the first attempt, and can be linked instead', async () => {
    const { world, service } = desk();
    const receipt = await ready(service, { amount: '50.00' }, [{ invoiceId: 1003, amount: '50.00' }]);
    const existing = world.enter({ amount: '50.00', allocations: [{ invoiceId: 1003, amount: '50.00' }] });
    const warned = await service.post(receipt.receiptId, { version: receipt.version }, actor);
    assert.equal(warned.outcome, 'similar_found'); assert.equal(warned.receipt.state, 'ready_for_review');
    assert.equal(warned.candidates[0].id, existing.id);
    assert.equal((await service.link(receipt.receiptId, { version: receipt.version, innovationsPaymentId: existing.id }, actor)).receipt.state, 'posted_innovations');
    const second = await ready(service, { amount: '50.00' }, [{ invoiceId: 1003, amount: '50.00' }]);
    await assert.rejects(service.link(second.receiptId, { version: second.version, innovationsPaymentId: existing.id }, actor), /already linked/);
    await reset();
  });

  await t.test('automatic gateway: lost replies never create a second receipt', async () => {
    const world = createWorld();
    const requests = new Map();
    let mode = 'lost_reply', submits = 0;
    const gateway = { mode: 'synthetic', automatic: true, idempotent: true, async submit({ requestId, receipt }) {
      submits += 1;
      if (mode === 'rejected') throw Object.assign(new Error('Period is closed'), { rejected: true });
      if (mode === 'lost_request') throw new Error('socket hang up');
      if (!requests.has(requestId)) requests.set(requestId, world.enterFrom(receipt).id);
      if (mode === 'lost_reply') throw new Error('socket hang up');
      return { status: 'submitted', innovationsPaymentId: requests.get(requestId) };
    } };
    const { service } = desk({ world, gateway });
    let receipt = await ready(service);
    let result = await service.post(receipt.receiptId, { version: receipt.version }, actor);
    assert.equal(result.receipt.problemCode, 'innovations_outcome_unknown');
    result = await service.retry(receipt.receiptId, { version: result.receipt.version }, actor);
    assert.equal(result.receipt.state, 'posted_innovations'); assert.equal(submits, 1); assert.equal(world.receipts.length, 1);

    mode = 'lost_request';
    receipt = await ready(service, { amount: '20.00' }, [{ invoiceId: 1003, amount: '20.00' }]);
    result = await service.post(receipt.receiptId, { version: receipt.version }, actor);
    await assert.rejects(service.withdraw(receipt.receiptId, { version: result.receipt.version }, actor), /may still be processing/);
    const request = result.receipt.postRequestId;
    mode = 'ok';
    const retries = await Promise.allSettled([1, 2].map(() => service.retry(receipt.receiptId, { version: result.receipt.version }, actor)));
    assert.ok(retries.some((r) => r.status === 'fulfilled' && r.value.receipt.state === 'posted_innovations'));
    assert.equal((await service.detail(receipt.receiptId)).receipt.postRequestId, request);
    assert.equal(world.receipts.length, 2);

    mode = 'rejected';
    receipt = await ready(service, { amount: '30.00' }, [{ invoiceId: 1003, amount: '30.00' }]);
    result = await service.post(receipt.receiptId, { version: receipt.version }, actor);
    assert.equal(result.receipt.problemCode, 'innovations_rejected');
    assert.equal((await service.withdraw(receipt.receiptId, { version: result.receipt.version }, actor)).receipt.state, 'awaiting_match');
    assert.equal(world.receipts.length, 2);
    await reset();
  });

  await t.test('QuickBooks failures at every step end with one payment and one deposit', async () => {
    for (const failures of [['timeout_after'], ['timeout_before'], ['refused'], [null, 'timeout_after'], [null, 'timeout_before'], [null, 'refused']]) {
      const { world, service } = desk();
      const direct = world.enter({ amount: '60.00', allocations: [{ invoiceId: 1001, amount: '60.00' }] });
      world.qbo.failures.push(...failures);
      const first = await service.syncToQuickBooks(direct.id, actor);
      assert.equal(first.status, 'failed', String(failures));
      assert.equal((await service.queue()).rows[0].state, 'exception');
      const second = await service.syncToQuickBooks(direct.id, actor);
      assert.ok(['posted', 'matched'].includes(second.status), `${failures}: ${JSON.stringify(second)}`);
      assert.deepEqual(world.qbo.creates, { Payment: 1, Deposit: 1 }, String(failures));
      await reset();
    }
  });

  await t.test('a discount reaches QuickBooks as Innovations records it, once, whatever fails', async () => {
    for (const failures of [[], ['timeout_after'], ['refused'], [null, 'timeout_after'], [null, 'timeout_before'], [null, 'refused']]) {
      const { world, service } = desk();
      const receipt = world.enter({ amount: '99.00', discount: '1.00', methodCode: 4, allocations: [{ invoiceId: 1001, amount: '60.00' }, { invoiceId: 1002, amount: '40.00' }] });
      world.qbo.failures.push(...failures);
      if (failures.length) assert.equal((await service.syncToQuickBooks(receipt.id, actor)).status, 'failed');
      const result = await service.syncToQuickBooks(receipt.id, actor);
      assert.ok(['posted', 'matched'].includes(result.status), JSON.stringify(result));
      assert.equal((await service.syncToQuickBooks(receipt.id, actor)).status, 'matched');
      assert.deepEqual(world.qbo.creates, { Payment: 1, Deposit: 1 }, String(failures));
      // Bank gets the cash, discounts the difference, receivables the full amount; nothing is left in between.
      assert.deepEqual(world.books(), { 20: '99.00', 21: '0.00', 22: '1.00', receivable: '-100.00' });
      const { reconciliation } = await service.reconcile({ from: '2026-12-01', to: '2026-12-24' });
      assert.deepEqual(reconciliation.issues, []);
      await reset();
    }
    const unset = desk({ env: { ...POLICY, OPTILENS_QBO_PAYMENT_DISCOUNT_ACCOUNT_ID: '' } });
    const receipt = unset.world.enter({ amount: '99.00', discount: '1.00', allocations: [{ invoiceId: 1004, amount: '100.00' }] });
    const held = await unset.service.syncToQuickBooks(receipt.id, actor);
    assert.equal(held.status, 'held'); assert.match(held.reasons.join(' '), /Discount account/);
    assert.deepEqual(unset.world.qbo.creates, { Payment: 0, Deposit: 0 });
    await reset();
  });

  await t.test('reconciliation separates each kind of problem', async () => {
    const { world, service } = desk();
    const synced = world.enter({ amount: '60.00', allocations: [{ invoiceId: 1001, amount: '60.00' }] });
    await service.syncToQuickBooks(synced.id, actor);
    const unsent = world.enter({ amount: '40.00', allocations: [{ invoiceId: 1002, amount: '40.00' }] });
    const allowed = world.enter({ amount: '90.00', allowance: '10.00', allocations: [{ invoiceId: 1004, amount: '100.00' }] });
    world.qbo.payments.push({ Id: 'P99', TxnDate: '2026-12-24', TotalAmt: 77, CustomerRef: { value: '9', name: 'Synthetic Optical' }, CurrencyRef: { value: 'BBD' }, Line: [] });
    const waiting = await ready(service, { amount: '25.00' }, [{ invoiceId: 1003, amount: '25.00' }]);
    await ready(service, { amount: '25.00' }, [{ invoiceId: 1003, amount: '25.00' }]);
    await service.post(waiting.receiptId, { version: waiting.version }, actor);
    const { reconciliation } = await service.reconcile({ from: '2026-12-01', to: '2026-12-24' });
    const of = (kind) => reconciliation.issues.filter((i) => i.kind === kind);
    assert.deepEqual(of('missing_quickbooks').map((i) => i.innovationsPaymentId), [unsent.id]);
    assert.deepEqual(of('discrepancy').map((i) => i.innovationsPaymentId), [allowed.id]);
    assert.deepEqual(of('missing_innovations').map((i) => i.receiptId || i.qboPaymentId).sort(), [waiting.receiptId, 'P99'].sort());
    assert.equal(of('duplicate_risk').length, 1);
    assert.ok(!reconciliation.issues.some((i) => i.innovationsPaymentId === synced.id));
    await reset();
  });

  await t.test('switches, cutover and a dropped connection fail closed', async () => {
    const off = desk({ posting: false, apply: false });
    const receipt = await ready(off.service);
    await assert.rejects(off.service.post(receipt.receiptId, { version: receipt.version }, actor), { statusCode: 403 });
    const direct = off.world.enter({ amount: '100.00', allocations: [{ invoiceId: 1004, amount: '100.00' }] });
    assert.equal((await off.service.syncToQuickBooks(direct.id, actor)).status, 'disabled');
    const early = desk({ env: { ...POLICY, OPTILENS_QBO_PAYMENT_CUTOVER_DATE: '2027-01-01' } });
    early.world.enter({ amount: '100.00', allocations: [{ invoiceId: 1004, amount: '100.00' }] });
    await reset();
    const heldBack = await early.service.syncToQuickBooks('7000', actor);
    assert.equal(heldBack.status, 'held'); assert.match(heldBack.reasons.join(' '), /cutover/);
    assert.deepEqual(early.world.qbo.creates, { Payment: 0, Deposit: 0 });
    const down = desk();
    const waiting = await ready(down.service);
    down.world.offline = true;
    await assert.rejects(down.service.post(waiting.receiptId, { version: waiting.version }, actor));
    assert.equal((await down.service.detail(waiting.receiptId)).receipt.state, 'ready_for_review');
    const queue = await down.service.queue();
    assert.equal(queue.rows.length, 1); assert.match(queue.notices[0], /could not be read/);
    await reset();
  });
});
