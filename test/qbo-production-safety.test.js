const test = require('node:test');
const assert = require('node:assert/strict');

const { classifyExistingTransactions, isProduction, productionApplyEnabled, transactionSnapshotHash } = require('../lib/qbo-invoice-sync');

const invoice = { sourceInvoiceId: 12345 };
const exact = { Id: '77', DocNumber: '12345', PrivateNote: 'OptiLens source Innovations invoice 12345', SyncToken: '0' };

test('production QBO reconciliation only accepts one exact source marker match', () => {
  assert.equal(classifyExistingTransactions(invoice, []).kind, 'none');
  assert.equal(classifyExistingTransactions(invoice, [{ resource: 'Invoice', transaction: exact }]).kind, 'exact');
  assert.equal(classifyExistingTransactions(invoice, [{ resource: 'Invoice', transaction: { ...exact, PrivateNote: 'manual invoice' } }]).kind, 'ambiguous');
  assert.equal(classifyExistingTransactions(invoice, [{ resource: 'Invoice', transaction: exact }, { resource: 'CreditMemo', transaction: { ...exact, Id: '78' } }]).kind, 'ambiguous');
});

test('production detection and apply flag fail closed', () => {
  assert.equal(isProduction({ environment: 'production' }), true);
  assert.equal(isProduction({ environment: 'sandbox' }), false);
  const previous = process.env.OPTILENS_QBO_PRODUCTION_APPLY_ENABLED;
  delete process.env.OPTILENS_QBO_PRODUCTION_APPLY_ENABLED;
  assert.equal(productionApplyEnabled(), false);
  process.env.OPTILENS_QBO_PRODUCTION_APPLY_ENABLED = 'true';
  assert.equal(productionApplyEnabled(), true);
  if (previous === undefined) delete process.env.OPTILENS_QBO_PRODUCTION_APPLY_ENABLED;
  else process.env.OPTILENS_QBO_PRODUCTION_APPLY_ENABLED = previous;
});

test('QBO snapshots have a stable hash and detect a transaction change', () => {
  assert.equal(transactionSnapshotHash(exact), transactionSnapshotHash({ ...exact }));
  assert.notEqual(transactionSnapshotHash(exact), transactionSnapshotHash({ ...exact, PrivateNote: 'manually changed' }));
});


test('historical credit link accepts only unique exact evidence, including normal QuickBooks positive credit amounts', () => {
  const { creditLinkEvidence } = require('../lib/qbo-invoice-sync');
  const source = { sourceInvoiceId: 9012, sourceCustomerId: 92, customerAccount: 'TEST', isCredit: true,
    invoiceTime: new Date('2026-11-30T15:52:00Z'), total: -117.5, taxAmount: -17.5 };
  const target = { Id: '120', SyncToken: '0', DocNumber: '9012', TxnDate: '2026-11-30', CustomerRef: { value: '331' },
    CurrencyRef: { value: 'BBD' }, TotalAmt: 117.5, TxnTaxDetail: { TotalTax: 17.5 } };
  const row = { resource: 'CreditMemo', transaction: target };
  const check = (rows = [row], customer = '331', currency = 'BBD', from = source) => creditLinkEvidence(from, rows, customer, currency);
  assert.equal(check().eligible, true);
  assert.equal(check().totalCents, 11750);
  assert.equal(check().taxCents, 1750);
  assert.notEqual(check().fingerprint, check([{ ...row, transaction: { ...target, SyncToken: '1' } }]).fingerprint);
  for (const rows of [[], [row, row], [{ ...row, resource: 'Invoice' }], ...[
    { DocNumber: '9013' }, { TxnDate: '2026-12-01' }, { TotalAmt: 117.51 }, { TotalAmt: 117.5001 }, { CurrencyRef: null },
    { CurrencyRef: { value: 'USD' } }, { TxnTaxDetail: null }, { TxnTaxDetail: { TotalTax: 17.49 } },
    { PrivateNote: 'OptiLens source Innovations invoice 9013' }
  ].map((change) => [{ ...row, transaction: { ...target, ...change } }])]) assert.equal(check(rows).eligible, false);
  assert.equal(check([row], '999').eligible, false);
  assert.equal(check([row], '331', '').eligible, false);
  assert.equal(check([row], '331', 'BBD', { ...source, isCredit: false }).eligible, false);
});


