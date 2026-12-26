'use strict';
const sql = require('mssql');
const model = require('./qbo-payment-proposal');

// Callers must supply freshly read server-side evidence and an authenticated actor.
// This module records progress only; lib/qbo-payment-poster.js performs the QuickBooks steps.
function createLedger(pool) {
  async function locked(key, actor, work) {
    key = model.identity(key);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor || '')) throw new Error('An authenticated app user is required.');
    const tx = pool.transaction();
    await tx.begin();
    const request = () => tx.request().input('environment', sql.NVarChar(12), key.environment)
      .input('realm', sql.NVarChar(80), key.realmId).input('source', sql.NVarChar(40), key.sourcePaymentId);
    try {
      const lock = await tx.request().input('resource', sql.NVarChar(255), `qbo.payment:${model.hash(key)}`).query(`DECLARE @r int; EXEC @r=sp_getapplock @Resource=@resource,@LockMode=N'Exclusive',@LockOwner=N'Transaction',@LockTimeout=5000; SELECT @r AS result;`);
      if (lock.recordset[0].result < 0) throw Object.assign(new Error('Receipt ledger is busy. Retry later.'), { statusCode: 409 });
      const result = await work(request, tx);
      await tx.commit();
      return result;
    } catch (error) { await tx.rollback().catch(() => {}); throw error; }
  }
  const select = `SELECT l.*,v.snapshot_hash,v.snapshot_json FROM qbo.payment_ledger l LEFT JOIN qbo.payment_proposal_versions v ON v.ledger_id=l.ledger_id AND v.version=l.current_version WHERE l.environment=@environment AND l.realm_id=@realm AND l.source_payment_id=@source`;
  async function audit(tx, actor, event, id, detail) {
    await tx.request().input('actor', sql.UniqueIdentifier, actor).input('event', sql.NVarChar(120), event)
      .input('id', sql.NVarChar(160), id).input('detail', sql.NVarChar(sql.MAX), JSON.stringify(detail)).query(`
      INSERT INTO core.audit_events(module_code,actor_user_id,event_type,entity_type,entity_id,event_data)
      VALUES(N'automation',@actor,@event,N'QboPaymentLedger',@id,@detail)`);
  }
  const columns = { payment: ['payment_state', 'payment_id', 'payment_attempts', 'payment_pending'], deposit: ['deposit_state', 'deposit_id', 'deposit_attempts', 'deposit_pending'] };
  return {
    async load(key) {
      key = model.identity(key);
      return (await pool.request().input('environment', sql.NVarChar(12), key.environment).input('realm', sql.NVarChar(80), key.realmId).input('source', sql.NVarChar(40), key.sourcePaymentId).query(select)).recordset[0] || null;
    },
    async states(environment, sourceIds) {
      if (!sourceIds.length) return new Map();
      const { recordset } = await pool.request().input('environment', sql.NVarChar(12), environment).input('ids', sql.NVarChar(sql.MAX), JSON.stringify(sourceIds.map(String)))
        .query(`SELECT source_payment_id AS id, state, payment_id AS paymentId, deposit_id AS depositId, last_error AS error FROM qbo.payment_ledger WHERE environment=@environment AND source_payment_id IN (SELECT value FROM OPENJSON(@ids))`);
      return new Map(recordset.map((row) => [String(row.id), row]));
    },
    // Exactly one caller may attempt a step. An abandoned claim can be taken over after ten minutes;
    // the QuickBooks request identity stays the same, so a late first attempt cannot create a second entry.
    async claim(key, step, actorUserId) {
      const [state, , attempts, pending] = columns[step];
      return locked(key, actorUserId, async (request, tx) => {
        const { recordset } = await request().query(`UPDATE qbo.payment_ledger SET ${state}=N'in_progress',${attempts}=${attempts}+1,state=N'${pending}',claimed_at=SYSUTCDATETIME(),last_error=NULL,updated_at=SYSUTCDATETIME()
          OUTPUT inserted.ledger_id AS id, inserted.${attempts} AS attempts
          WHERE environment=@environment AND realm_id=@realm AND source_payment_id=@source AND approved_version=current_version
            AND (${state} IN (N'not_started',N'unknown') OR (${state}=N'in_progress' AND claimed_at < DATEADD(minute,-10,SYSUTCDATETIME())))`);
        if (!recordset[0]) throw Object.assign(new Error('This receipt is already being sent to QuickBooks. Check it again in a moment.'), { statusCode: 409 });
        await audit(tx, actorUserId, `automation.qbo_payment.${step}_started`, recordset[0].id, { attempt: recordset[0].attempts });
      });
    },
    async finishStep(key, step, transactionId, actorUserId) {
      const [state, id] = columns[step];
      return locked(key, actorUserId, async (request, tx) => {
        const { recordset } = await request().input('transaction', sql.NVarChar(80), String(transactionId)).query(`UPDATE qbo.payment_ledger SET ${state}=N'verified',${id}=@transaction,claimed_at=NULL,last_error=NULL,updated_at=SYSUTCDATETIME()
          OUTPUT inserted.ledger_id AS id WHERE environment=@environment AND realm_id=@realm AND source_payment_id=@source`);
        await audit(tx, actorUserId, `automation.qbo_payment.${step}_recorded`, recordset[0].id, { transactionId: String(transactionId) });
      });
    },
    // rejected: QuickBooks refused, so nothing was created. Otherwise the outcome is unknown until reconciled.
    async failStep(key, step, { rejected, message }, actorUserId) {
      const [state] = columns[step];
      return locked(key, actorUserId, async (request, tx) => {
        const { recordset } = await request().input('error', sql.NVarChar(1000), String(message || '').slice(0, 1000)).input('next', sql.NVarChar(30), rejected ? 'not_started' : 'unknown')
          .query(`UPDATE qbo.payment_ledger SET ${state}=@next,state=N'exception',claimed_at=NULL,last_error=@error,updated_at=SYSUTCDATETIME() OUTPUT inserted.ledger_id AS id WHERE environment=@environment AND realm_id=@realm AND source_payment_id=@source`);
        await audit(tx, actorUserId, `automation.qbo_payment.${step}_${rejected ? 'rejected' : 'outcome_unknown'}`, recordset[0].id, { message });
      });
    },
    // The payment and its deposit were read back from QuickBooks and agree with the Innovations receipt.
    async recordMatched(key, { paymentId, depositId, matchKind }, actorUserId) {
      return locked(key, actorUserId, async (request, tx) => {
        const row = (await request().query(select)).recordset[0];
        if (row?.payment_id && String(row.payment_id) !== String(paymentId)) throw Object.assign(new Error('QuickBooks now shows a different payment for this receipt. Review it before continuing.'), { statusCode: 409 });
        if (row?.state === 'posted' && String(row.deposit_id) === String(depositId)) return { ledgerId: row.ledger_id, changed: false };
        if (!row) await request().query(`INSERT INTO qbo.payment_ledger(environment,realm_id,source_payment_id) VALUES(@environment,@realm,@source)`);
        const { recordset } = await request().input('payment', sql.NVarChar(80), String(paymentId)).input('deposit', sql.NVarChar(80), String(depositId)).input('kind', sql.NVarChar(30), matchKind)
          .query(`UPDATE qbo.payment_ledger SET state=N'posted',payment_state=N'verified',deposit_state=N'verified',payment_id=@payment,deposit_id=@deposit,match_kind=@kind,claimed_at=NULL,last_error=NULL,updated_at=SYSUTCDATETIME()
            OUTPUT inserted.ledger_id AS id WHERE environment=@environment AND realm_id=@realm AND source_payment_id=@source`);
        await audit(tx, actorUserId, 'automation.qbo_payment.verified', recordset[0].id, { paymentId: String(paymentId), depositId: String(depositId), matchKind });
        return { ledgerId: recordset[0].id, changed: true };
      });
    },
    async save(proposal, actorUserId) {
      // Validate immutable content at the repository boundary; callers cannot replace
      // a hash or promote a held proposal by changing its top-level state.
      if (proposal.hash !== model.hash(proposal.content) || String(proposal.content.source.id) !== String(proposal.key.sourcePaymentId)
        || !['review_required','ready_for_approval'].includes(proposal.state)
        || (proposal.state === 'ready_for_approval' && (proposal.content.holds.length || proposal.content.evidence.status !== 'ready' || proposal.content.evidence.reasons.length))) throw new Error('Invalid payment proposal.');
      return locked(proposal.key, actorUserId, async (request, tx) => {
        let row = (await request().query(select)).recordset[0];
        if (row?.snapshot_hash === proposal.hash) return { ledgerId: row.ledger_id, version: row.current_version, state: row.state, changed: false, postingEnabled: false };
        if (!row) {
          await request().query(`INSERT INTO qbo.payment_ledger(environment,realm_id,source_payment_id) VALUES(@environment,@realm,@source)`);
          row = (await request().query(select)).recordset[0];
        }
        const version = row.current_version + 1;
        // Preserve partial destination progress. Changed evidence never resets it.
        const progressed = row.payment_id || row.deposit_id || row.payment_state !== 'not_started' || row.deposit_state !== 'not_started';
        const state = progressed ? 'exception' : proposal.state;
        await request().input('id', sql.UniqueIdentifier, row.ledger_id).input('version', sql.Int, version)
          .input('hash', sql.Char(64), proposal.hash).input('snapshot', sql.NVarChar(sql.MAX), JSON.stringify(proposal.content))
          .input('actor', sql.UniqueIdentifier, actorUserId).input('state', sql.NVarChar(30), state).query(`
          INSERT INTO qbo.payment_proposal_versions(ledger_id,version,snapshot_hash,snapshot_json,actor_user_id) VALUES(@id,@version,@hash,@snapshot,@actor);
          UPDATE qbo.payment_ledger SET current_version=@version,state=@state,approved_version=NULL,approved_by=NULL,approved_at=NULL,updated_at=SYSUTCDATETIME() WHERE ledger_id=@id;`);
        await audit(tx, actorUserId, 'automation.qbo_payment.proposal_saved', row.ledger_id, { version, hash: proposal.hash, state });
        return { ledgerId: row.ledger_id, version, state, changed: true, postingEnabled: false };
      });
    },
    async approve(key, freshProposal, actorUserId, expectedVersion) {
      key = model.identity(key);
      return locked(key, actorUserId, async (request, tx) => {
        const row = (await request().query(select)).recordset[0];
        const next = model.approve(row && { key, version: row.current_version, hash: row.snapshot_hash, state: row.state, paymentId: row.payment_id, depositId: row.deposit_id }, freshProposal, { actorUserId, expectedVersion });
        await request().input('id', sql.UniqueIdentifier, row.ledger_id).input('actor', sql.UniqueIdentifier, actorUserId)
          .input('paymentRequest', sql.NVarChar(40), next.paymentRequestId).input('depositRequest', sql.NVarChar(40), next.depositRequestId).query(`
          UPDATE qbo.payment_ledger SET state=N'approved',approved_version=current_version,approved_by=@actor,approved_at=SYSUTCDATETIME(),payment_request_id=@paymentRequest,deposit_request_id=@depositRequest,updated_at=SYSUTCDATETIME() WHERE ledger_id=@id;`);
        await audit(tx, actorUserId, 'automation.qbo_payment.proposal_approved', row.ledger_id, { version: next.version, hash: next.hash });
        return { ledgerId: row.ledger_id, version: next.version, state: next.state, postingEnabled: false };
      });
    }
  };
}
module.exports = { createLedger };
