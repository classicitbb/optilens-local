const test = require('node:test');
const assert = require('node:assert/strict');
const { createPaymentService, reviewWindow, readPages } = require('../lib/qbo-payment-service');
const { createPaymentRoutes } = require('../lib/qbo-payment-routes');
test('review windows reject invalid dates and unbounded requests', () => {
  for (const options of [{ from: '2026-02-30' }, { from: '9999-99-99' }, { limit: '101' }, { limit: '-1' }, { from: '2026-11-19', to: '2026-11-18' }, { from: '2020-01-01', to: '2026-11-19' }]) assert.throws(() => reviewWindow(options), { statusCode: 400 });
});
test('pagination records incomplete evidence at cap', async () => {
  let calls = 0;
  const result = await readPages({ query: async () => { calls++; return { Payment: Array(1000).fill({ Id: 'x' }) }; } }, 'Payment');
  assert.equal(calls, 10); assert.equal(result.complete, false);
});
test('read service uses only source projections, company read, mappings and QBO SELECT queries', async () => {
  const statements = [];
  const sourceRow = { id: 42, date: '2026-11-19', account: 'TEST', customer: 'Synthetic', amount: '100.0000', discount: '0.0000', allowance: '0.0000', methodCode: 2 };
  const sourcePool = { request: () => ({ input() { return this; }, async query(query) {
    statements.push(query); return { recordsets: [[sourceRow], [{ paymentId: 42, invoiceNumber: 1001, amount: '100.0000' }]] };
  } }) };
  const appPool = { request: () => ({ input(name, realm) { assert.equal(realm, 'company-test'); return this; }, async query(q) { statements.push(q); return { recordset: [{ source_account: 'TEST', qbo_customer_id: '9' }] }; } }) };
  const qbo = { environment: 'sandbox', realmId: 'company-test', async query(q) {
    statements.push(q);
    return q.includes('FROM Invoice') ? { Invoice: [{ Id: '11', DocNumber: '1001', CustomerRef: { value: '9' }, Balance: 100 }] } : {};
  } };
  const service = createPaymentService({ getSourcePool: async () => sourcePool, getAppPool: async () => appPool, openQboReadConnection: async () => qbo });
  const result = await service.review({ from: '2026-11-19', to: '2026-11-19' });
  assert.equal(result.rows[0].status, 'ready'); assert.equal(result.readOnly, true);
  assert.ok(statements.some((q) => q.includes('FROM CompanyInfo')));
  assert.ok(statements.some((q) => q.includes("DocNumber IN ('1001')")));
  assert.ok(statements.every((q) => !/\b(?:UPDATE|DELETE|INSERT|MERGE)\b/i.test(q)));
  assert.ok(!statements[0].includes('CardExpiry')); assert.ok(!statements[0].includes('p.AccountNumber'));
});
test('invoice lookups are grouped, and every invoice number is asked for once', async () => {
  const links = Array.from({ length: 680 }, (_, index) => ({ paymentId: 42, invoiceNumber: 2000 + index, amount: '1.0000' }));
  const sourceRow = { id: 42, date: '2026-11-19', account: 'TEST', customer: 'Synthetic', amount: '680.0000', discount: '0.0000', allowance: '0.0000', methodCode: 2 };
  const sourcePool = { request: () => ({ input() { return this; }, async query() { return { recordsets: [[sourceRow], links] }; } }) };
  const appPool = { request: () => ({ input() { return this; }, async query() { return { recordset: [] }; } }) };
  const lookups = [];
  const qbo = { environment: 'sandbox', realmId: 'company-test', async query(q) { if (q.includes('FROM Invoice')) lookups.push(q); return {}; } };
  const service = createPaymentService({ getSourcePool: async () => sourcePool, getAppPool: async () => appPool, openQboReadConnection: async () => qbo });
  const result = await service.review({ from: '2026-11-19', to: '2026-11-19' });
  assert.equal(lookups.length, 7);
  assert.equal(new Set(lookups.join().match(/'\d+'/g)).size, 680);
  assert.equal(result.environment, 'sandbox');
});
test('payments route requires read permission and rejects all writes', async () => {
  let reads = 0, permission;
  const route = createPaymentRoutes({ loadReview: async () => { reads++; return { readOnly: true }; } });
  const invoke = (method, requirePermission = async (_, p) => { permission = p; }) => route({ req: { method }, res: {}, url: new URL('http://test/api/automation/qbo-payments/review'), requirePermission, handleApi: async (_, fn) => fn() });
  assert.equal(await invoke('GET'), true); assert.equal(permission, 'automation.read');
  await assert.rejects(invoke('POST'), { statusCode: 405 });
  await assert.rejects(invoke('GET', async () => { throw Object.assign(new Error('Forbidden'), { statusCode: 403 }); }), { statusCode: 403 });
  assert.equal(reads, 1);
});
test('route sanitizes connector failures without exposing private details', async () => {
  const route = createPaymentRoutes({ loadReview: async () => { throw new Error('private connection details'); } });
  await assert.rejects(route({ req: { method: 'GET' }, res: {}, url: new URL('http://test/api/automation/qbo-payments/review'), requirePermission: async () => {}, handleApi: async (_, fn) => fn() }), (error) => error.statusCode === 503 && !error.message.includes('private connection details'));
});

test('recording and matching never grants posting, and unknown actions are refused before any work', async () => {
  const id = '11111111-2222-3333-4444-555555555555', calls = [];
  const service = new Proxy({}, { get: (_, name) => async () => { calls.push(name); return {}; } });
  const route = createPaymentRoutes({ getService: () => service });
  const invoke = (path, granted, method = 'POST') => route({ req: { method }, res: {}, url: new URL(`http://test/api/automation/qbo-payments${path}`), readJsonBody: async () => ({}), handleApi: async (_, fn) => fn(),
    requirePermission: async (_, permission) => { if (!granted.includes(permission)) throw Object.assign(new Error('Forbidden'), { statusCode: 403 }); return { userId: id }; } });
  const clerk = ['payments.read', 'payments.capture'], manager = ['automation.read', 'automation.manage'];
  for (const action of ['post', 'retry', 'link', 'withdraw']) { await assert.rejects(invoke(`/receipts/${id}/${action}`, clerk), { statusCode: 403 }); await invoke(`/receipts/${id}/${action}`, manager); }
  await assert.rejects(invoke('/innovations/7/quickbooks', clerk), { statusCode: 403 });
  await assert.rejects(invoke('/reconciliation', clerk, 'GET'), { statusCode: 403 });
  assert.deepEqual(calls, ['post', 'retry', 'link', 'withdraw']);
  for (const action of ['customer', 'allocations', 'cancel', 'check']) { await assert.rejects(invoke(`/receipts/${id}/${action}`, manager), { statusCode: 403 }); await invoke(`/receipts/${id}/${action}`, clerk); }
  await assert.rejects(invoke(`/receipts/${id}/constructor`, [...clerk, ...manager]), { statusCode: 404 });
  await assert.rejects(invoke('/receipts', ['payments.read']), { statusCode: 403 });
  await assert.rejects(invoke('/queue', [], 'GET'), { statusCode: 403 });
});
