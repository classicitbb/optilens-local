"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createBeSwiftAutoDrive } = require("../lib/beswift-auto-drive");
const jane = "a".repeat(64);
const lisa = "b".repeat(64);

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "beswift-owner-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "owner.json");
  return { file, manager: createBeSwiftAutoDrive(file) };
}

const next = async () => ({ claimCode: "fixture" });

test("explicit takeover invalidates the old workstation without cancelling a claimed job", async t => {
  const {manager} = await setup(t);
  await manager.enable(jane);
  const janeClaim = await manager.claim(jane, next, async () => ({ job: "first" }));
  assert.deepEqual(janeClaim, { claimed: { job: "first" } });
  await manager.enable(lisa);
  assert.deepEqual(await manager.status(jane), { ownsAutoDrive: false });
  await assert.rejects(manager.claim(jane, () => assert.fail("old owner queried queue"), () => assert.fail()), { statusCode: 409 });
  assert.deepEqual(await manager.claim(lisa, next, async () => ({ job: "second" })), { claimed: { job: "second" } });
});

test("old owner cannot release a new owner and persisted owner survives restart", async t => {
  const { manager, file } = await setup(t);
  await manager.enable(jane);
  await manager.enable(lisa);
  await manager.disable(jane);
  const restarted = createBeSwiftAutoDrive(file);
  assert.deepEqual(await restarted.status(lisa), { ownsAutoDrive: true });
  assert.ok(!(await fs.readFile(file, "utf8")).includes(lisa));
  await restarted.disable(lisa);
  assert.deepEqual(await restarted.status(lisa), { ownsAutoDrive: false });
});

test("takeover and queued claims share one ordering boundary", async t => {
  const { manager } = await setup(t);
  let release, enter;
  const pending = new Promise(r => { release = r; });
  const entered = new Promise(r => { enter = r; });
  await manager.enable(jane);
  const prior = manager.claim(jane, next, async () => { enter(); await pending; return "already claimed"; });
  await entered;
  const takeover = manager.enable(lisa);
  const queuedBehind = manager.claim(jane, () => assert.fail("stale owner touched queue"), () => assert.fail());
  release();
  assert.deepEqual(await prior, { claimed: "already claimed" });
  await takeover;
  await assert.rejects(queuedBehind, { statusCode: 409 });
});

test("initial no owner, invalid token, corrupted record and concurrent manual claim fail safely", async t => {
  const { manager, file } = await setup(t);
  await assert.rejects(manager.claim(jane, () => assert.fail(), () => assert.fail()), { statusCode: 409 });
  await assert.rejects(manager.enable("guess"), { statusCode: 400 });
  await manager.enable(jane);
  assert.deepEqual(await manager.claim(jane, next, async () => { throw Object.assign(new Error("manual won"), { statusCode: 404 }); }), { claimed: null });
  await fs.writeFile(file, "[corrupt]");
  await assert.rejects(manager.claim(jane, () => assert.fail(), () => assert.fail()), { statusCode: 503 });
});
