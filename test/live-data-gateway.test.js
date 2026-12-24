const test = require('node:test');
const assert = require('node:assert/strict');
const {
  dispatch, normalizeRequest, positiveInteger, dateOnly, OPERATIONS, statementPayload, statementLinePayload, orderPayload, CUSTOMER_ORDER_STATUS_QUERY,
} = require('../lib/live-data-gateway');

test('gateway exposes only approved reads', () => {
  assert.deepEqual(OPERATIONS, ['innovations.customer_account', 'innovations.customer_statement', 'innovations.customer_invoice', 'innovations.customer_orders', 'optilens.customer_deliveries', 'innovations.all_orders', 'innovations.staff_invoice_by_number', 'optilens.all_deliveries']);
});

test('order payload exposes the portal order-list fields needed for a customer to find an order', () => {
  assert.deepEqual(orderPayload({
    order_id: 9,
    invoice_id: 53,
    amount: '125.50',
    account_number: 'RETAIL',
    order_type_name: 'Rx',
    received_at: '2026-07-11T10:00:00Z',
    promise_date: '2026-07-15T16:00:00Z',
    status_name: 'In progress',
    rx_number: 'RX-99',
    patient: 'PATIENT ONE',
  }), {
    order_id: 9,
    invoice_id: 53,
    amount: 125.5,
    rx_number: 'RX-99',
    patient: 'PATIENT ONE',
    received_at: '2026-07-11T10:00:00Z',
    promise_date: '2026-07-15T16:00:00Z',
    status_name: 'In progress',
  });
});

test('invoice detail is an approved, strictly validated customer-scoped operation', () => {
  const request = normalizeRequest({
    operation: 'innovations.customer_invoice',
    target: { account_number: 'CV-42' },
    arguments: { invoice_id: '53054' },
  });
  assert.equal(request.args.invoice_id, '53054');
  assert.throws(
    () => normalizeRequest({ operation: 'innovations.customer_invoice', target: { account_number: 'CV-42' }, arguments: { invoice_id: 'not-an-id' } }),
    /invoice_id must be a positive integer/i,
  );
});

test('order query is limited to active WIP and valid shipments made today', () => {
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /INNER JOIN dbo\.GenStatus/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /b\.Active = 1/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /a\.OrderType IN \(1, 3\)/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /a\.PromisedTime AS promise_date/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /b\.PromisedTime AS promise_date/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /a\.ShipDate = CAST\(SYSDATETIME\(\) AS date\)/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /Terminating = 1/);
  assert.doesNotMatch(CUSTOMER_ORDER_STATUS_QUERY, /dbo\.Now\(\)/);
});

test('Bill To lookups are explicit and cannot broaden a branch account lookup', () => {
  const request = normalizeRequest({
    operation: 'innovations.customer_orders',
    target: { account_number: ' ANK ', order_lookup: 'bill_to' },
  });
  assert.equal(request.target.accountNumber, 'ANK');
  assert.equal(request.target.orderLookup, 'bill_to');
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /bill_to_a\.CustomerID = a\.BillToID/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /bill_to_b\.CustomerID = b\.BillToID/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /bill_to_a\.AccountNumber = @account_number/);
  assert.match(CUSTOMER_ORDER_STATUS_QUERY, /bill_to_b\.AccountNumber = @account_number/);
});

test('order status requires the mapped LMS account', async () => {
  await assert.rejects(
    dispatch({ operation: 'innovations.customer_orders', target: { innovations_customer_id: 42 } }),
    (error) => error.code === 'account_number_missing',
  );
});

test('posted statement totals and line presentation retain all portal fields', () => {
  const statement = statementPayload({ id: 4250, discount: '12.50', allowance: '7.50', opening_balance: '680.04' });
  assert.equal(statement.discounts_allowance, 20);
  assert.equal(statement.opening_balance, '680.04');

  assert.deepEqual(statementLinePayload({
    id: 1, statement_id: 4250, order_type_name: 'Rx', post_date: '2026-06-30', invoice_id: 53054,
    order_id: 98196, patient: 'HUNTE DIANE', payment_method: 'Credit Card', reference: '322056', amount: '750.00',
  }), {
    id: 1, statement_id: 4250, order_type_name: 'Rx', post_date: '2026-06-30', invoice_id: 53054,
    order_id: 98196, patient: 'HUNTE DIANE', payment_method: 'Credit Card', reference: '322056', amount: 750,
  });
});

test('customer mapping is mandatory and normalized', () => {
  const request = normalizeRequest({ operation: 'innovations.customer_account', target: { innovations_customer_id: '42', account_number: ' CV-42 ' } });
  assert.equal(request.target.innovationsCustomerId, 42);
  assert.equal(request.target.accountNumber, 'CV-42');
  assert.throws(() => normalizeRequest({ operation: 'innovations.customer_account', target: {} }), /no customer mapping/i);
});

test('identifiers and dates reject malformed input', () => {
  assert.equal(positiveInteger('7'), 7);
  assert.equal(positiveInteger('../1'), null);
  assert.equal(dateOnly('2026-07-10'), '2026-07-10');
  assert.equal(dateOnly('2026-07-10; DROP TABLE x'), null);
});
