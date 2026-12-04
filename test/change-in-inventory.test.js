"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { calculate, stats } = require("../lib/change-in-inventory");
const { createInventoryChangeRoutes } = require("../lib/change-in-inventory-routes");

const input = { month: "2026-11", previous: { lenses: "450.00", misc: "200", frames: "" },
  current: { lenses: "420.12", misc: "200", frames: "" } };
test("compares two approved valuations in exact BBD cents", () => {
  const r = calculate(input);
  assert.deepEqual([r.opening, r.closing, r.change], [65000, 62012, -2988]);
  assert.deepEqual(r.journal.map(x => [x.debit, x.credit]), [[0, 2988], [2988, 0]]);
  const positive = calculate({ ...input, current: { ...input.previous, frames: "0.03" } });
  assert.deepEqual(positive.journal.map(x => [x.debit, x.credit]), [[3, 0], [0, 3]]);
  assert.deepEqual(calculate({ ...input, current: input.previous }).journal, []);
});
test("refuses omitted required values and ambiguous or non-cent amounts", () => {
  for (const lenses of [null, "", -1, "1,100", "1.001", "1e2", "1000000000"]) {
    assert.throws(() => calculate({ ...input, current: { ...input.current, lenses } }), { statusCode: 400 });
  }
  assert.throws(() => calculate({ ...input, month: "2026-13" }), { statusCode: 400 });
  assert.throws(() => calculate(null), { statusCode: 400 });
});
test("stats count a corrected month once, using its latest saved revision", () => {
  const a = calculate(input);
  const b = { ...a, month: "2026-10", change: 3 };
  assert.deepEqual(stats([a, b, { ...a, change: 5 }]), {
    months: [a, b], recentCount: 2, increases: 1, decreases: 1, unchanged: 0
  });
});
test("routes guard financial data, preview without saving, and require provenance to save", async () => {
  const calls = [];
  const route = createInventoryChangeRoutes({
    readHistory: async month => { calls.push(["read",month]); return []; },
    saveReport: async (...args) => { calls.push(["save",...args]); return args[0]; }
  });
  async function invoke({ method = "GET", tail = "", data, denied, content = "application/json" } = {}) {
    let result;
    const handled = await route({
      req: { method, headers: { "content-type": content } }, url: new URL("https://example.test/api/automation/change-in-inventory" + tail),
      handleApi: async (_, run) => { try { result = await run(); } catch (e) { result = e; } },
      requirePermission: async (_, permission) => {
        assert.equal(permission, "platform.admin");
        if (denied) throw Object.assign(new Error("Forbidden"), { statusCode:403 });
        return { userId: "actor" };
      },
      readJsonBody: async () => data,
    });
    assert.equal(handled, true);
    return result;
  }
  assert.equal((await invoke({ denied: true })).statusCode, 403);
  assert.equal((await invoke({ method:"POST", tail:"/preview", data:input, content:"text/plain" })).statusCode, 415);
  assert.equal((await invoke({ method:"POST", tail:"/preview", data:input })).change, -2988);
  assert.equal((await invoke({ method:"POST", data:input })).statusCode, 400);
  assert.deepEqual(calls, []);
  assert.equal((await invoke({ tail:"?month=2026-11" })).revisions.length, 0);
  const operationId = "8af4abb7-eca4-4ac2-8f50-bb13595cff3b";
  assert.equal((await invoke({ method:"POST", data:{ ...input, source:"Valuation report", operationId } })).change, -2988);
  assert.deepEqual(calls[0], ["read","2026-11"]);
  assert.deepEqual(calls[1].slice(2), ["Valuation report",operationId,"actor"]);
});
