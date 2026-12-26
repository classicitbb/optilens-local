const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareProposal, approve, hash } = require('../lib/qbo-payment-proposal');
const row = () => ({ id:'42', account:'DEMO', date:'2026-11-19', amount:'100', discount:'0', allowance:'0', methodCode:2,
  status:'ready', reasons:[], qboCustomerId:'9', allocations:[{invoiceNumber:'1001',amount:'60'},{invoiceNumber:'1002',amount:'40'}],
  invoices:[{number:'1001',qboId:'11',applied:60,balance:60},{number:'1002',qboId:'12',applied:40,balance:40}] });
const scope = { environment:'sandbox',realmId:'123' };
const policy = () => ({currency:'BBD',currencyVerified:true,sourceStatusVerified:true,customerId:'9',methodId:'1',
  bankAccountId:'2',undepositedAccountId:'3',cutoverDate:'2026-11-19',manualEntryStopped:true});
const current = (p) => ({key:p.key,version:1,hash:p.hash,state:p.state});
test('a discount needs a confirmed account; an allowance is always held', () => {
  const r={...row(),amount:'99',discount:'1'};
  assert.deepEqual(prepareProposal(r,scope,policy()).content.holds,['Discount account is unconfirmed.']);
  const p=prepareProposal(r,scope,{...policy(),discountAccountId:'22'});
  assert.equal(p.state,'ready_for_approval');assert.equal(p.content.configuration.discountAccountId,'22');
  assert.notEqual(p.hash,prepareProposal(r,scope,{...policy(),discountAccountId:'23'}).hash);
  assert.equal(prepareProposal({...row(),amount:'99',allowance:'1'},scope,{...policy(),discountAccountId:'22'}).state,'review_required');
});
test('missing cutover, manual ownership, currency or mappings hold approval', () => {
  for(const patch of [{cutoverDate:null},{manualEntryStopped:false},{currencyVerified:false},{sourceStatusVerified:false},{customerId:'other'},{bankAccountId:null},{undepositedAccountId:null},{methodId:null}]) {
    assert.equal(prepareProposal(row(),scope,{...policy(),...patch}).state,'review_required');
  }
});
test('unordered evidence produces stable approval identity', () => {
  const r=row(),a=prepareProposal(r,scope,policy());r.allocations.reverse();r.invoices.reverse();
  const b=prepareProposal(r,scope,policy());assert.equal(a.hash,b.hash);
  assert.equal(a.key.sourceSystem,'innovations');assert.equal(a.postingEnabled,false);
});
test('approval binds version, source, company, environment and fresh financial evidence', () => {
  const p=prepareProposal(row(),scope,policy()), c=current(p);
  const options={actorUserId:'actor',expectedVersion:1};
  for(const changed of [prepareProposal({...row(),amount:'101'},scope,policy()),prepareProposal(row(),{...scope,realmId:'124'},policy()),prepareProposal(row(),{...scope,environment:'production'},policy()),prepareProposal(row(),scope,{...policy(),methodId:'2'})]) {
    assert.throws(()=>approve(c,changed,options),{statusCode:409});
  }
  assert.throws(()=>approve(c,p,{...options,expectedVersion:2}),{statusCode:409});
  const next=approve(c,p,options);assert.equal(next.state,'approved');assert.equal(next.approvedVersion,1);assert.equal(next.postingEnabled,false);
});
test('historical matches never authorize another payment', () => {
  const p=prepareProposal({...row(),status:'matched',qboPaymentId:'20',qboDepositIds:['30']},scope,policy());
  assert.equal(p.state,'review_required');assert.throws(()=>approve(current(p),p,{actorUserId:'actor',expectedVersion:1}),{statusCode:409});
});
test('partial destination progress and altered evidence cannot be reapproved', () => {
  const p=prepareProposal(row(),scope,policy()),c=current(p),options={actorUserId:'actor',expectedVersion:1};
  for(const patch of [{paymentId:'20'},{depositId:'30'},{state:'deposit_pending'},{state:'approved'}])assert.throws(()=>approve({...c,...patch},p,options),{statusCode:409});
  const tampered=structuredClone(p);tampered.content.configuration.bankAccountId='other';
  assert.throws(()=>approve(c,tampered,options),{statusCode:409});
});
test('step request identities survive retries and are separated by company/environment and step', () => {
  const p=prepareProposal(row(),scope,policy()),options={actorUserId:'actor',expectedVersion:1};
  const a=approve(current(p),p,options),b=approve(current(p),p,options);
  assert.equal(a.paymentRequestId,b.paymentRequestId);assert.notEqual(a.paymentRequestId,a.depositRequestId);
  const other=prepareProposal(row(),{...scope,environment:'production'},policy());
  assert.notEqual(a.paymentRequestId,approve(current(other),other,options).paymentRequestId);
});
test('scope validation rejects missing identities and unexpected environments', () => {
  assert.throws(()=>prepareProposal(row(),{realmId:'123',environment:'staging'},policy()));
  assert.throws(()=>prepareProposal(row(),{...scope,realmId:''},policy()));
});
test('unbalanced, pending, reversed receipts and invalid cutovers fail closed even if row says ready', () => {
  for (const change of [{amount:'101'},{amount:'0'},{pending:true},{reversalId:'10'},{allocations:[]}]) {
    assert.equal(prepareProposal({...row(),...change},scope,policy()).state,'review_required');
  }
  assert.equal(prepareProposal(row(),scope,{...policy(),cutoverDate:'2026-02-30'}).state,'review_required');
});