test('only authorized staff can preview or confirm a credit link; confirmation requires evidence', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const routePath = path.join(__dirname, '../lib/qbo-invoice-routes.js');
  const calls = [];
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(routePath, 'utf8'), { URL, module, require(name) {
    if (name === './qbo-invoice-sync') { const review = (kind) => async (r) => { calls.push({ ...r, kind }); return r.proof ? { linked: true } : { eligible: true }; }; return { reviewExistingCredit: review('credit'), reviewExistingInvoice: review('invoice') }; }
    if (name === './qbo-approval-jobs') return { createApprovalJobs: () => ({}) };
    return {};
  } }, { filename: routePath });
  const invoke = async (method, body, authorized, kind = "credit") => {
    let result;
    const handled = await module.exports.handleQboInvoiceRoute({
      req: { method }, res: {}, url: new URL('https://example.invalid/api/automation/qbo-invoices/9012/link-existing-' + kind),
      readJsonBody: async () => body,
      requirePermission: async (_, permission) => {
        assert.equal(permission, 'automation.manage');
        if (!authorized) throw Object.assign(new Error('Forbidden'), { statusCode: 403 });
        return { userId: 'authenticated-operator' };
      },
      handleApi: async (_, work) => { try { result = await work(); } catch (e) { result = e.statusCode; } }
    });
    assert.equal(handled, true);
    return result;
  };
  assert.equal(await invoke('GET', {}, false), 403);
  assert.equal(await invoke('POST', { proof: 'a'.repeat(64) }, false), 403);
  assert.equal(await invoke('POST', {}, true), 400);
  assert.equal(calls.length, 0);
  assert.equal((await invoke('GET', {}, true)).eligible, true);
  assert.equal(calls[0].proof, undefined);
  assert.equal((await invoke('POST', { proof: 'a'.repeat(64), actorUserId: 'untrusted' }, true)).linked, true);
  assert.equal(calls[1].actorUserId, 'authenticated-operator');
  assert.equal(await invoke('GET', {}, false, 'invoice'), 403);
  assert.equal(await invoke('POST', {}, true, 'invoice'), 400);
  assert.equal((await invoke('GET', {}, true, 'invoice')).eligible, true);
  assert.equal((await invoke('POST', { proof: 'b'.repeat(64) }, true, 'invoice')).linked, true);
  assert.equal(calls[3].kind, 'invoice');
});

test('existing regular invoice requires a unique, positive and exact match', () => {
  const { existingLinkEvidence } = require('../lib/qbo-invoice-sync');
  const source = { sourceInvoiceId: 9012, sourceCustomerId: 92, customerAccount: 'TEST', isCredit: false,
    invoiceTime: new Date('2026-11-30T15:52:00Z'), total: 117.5, taxAmount: 17.5 };
  const transaction = { Id: '120', SyncToken: '0', DocNumber: '9012', TxnDate: '2026-11-30', CustomerRef: { value: '331' },
    CurrencyRef: { value: 'BBD' }, TotalAmt: 117.5, TxnTaxDetail: { TotalTax: 17.5 } };
  const row = { resource: 'Invoice', transaction };
  const check = (rows = [row]) => existingLinkEvidence(source, rows, '331', 'BBD', 'Invoice');
  assert.equal(check().eligible, true);
  for (const rows of [[], [row, row], [row, { ...row, resource: 'CreditMemo' }], ...[
    { TotalAmt: -117.5 }, { TotalAmt: 117.49 }, { CurrencyRef: { value: 'USD' } }, { TxnDate: '2026-12-01' },
    { CustomerRef: { value: '999' } }, { TxnTaxDetail: null }, { TxnTaxDetail: { TotalTax: -17.5 } },
  ].map((change) => [{ ...row, transaction: { ...transaction, ...change } }])]) assert.equal(check(rows).eligible, false);
});

test('scheduled sync skips a confirmed existing invoice before any posting work', async () => {
  const { syncOne } = require('../lib/qbo-invoice-sync');
  const pool = { request() { return { input() { return this; }, async query(sql) {
    assert.match(sql, /SELECT TOP 1/);
    return { recordset: [{ status: 'reconciled_existing', qbo_transaction_type: 'Invoice', qbo_transaction_id: '120',
      reconciliation_json: JSON.stringify({kind: 'historical_invoice_link'}) }] };
  } }; } };
  const result = await syncOne(pool, { environment: 'production', realmId: 'test' },
    { customersBySourceAccount: new Map(), items: new Map() }, { sourceInvoiceId: 9012 }, { dryRun: false });
  assert.equal(result.status, 'skipped');
});
