const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const root = path.join(__dirname,"..");
const read = name => readFileSync(path.join(root, name), "utf8");
const browser = read("public/shared.js").replace(/\r\n/g,"\n");
const begin = browser.indexOf("async function waitForUpdatedService(");
const end = browser.indexOf("// ", browser.indexOf("\n}\n", begin) + 3);
const waitSource = browser.slice(begin, end).trim();
const queued = "2026-12-09T15:00:00.000Z";
const old = "2026-12-09T14:00:00.000Z";
const fresh = "2026-12-09T15:01:00.000Z";

async function run({ statuses, health, restart }) {
  const calls = [];
  let clock = 0;
  class FakeDate extends Date { static now() { return clock += 30000; } }
  const scope = {
    setTimeout: fn => fn(), Date: FakeDate, Promise,
    authFetch: async () => ({ updateRun: statuses.shift() }),
    fetch: async () => { calls.push("health"); return { ok: true, json: async () => health.shift() }; },
    setUpdateStep: (...args) => calls.push(args),
    setUpdateProgressTitle: value => calls.push(value), refreshAuthState: async () => {},
    stopUpdateProgressSpinner() {}, stopUpdateProgressPolling() {}, renderUpdateControl() {}, dismissUpdateProgress() {},
    window: { location: { reload: () => calls.push("reload") }, dispatchEvent: () => calls.push("recover") },
    Event, CustomEvent: Event, AUTH_STATE: { user: {} }, UPDATE_STATE: {}, checkForUpdates() {}
  };
  const wait = vm.runInNewContext(waitSource + "\nwaitForUpdatedService", scope);
  await wait(old, restart, queued);
  return calls;
}

test("manual static update ignores an old run, waits for the new completed verdict, then reloads without restart", async () => {
  const calls = await run({
    statuses: [{ status:"failed", startedAt:old }, { status:"running", startedAt:queued }, { status:"completed", startedAt:queued }],
    health: [{ ok:true, application:{ startedAt:old } }], restart:false
  });
  assert.deepEqual(calls.filter(x => x === "health"), ["health"]);
  assert.ok(calls.some(x => x[0] === "restarting" && x[2] === "No restart needed"));
  assert.ok(calls.includes("reload"));
});

test("a live failed or deferred verdict is not shown as successful because a process responds", async () => {
  await assert.rejects(run({
    statuses: [{ status:"deferred", startedAt:queued, message:"Update deferred while OptiLens was busy." }],
    health: [], restart:true
  }), /Update deferred/);
});

test("runtime UI waits for changed healthy startup after the durable completed verdict", async () => {
  const calls = await run({
    statuses: [{ status:"completed", startedAt:queued }, { status:"completed", startedAt:queued }],
    health: [{ ok:false, application:{ startedAt:fresh } }, { ok:true, application:{ startedAt:fresh } }], restart:true
  });
  assert.deepEqual(calls.filter(x => x === "health"), ["health","health"]);
  assert.ok(calls.includes("recover"));
});

test("Host Monitor supports static update and recognizes deferred as a terminal outcome", () => {
  const cs = read("scripts/OptiLensHostMonitorLauncher.cs");
  assert.match(cs,/applyUpdatesButton\.Enabled = !updateInProgress && !applying && available && !localChanges;/);
  assert.match(cs,/Browser update accepted\. OptiLens will stay online/);
  assert.match(cs,/if \(state == "deferred"\).*return "deferred";/);
  assert.match(cs,/monitor\/updates\?progress=1/);
  const server = read("server.js");
  assert.match(server,/if \(status\.plan\.pullGit \|\| status\.plan\.restartService\) \{/);
  assert.match(server,/if \(!status\.plan\.pullGit && !status\.plan\.restartService\) return/);
});