const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const root = "extensions/beswift-co-beta/";
const content = fs.readFileSync(root + "content.js", "utf8");
const popup = fs.readFileSync(root + "popup.js", "utf8");
function section(src, first, end) {
  const begin = src.indexOf(first);
  const stop = src.indexOf(end, begin);
  assert.ok(begin >= 0 && stop > begin);
  return src.slice(begin, stop);
}

test("8× setting is offered and loaded without changing other settings", async () => {
  const src = section(content, "  function loadFillSpeed()", "  function randomDelayMs(");
  assert.match(popup, /eightTimesOption\.value = "8"/);
  for (const [value, expected] of [[1,1], [2,2], ["4",4], ["8",8], [6,2], [undefined,2]]) {
    const context = { DEFAULT_FILL_SPEED: 2, chrome: { storage: { local: {
      get(_, callback) { callback({ fillSpeed: value }); },
    } } } };
    const load = vm.runInNewContext(src + "\nloadFillSpeed", context);
    assert.equal(await load(), expected);
  }
});

test("8× scales pacing but preserves the short guard delay", async () => {
  const src = section(content, "  function humanDelay(", "  // Only accept speeds");
  for (const [fillSpeed, pacing, guard] of [[4,200,55],[8,100,50]]) {
    const delay = vm.runInNewContext(src + "\nhumanDelay", {
      fillSpeed, wait: (ms) => ms, randomDelayMs: (ms) => ms,
    });
    assert.equal(delay(800, 800), pacing);
    assert.equal(delay(220, 220), guard);
  }
});

function reportScenario(mode, shipmentId) {
  const writes = [];
  const runtime = {
    sendMessage(_, callback) {
      if (mode === "closed") runtime.lastError = { message: "Message channel closed" };
      callback(mode === "rejected" ? { ok: false } : { ok: true });
    },
  };
  const src = section(content, "  async function reportDetailed(", "  async function report(");
  const report = vm.runInNewContext(src + "\nreportDetailed", {
    fillCtx: { job: { automationJobId: "mock-job" }, payload: { payload: { shipmentId } } },
    chrome: { runtime, storage: { local: { get: async () => ({}), set: async v => writes.push(v) } } },
  });
  return { report, writes };
}

test("only acknowledged completed statuses persist a numeric shipment ID and time", async () => {
  for (const status of ["filled_review", "submitted", "paid", "paused", "error"]) {
    const { report, writes } = reportScenario("ack", 123);
    await report("test", "mock-job", status, "Private details", { arbitrarySecret: "not stored" });
    if (["paused", "error"].includes(status)) assert.equal(writes.length, 0);
    else {
      assert.equal(writes.length, 1);
      assert.deepEqual(Object.keys(writes[0].lastSuccessfullyFilledShipment).sort(), ["filledAt", "reference"]);
      assert.equal(writes[0].lastSuccessfullyFilledShipment.reference, "SHP-123");
      assert.ok(Number.isFinite(Date.parse(writes[0].lastSuccessfullyFilledShipment.filledAt)));
    }
  }
});

test("transport errors, rejected acknowledgements, and non-shipment data never become history", async () => {
  for (const [mode, id] of [["closed",123], ["rejected",123], ["ack", "a-customer-name"]]) {
    const { report, writes } = reportScenario(mode, id);
    await report("test", "mock-job", "filled_review", "Filled");
    assert.equal(writes.length, 0);
  }
});

test("history is mounted as status text and rounded corners have no light gutter", () => {
  const css = fs.readFileSync(root + "popup-overrides.css", "utf8");
  const html = fs.readFileSync(root + "popup.html", "utf8");
  assert.match(html, /popup-overrides\.css/);
  assert.match(css, /#popup main \{ padding: 0; \}/);
  assert.match(css, /html, body \{ margin: 0; background: #314256; \}/);
  assert.match(css, /\.popup-card \{ border: 0; border-radius: 12px; box-shadow: none; overflow: hidden; \}/);
  assert.match(popup, /lastFillEl\.textContent/);
  assert.match(popup, /storage\.onChanged\.addListener/);
});