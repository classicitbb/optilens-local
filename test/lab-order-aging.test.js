const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AGING_SQL, runLabOrderAging } = require('../lib/lab-order-aging');
const env = {
  OPTILENS_LAB_ORDER_AGING_MODE: 'preview',
  OPTILENS_LAB_ORDER_AGING_URL: 'https://example.test/functions/v1/lab-order-aging',
  LAB_ORDER_AGING_SECRET: 'fixture-key',
};
const makePool = (rows) => async () => ({
  request: () => ({ query: async (query) => {
    assert.equal(query, AGING_SQL);
    return { recordset: rows };
  } }),
});

test('defaults off without reading Innovations or calling the receiver', async () => {
  assert.deepEqual(await runLabOrderAging({ env: {}, getPool: assert.fail, fetchImpl: assert.fail }), { skipped: true });
});

test('uses the live WIP lifecycle, not staging, and counts from received time', () => {
  assert.match(AGING_SQL, /ReceivedTime.*<= @cutoff/);
  assert.match(AGING_SQL, /DATEADD\(hour, -360/);
  assert.match(AGING_SQL, /ShippedTime IS NULL/);
  assert.match(AGING_SQL, /s\.Cancellation = 1/);
  assert.doesNotMatch(AGING_SQL, /staging|CurrentStatusDate|PatientID|CustomerAccount/i);
});

test('preview batches 501 rows without forwarding customer or patient data', async () => {
  const rows = Array.from({ length: 501 }, (_, i) => ({
    order_id: i + 1, received_at: '2026-11-15T22:45:00.000Z',
    CustomerAccount: 'not sent', PatientID: 'not sent',
  }));
  const lengths = [];
  const result = await runLabOrderAging({
    env, getPool: makePool(rows), fetchImpl: async (url, init) => {
      assert.equal(url.href, env.OPTILENS_LAB_ORDER_AGING_URL);
      assert.equal(init.redirect, 'error');
      const payload = JSON.parse(init.body);
      assert.equal(payload.dry_run, true);
      lengths.push(payload.orders.length);
      assert.deepEqual(Object.keys(payload.orders[0]), ['order_id', 'received_at']);
      return Response.json({ ok: true, dry_run: true, counts: { team_ready: true, warning: 0, due_without_ticket: payload.orders.length, created: 0 } });
    },
  });
  assert.deepEqual(lengths, [500, 1]);
  assert.deepEqual(result, { dryRun: true, teamReady: true, examined: 501, warning: 0, due_without_ticket: 501, created: 0 });
});

test('an apply call with no candidates still checks the live receiver gate', async () => {
  await assert.rejects(runLabOrderAging({
    env: { ...env, OPTILENS_LAB_ORDER_AGING_MODE: 'apply' },
    getPool: makePool([]),
    fetchImpl: async (_, init) => {
      assert.deepEqual(JSON.parse(init.body), { dry_run: false, orders: [] });
      return new Response('disabled', { status: 409 });
    },
  }), /HTTP 409/);
});

test('an invalid row never reaches the receiver', async () => {
  await assert.rejects(runLabOrderAging({
    env, getPool: makePool([{ order_id: 0, received_at: '2026-11-15T22:45:00.000Z' }]), fetchImpl: assert.fail,
  }), /Invalid Innovations/);
});

test('preview exposes an unready Lab team without treating it as live activation', async () => {
  const result = await runLabOrderAging({
    env, getPool: makePool([]), fetchImpl: async () =>
      Response.json({ ok: true, dry_run: true, counts: { team_ready: false, warning: 0, due_without_ticket: 0, created: 0 } }),
  });
  assert.equal(result.teamReady, false);
  assert.equal(result.created, 0);
});
