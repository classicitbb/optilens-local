'use strict';

// Staged payments in the private app database. Every change is versioned, locked per receipt and
// written together with its history row and audit event.
const sql = require('mssql');
const { canMove, dollars, fail, receiptNumber } = require('./payments-model');
const { cents } = require('./qbo-payment-review');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = {
  customerId: ['customer_id', sql.Int], customerAccount: ['customer_account', sql.NVarChar(60)], customerName: ['customer_name', sql.NVarChar(200)],
  unappliedAmount: ['unapplied_amount', sql.Decimal(12, 2)], unappliedReason: ['unapplied_reason', sql.NVarChar(300)],
  postRequestId: ['post_request_id', sql.Char(40)], postAttempts: ['post_attempts', sql.Int], approvedBy: ['approved_by', sql.UniqueIdentifier], approvedAt: ['approved_at', sql.DateTime2(0)],
  innovationsPaymentId: ['innovations_payment_id', sql.NVarChar(40)], innovationsVerifiedAt: ['innovations_verified_at', sql.DateTime2(0)],
  qboPaymentId: ['qbo_payment_id', sql.NVarChar(80)], qboDepositId: ['qbo_deposit_id', sql.NVarChar(80)], qboSyncedAt: ['qbo_synced_at', sql.DateTime2(0)],
  problemCode: ['problem_code', sql.NVarChar(60)], problemDetail: ['problem_detail', sql.NVarChar(1000)]
};
const SELECT = `SELECT receipt_id AS receiptId, receipt_no AS receiptNo, capture_hash AS captureHash, state, version, customer_id AS customerId, customer_account AS customerAccount,
  customer_name AS customerName, payer_name AS payerName, payer_contact AS payerContact, is_new_customer AS isNewCustomer, CONVERT(varchar(20), amount) AS amount, currency,
  CONVERT(char(10), payment_date, 23) AS paymentDate, method_code AS methodCode, reference, note, CONVERT(varchar(20), processor_fee) AS processorFee, invoice_hint AS invoiceHint,
  CONVERT(varchar(20), unapplied_amount) AS unappliedAmount, unapplied_reason AS unappliedReason, post_request_id AS postRequestId, post_attempts AS postAttempts, approved_by AS approvedBy,
  approved_at AS approvedAt, innovations_payment_id AS innovationsPaymentId, innovations_verified_at AS innovationsVerifiedAt, qbo_payment_id AS qboPaymentId, qbo_deposit_id AS qboDepositId,
  qbo_synced_at AS qboSyncedAt, problem_code AS problemCode, problem_detail AS problemDetail, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt FROM payments.receipts`;

