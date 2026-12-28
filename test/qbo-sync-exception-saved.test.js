'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { syncOne } = require('../lib/qbo-invoice-sync');

// A scheduled run (dryRun false) with automatic customer creation switched off.
async function run(t, ledgerRow) {
  const prior = process.env.OPTILENS_CUSTOMER_SYNC_ENABLED;
  delete process.env.OPTILENS_CUSTOMER_SYNC_ENABLED;
  t.after(() => { if (prior !== undefined) process.env.OPTILENS_CUSTOMER_SYNC_ENABLED = prior; });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('QuickBooks must not be called.'); });
  const writes = [];
  const pool = { request() {
    const inputs = {};
    return {
      input(name, ...rest) { inputs[name] = rest[rest.length - 1]; return this; },
      async query(text) {
        if (/MERGE qbo\.invoice_sync_ledger/.test(text)) { writes.push({ ...inputs }); return { recordset: [] }; }
        return { recordset: ledgerRow ? [ledgerRow] : [] };
      }
    };
  } };
  const invoice = { sourceInvoiceId: '7001', customerAccount: 'NEWCO', customerName: 'New Customer', itemName: 'Rx Orders - Export', total: 156, taxAmount: 0, invoiceTime: '2026-12-24', dueDate: '2027-01-23' };
  const outcome = await syncOne(pool, { realmId: 'exception-fixture', environment: 'production' },
    { customersBySourceAccount: new Map(), items: new Map() }, invoice, { dryRun: false });
  assert.equal(fetchMock.mock.callCount(), 0);
  return { outcome, writes };
}

test('a scheduled run saves an unmapped customer as an exception', async (t) => {
  const { outcome, writes } = await run(t, null);
  assert.equal(outcome.status, 'exception');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].status, 'exception');
  assert.match(writes[0].error, /customer mapping for Innovations account 'NEWCO'/);
});

test('a scheduled run does not mark an invoice already in QuickBooks as an exception', async (t) => {
  const { outcome, writes } = await run(t, { status: 'synced', qbo_transaction_id: '55', payload_hash: 'x' });
  assert.equal(outcome.status, 'exception');
  assert.equal(writes.length, 0);
});