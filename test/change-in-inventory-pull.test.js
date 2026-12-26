"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const pull = require("../lib/change-in-inventory-pull");

test("a fall in stock credits Inventory and debits cost of sales", () => {
  const r = pull.buildReport({ month: "2026-11",
    previous: { lenses: 30000000, misc: 8000000, frames: 0 },
    current: { lenses: 28000000, misc: 8100000 } });
  assert.equal(r.opening, 38000000);
  assert.equal(r.closing, 36100000);
  assert.equal(r.change, -1900000);
  assert.deepEqual(r.journal, [
    { account: "Inventory (asset)", debit: 0, credit: 1900000 },
    { account: "Change in inventory (cost of sales)", debit: 1900000, credit: 0 }]);
});

test("month-end windows follow the agreed timing", () => {
  assert.equal(pull.lastWeekdayOf("2026-12"), "2026-12-31");
  assert.equal(pull.lastWeekdayOf("2027-01"), "2027-01-29");
  assert.equal(pull.firstWeekdayOf("2027-01"), "2027-01-01");
  assert.deepEqual(pull.closingMonthFor(new Date("2026-12-31T22:00:00Z")).month, "2026-12"); // 6 PM Barbados
  assert.equal(pull.closingMonthFor(new Date("2026-12-31T18:00:00Z")), null);                  // 2 PM, too early
  assert.equal(pull.closingMonthFor(new Date("2027-01-01T11:00:00Z")).month, "2026-12");      // 7 AM next day
  assert.equal(pull.closingMonthFor(new Date("2026-12-24T22:00:00Z")), null);
});

test("checks block unstable or stale data and flag big moves", () => {
  const now = new Date();
  const v = (lenses, misc, tx = now) => ({ lenses, misc, lastStockTx: tx, lensRows: [{ Cost: 1, OnHand_R: 1, OnHand_L: 0, OnHand_P: 0 }], miscRows: [{ Cost: 1, OnHand: 1 }] });
  const ok = pull.runChecks({ first: v(100, 100), second: v(100, 100), previous: { lenses: 100, misc: 100 }, now });
  assert.equal(ok.blocked.length, 0); assert.equal(ok.warnings.length, 0);
  assert.equal(pull.runChecks({ first: v(100, 100), second: v(101, 100), previous: null, now }).blocked.length, 1);
  assert.equal(pull.runChecks({ first: v(100, 100, new Date(Date.now() - 10 * 864e5)), second: null, previous: null, now }).blocked.length, 1);
  assert.equal(pull.runChecks({ first: v(130, 100), second: null, previous: { lenses: 100, misc: 100 }, now }).warnings.length, 1);
});
