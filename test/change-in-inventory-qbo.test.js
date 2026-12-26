"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const q = require("../lib/change-in-inventory-qbo");
const acc = { inventory: { id: "900", name: "Inventory" }, cost: { id: "901", name: "Supplies and materials:Change in inventory - COS" } };

test("the journal matches the shape of the hand-keyed entries", () => {
  const { payload } = q.buildJournal({ month: "2026-11", runId: 7, previous: { lenses: 30000000, misc: 8000000, frames: 0 }, current: { lenses: 28000000, misc: 8100000, frames: 0 } }, acc);
  assert.equal(payload.TxnDate, "2026-11-30");
  assert.deepEqual(payload.Line.map(l => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount, l.Description]),
    [["Credit", "900", 19000, "Change in Inventory - November 2026"], ["Debit", "901", 19000, "Change in Inventory - November 2026"]]);
});

test("stock increase debits Inventory", () => {
  const { payload } = q.buildJournal({ month: "2026-09", runId: 1, previous: { lenses: 100, misc: 0, frames: 0 }, current: { lenses: 200, misc: 0, frames: 0 } }, acc);
  assert.equal(payload.Line[0].JournalEntryLineDetail.PostingType, "Debit");
  assert.equal(payload.Line[0].JournalEntryLineDetail.AccountRef.value, "900");
});

test("finds hand-keyed entries so nothing posts twice", () => {
  const byHand = { Id: "1001", DocNumber: "1002", TxnDate: "2026-11-27", Line: [
    { Amount: 19000, Description: "Change in Inventory - Nov 2026", JournalEntryLineDetail: { PostingType: "Credit" } },
    { Amount: 19000, Description: "Change in Inventory - Nov 2026", JournalEntryLineDetail: { PostingType: "Debit" } }] };
  assert.equal(q.matchExisting("2026-11", [byHand]).length, 1);
  assert.equal(q.matchExisting("2026-11", [byHand])[0].total, 19000);
  assert.equal(q.matchExisting("2026-09", [{ Id: "1", TxnDate: "2026-09-30", Line: [{ Description: "Change in Inventory - Sept 2026" }] }]).length, 1);
  assert.equal(q.matchExisting("2026-12", [byHand]).length, 0);
  assert.equal(q.matchExisting("2026-12", [{ Id: "9", PrivateNote: "OptiLens Change in Inventory 2026-12 run 80", Line: [] }]).length, 1);
});

test("post refuses without the reviewed tick and when QuickBooks already has the month", async () => {
  let posted = 0;
  const svc = q.createService({
    loadAccounts: () => acc,
    latestRun: async () => ({ month: "2026-11", runId: "5", source: "test", previous: { lenses: 30000000, misc: 8000000, frames: 0 }, current: { lenses: 28000000, misc: 8100000, frames: 0 } }),
    qbo: { accessConfig: async () => ({ environment: "sandbox" }), qboQuery: async () => ({ JournalEntry: [{ Id: "1001", Line: [{ Description: "Change in Inventory - Nov 2026" }] }] }), qboRequest: async () => { posted++; return { JournalEntry: { Id: "1" } }; } }
  });
  await assert.rejects(svc.post({ month: "2026-11", runId: "5", reviewed: false }), /Tick/);
  await assert.rejects(svc.post({ month: "2026-11", runId: "5", reviewed: true }), /already has/);
  assert.equal(posted, 0);
});
