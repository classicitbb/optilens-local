const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const dbPath = require.resolve('../lib/db');
let sets, inputs, sql;
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true,
  exports: { getSourcePool: async () => ({ request() {
    inputs = {};
    const req = { input(k, v) { inputs[k]=v; return req; }, async query(q) { sql=q; return {recordsets: sets}; } };
    return req;
  } }) } };
const {dispatch, normalizeRequest} = require('../lib/live-data-gateway');
const req = {operation:'innovations.staff_invoice_by_number',target:{scope:'all_customers'},arguments:{invoice_id:123}};
const header = {id:123,customer_id:77,account_number:'AONE',customer_name:'Example Optical',total:'125.00',invoice_date:'2026-12-24'};
const line = { id:1, description:'Synthetic item', quantity:2, unit_price:62.5, amount:125 };
test('staff invoice finds exact existing unmirrored invoice and billed account; source SQL is parameterized and independent of statement, portal and order tables', async()=>{
 sets=[[header],[line]];
 const data=await dispatch(req);
 assert.deepEqual(inputs,{invoice_id:123});
 assert.match(sql,/i\.InvoiceID = @invoice_id/);
 assert.match(sql,/c\.CustomerID = i\.CustomerID/);
 assert.match(sql,/il\.InvoiceID = @invoice_id/);
 assert.match(sql,/COALESCE\(il\.Suppressed, 0\) = 0/);
 assert.match(sql,/COALESCE\(i\.Status, 0\) <> 99/);
 assert.doesNotMatch(sql,/FinARStatement|dbo\.Orders|RxArchive|GenStatus|123/);
 assert.deepEqual(data.customer,{innovations_customer_id:77,account_number:'AONE',name:'Example Optical'});
 assert.deepEqual(data.lines,[line]);
 assert.equal(data.invoice.id,123);
});
test('requires exact numeric invoice number and explicit staff scope', ()=>{
 assert.throws(()=>normalizeRequest({...req,target:{account_number:'AONE'}}),e=>e.code==='invalid_scope');
 assert.throws(()=>normalizeRequest({...req,arguments:{invoice_id:'123;select'}}),e=>e.code==='invalid_invoice_id');
 assert.throws(()=>normalizeRequest({...req,arguments:{invoice_id:true}}),e=>e.code==='invalid_invoice_id');
 assert.throws(()=>normalizeRequest({...req,arguments:{invoice_id:'1e3'}}),e=>e.code==='invalid_invoice_id');
});
test('does not fabricate an invoice or lines from an active unposted order, ambiguous header or incomplete data', async()=>{
 sets=[[],[]]; await assert.rejects(dispatch(req),e=>e.code==='invoice_not_found');
 sets=[[header,header],[line]]; await assert.rejects(dispatch(req),e=>e.code==='invoice_identity_invalid');
 sets=[[{...header,customer_id:null}],[line]]; await assert.rejects(dispatch(req),e=>e.code==='invoice_identity_invalid');
 sets=[[header],[]]; await assert.rejects(dispatch(req),e=>e.code==='invoice_lines_unavailable');
 sets=[[header],[{...line,quantity:null}]]; await assert.rejects(dispatch(req),e=>e.code==='invoice_lines_invalid');
});
test('direct localhost fallback rejects the new staff-only read',()=>{
 const src=fs.readFileSync(require.resolve('../server.js'),'utf8');
 const block=src.slice(src.indexOf('if (url.pathname === "/api/connectors/live-gateway/direct" &&'),src.indexOf('if (url.pathname === "/api/connectors/live-gateway/selftest"'));
 assert.match(block,/body.operation === "innovations.staff_invoice_by_number"/);
 assert.match(block,/error.statusCode = 403/);
});