function createPaymentsStore(getPool) {
  async function transaction(work) {
    const tx = (await getPool()).transaction();
    await tx.begin();
    try { const result = await work(tx); await tx.commit(); return result; }
    catch (error) { await tx.rollback().catch(() => {}); throw error; }
  }
  async function lock(tx, name) {
    const { recordset } = await tx.request().input('resource', sql.NVarChar(255), `payments:${name}`)
      .query(`DECLARE @r int; EXEC @r = sp_getapplock @Resource = @resource, @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = 5000; SELECT @r AS result;`);
    if (recordset[0].result < 0) throw fail('Someone else is changing this payment. Try again in a moment.', 409);
  }
  async function load(connection, receiptId) {
    if (!GUID.test(String(receiptId || ''))) throw fail('Payment not found.', 404);
    const { recordset } = await connection.request().input('id', sql.UniqueIdentifier, receiptId).query(`${SELECT} WHERE receipt_id = @id`);
    if (!recordset[0]) throw fail('Payment not found.', 404);
    const lines = await connection.request().input('id', sql.UniqueIdentifier, receiptId)
      .query(`SELECT invoice_id AS invoiceId, CONVERT(varchar(20), amount) AS amount, CONVERT(varchar(20), amount_due_when_matched) AS amountDue FROM payments.allocations WHERE receipt_id = @id ORDER BY invoice_id`);
    return { ...recordset[0], number: receiptNumber(recordset[0].receiptNo), allocations: lines.recordset };
  }
  async function record(tx, receipt, { event, from, to, actor, detail }) {
    const json = detail == null ? null : JSON.stringify(detail);
    await tx.request().input('id', sql.UniqueIdentifier, receipt.receiptId).input('version', sql.Int, receipt.version).input('event', sql.NVarChar(60), event)
      .input('from', sql.NVarChar(30), from).input('to', sql.NVarChar(30), to).input('actor', sql.UniqueIdentifier, actor).input('detail', sql.NVarChar(sql.MAX), json)
      .input('auditEvent', sql.NVarChar(120), `payments.${event}`).input('entity', sql.NVarChar(160), String(receipt.receiptId))
      .input('audit', sql.NVarChar(sql.MAX), JSON.stringify({ number: receiptNumber(receipt.receiptNo), version: receipt.version, from, to, ...(detail || {}) })).query(`
        INSERT INTO payments.receipt_events (receipt_id, version, event_type, from_state, to_state, actor_user_id, detail_json) VALUES (@id, @version, @event, @from, @to, @actor, @detail);
        INSERT INTO core.audit_events (module_code, actor_user_id, event_type, entity_type, entity_id, event_data) VALUES (N'automation', @actor, @auditEvent, N'Payment', @entity, @audit);`);
  }

  return {
    async create(capture, customer, actor) {
      return transaction(async (tx) => {
        await lock(tx, `capture:${capture.captureKey}`);
        const existing = (await tx.request().input('key', sql.NVarChar(80), capture.captureKey).query(`SELECT receipt_id AS id, capture_hash AS hash FROM payments.receipts WHERE capture_key = @key`)).recordset[0];
        if (existing) {
          if (existing.hash !== capture.captureHash) throw fail('This form was already submitted with different details. Open the recorded payment, or start a new one.', 409);
          return { receipt: await load(tx, existing.id), created: false };
        }
        const state = customer ? 'awaiting_match' : 'captured';
        const { recordset } = await tx.request().input('key', sql.NVarChar(80), capture.captureKey).input('hash', sql.Char(64), capture.captureHash).input('state', sql.NVarChar(30), state)
          .input('customer', sql.Int, customer?.customerId ?? null).input('account', sql.NVarChar(60), customer?.account ?? null).input('name', sql.NVarChar(200), customer?.name ?? null)
          .input('payer', sql.NVarChar(160), capture.payerName).input('contact', sql.NVarChar(200), capture.payerContact).input('isNew', sql.Bit, capture.isNewCustomer)
          .input('amount', sql.Decimal(12, 2), capture.amount).input('currency', sql.Char(3), capture.currency).input('date', sql.VarChar(10), capture.paymentDate).input('method', sql.TinyInt, capture.methodCode)
          .input('reference', sql.NVarChar(36), capture.reference).input('note', sql.NVarChar(500), capture.note).input('fee', sql.Decimal(12, 2), capture.processorFee).input('hint', sql.NVarChar(200), capture.invoiceHint)
          .input('actor', sql.UniqueIdentifier, actor).query(`
            INSERT INTO payments.receipts (capture_key, capture_hash, state, customer_id, customer_account, customer_name, payer_name, payer_contact, is_new_customer, amount, currency, payment_date, method_code, reference, note, processor_fee, invoice_hint, created_by)
            OUTPUT inserted.receipt_id AS id
            VALUES (@key, @hash, @state, @customer, @account, @name, @payer, @contact, @isNew, @amount, @currency, CONVERT(date, @date), @method, @reference, @note, @fee, @hint, @actor);`);
        const receipt = await load(tx, recordset[0].id);
        await record(tx, receipt, { event: 'captured', from: null, to: state, actor, detail: { amount: receipt.amount, currency: receipt.currency, method: receipt.methodCode, receivedConfirmed: true } });
        return { receipt, created: true };
      });
    },
    async get(receiptId) {
      const pool = await getPool();
      const receipt = await load(pool, receiptId);
      const { recordset } = await pool.request().input('id', sql.UniqueIdentifier, receiptId).query(`
        SELECT e.event_type AS event, e.from_state AS fromState, e.to_state AS toState, e.detail_json AS detail, e.created_at AS at, u.display_name AS actor
        FROM payments.receipt_events e LEFT JOIN core.users u ON u.user_id = e.actor_user_id WHERE e.receipt_id = @id ORDER BY e.event_id`);
      return { ...receipt, history: recordset.map((row) => ({ ...row, detail: row.detail ? JSON.parse(row.detail) : null })) };
    },
    // Open work always shows; finished payments show for the period asked for.
    async list({ from, limit = 500 }) {
      const { recordset } = await (await getPool()).request().input('from', sql.VarChar(10), from).input('take', sql.Int, limit).query(`
        SELECT TOP (@take) r.*, CONVERT(varchar(20), COALESCE((SELECT SUM(a.amount) FROM payments.allocations a WHERE a.receipt_id = r.receiptId), 0)) AS allocatedAmount
        FROM (${SELECT}) r WHERE r.state NOT IN (N'synced_quickbooks', N'cancelled') OR r.paymentDate >= @from
        ORDER BY CASE WHEN r.state IN (N'synced_quickbooks', N'cancelled') THEN 1 ELSE 0 END, r.paymentDate DESC, r.receiptNo DESC`);
      return recordset.map((row) => ({ ...row, number: receiptNumber(row.receiptNo) }));
    },
    async linkedTo(innovationsPaymentIds) {
      if (!innovationsPaymentIds.length) return new Map();
      const { recordset } = await (await getPool()).request().input('ids', sql.NVarChar(sql.MAX), JSON.stringify(innovationsPaymentIds.map(String)))
        .query(`SELECT innovations_payment_id AS id, receipt_id AS receiptId, receipt_no AS receiptNo FROM payments.receipts WHERE innovations_payment_id IN (SELECT value FROM OPENJSON(@ids))`);
      return new Map(recordset.map((row) => [String(row.id), { receiptId: row.receiptId, number: receiptNumber(row.receiptNo) }]));
    },
    // Amounts other staged payments already claim on each invoice but Innovations does not show yet.
    async reserved(customerId, excludeReceiptId, connection = null) {
      const { recordset } = await (connection || await getPool()).request().input('customer', sql.Int, customerId).input('exclude', sql.UniqueIdentifier, excludeReceiptId || null).query(`
        SELECT a.invoice_id AS invoiceId, CONVERT(varchar(20), SUM(a.amount)) AS amount FROM payments.allocations a JOIN payments.receipts r ON r.receipt_id = a.receipt_id
        WHERE r.customer_id = @customer AND (@exclude IS NULL OR r.receipt_id <> @exclude) AND r.innovations_payment_id IS NULL
          AND r.state IN (N'awaiting_match', N'ready_for_review', N'posting_innovations', N'exception') GROUP BY a.invoice_id`);
      return new Map(recordset.map((row) => [row.invoiceId, row.amount]));
    },
    // work(receipt, tx) returns { to, event, set, allocations, detail }, or null to leave it unchanged.
    async change(receiptId, { version, actor, customerLock = null }, work) {
      if (!GUID.test(String(actor || ''))) throw fail('An authenticated app user is required.', 401);
      return transaction(async (tx) => {
        await lock(tx, `receipt:${String(receiptId).toLowerCase()}`);
        if (customerLock) await lock(tx, `customer:${customerLock}`);
        const receipt = await load(tx, receiptId);
        if (version !== undefined && Number(version) !== receipt.version) throw fail('This payment changed since you opened it. Refresh and check it again.', 409);
        const next = await work(receipt, tx);
        if (!next) return receipt;
        if (!canMove(receipt.state, next.to)) throw fail(`A payment that is ${receipt.state.replaceAll('_', ' ')} cannot be changed this way.`, 409);
        const request = tx.request().input('id', sql.UniqueIdentifier, receiptId).input('state', sql.NVarChar(30), next.to);
        const sets = ['state = @state', 'version = version + 1', 'updated_at = SYSUTCDATETIME()'];
        for (const [key, value] of Object.entries(next.set || {})) {
          const [column, type] = COLUMNS[key];
          request.input(key, type, value);
          sets.push(`${column} = @${key}`);
        }
        await request.query(`UPDATE payments.receipts SET ${sets.join(', ')} WHERE receipt_id = @id`);
        if (next.allocations) {
          await tx.request().input('id', sql.UniqueIdentifier, receiptId).input('lines', sql.NVarChar(sql.MAX), JSON.stringify(next.allocations)).query(`
            DELETE FROM payments.allocations WHERE receipt_id = @id;
            INSERT INTO payments.allocations (receipt_id, invoice_id, amount, amount_due_when_matched)
            SELECT @id, invoiceId, amount, amountDue FROM OPENJSON(@lines) WITH (invoiceId int, amount decimal(12,2), amountDue decimal(12,2));`);
        }
        const updated = await load(tx, receiptId);
        await record(tx, updated, { event: next.event, from: receipt.state, to: next.to, actor, detail: next.detail });
        return updated;
      });
    }
  };
}

// Adds what is still free to pay on each invoice after other staged payments.
function withAvailable(invoices, reserved) {
  return invoices.map((invoice) => {
    const held = cents(reserved.get(invoice.invoiceId) || '0');
    return { ...invoice, reserved: dollars(held), available: dollars(Math.max(0, cents(invoice.amountDue) - held)) };
  });
}

module.exports = { createPaymentsStore, withAvailable };
