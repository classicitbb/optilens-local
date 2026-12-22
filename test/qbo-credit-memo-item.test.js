'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { itemForInvoice, syncOne } = require('../lib/qbo-invoice-sync');
const { holdReasons } = require('../lib/qbo-invoice-review');

const rxLocal = { Id: '1', Name: 'Rx Credit Orders - Local' };
const rxExport = { Id: '2', Name: 'Rx Credit Orders - Export' };
const itemsOf = (...rows) => new Map(rows.map((row) => [row.Name.toLowerCase(), row]));
const creditMemo = (group = 'Local') => ({ itemName: `Credit Memo Orders - ${group}`, isCredit: true });

test('a general credit memo uses the Rx credit item of the same customer group', () => {
  const items = itemsOf(rxLocal, rxExport);
  assert.equal(itemForInvoice(items, creditMemo()), rxLocal);
  assert.equal(itemForInvoice(items, creditMemo('Export')), rxExport);
});

test('an exact item wins and existing Rx credits are unchanged', () => {
  const own = { Id: '3', Name: 'Credit Memo Orders - Local' };
  assert.equal(itemForInvoice(itemsOf(rxLocal, own), creditMemo()), own);
  assert.equal(itemForInvoice(itemsOf(rxLocal), { itemName: 'Rx Credit Orders - Local', isCredit: true }), rxLocal);
});

test('nothing else falls back: other groups, other types, missing group and non-credits stay exceptions', () => {
  const items = itemsOf(rxLocal);
  assert.equal(itemForInvoice(items, creditMemo('Export')), undefined);
  assert.equal(itemForInvoice(items, creditMemo('')), undefined);
  assert.equal(itemForInvoice(items, { itemName: 'Stock Credit Orders - Local', isCredit: true }), undefined);
  assert.equal(itemForInvoice(items, { itemName: 'Debit Memo Orders - Local', isCredit: false }), undefined);
  assert.equal(itemForInvoice(items, { ...creditMemo(), isCredit: false }), undefined);
});

test('the sync builds a positive credit on that item, and a credit is always held for approval', async (t) => {
  const prior = process.env.OPTILENS_CUSTOMER_SYNC_ENABLED;
  delete process.env.OPTILENS_CUSTOMER_SYNC_ENABLED;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ QueryResponse: {} }) }));
  t.after(() => { if (prior !== undefined) process.env.OPTILENS_CUSTOMER_SYNC_ENABLED = prior; });
  const request = { input() { return this; }, async query() { return { recordset: [] }; } };
  const invoice = { ...creditMemo(), sourceInvoiceId: '1', customerAccount: 'AC01', total: -25, taxAmount: 0, invoiceTime: '2026-12-15', dueDate: '2027-01-14' };
  const outcome = await syncOne({ request: () => request }, { realmId: 'credit-memo-fixture', environment: 'sandbox' },
    { customersBySourceAccount: new Map([['AC01', { Id: '9', DisplayName: 'Fixture' }]]), items: itemsOf(rxLocal) }, invoice, { dryRun: true });
  assert.equal(outcome.status, 'preview');
  assert.equal(outcome.payload.Line[0].SalesItemLineDetail.ItemRef.value, '1');
  assert.equal(outcome.payload.Line[0].Amount, 25);
  assert.ok(fetchMock.mock.calls.every(({ arguments: [, options] }) => options.method === 'GET'));
  assert.ok(holdReasons(invoice).includes('Credit note.'));
});
