const assert = require("node:assert/strict");
const test = require("node:test");
const store = require("../lib/windows-protected-store");

// Fake DPAPI: "protect" reverses the base64 input, "unprotect" reverses it back.
function fakeRunner(calls) {
  return (mode, input) => {
    calls.push(mode);
    return input.split("").reverse().join("");
  };
}

test.afterEach(() => store.setProtectionRunnerForTests(null));

test("decrypts a given protected value once and serves repeats from memory", () => {
  const calls = [];
  store.setProtectionRunnerForTests(fakeRunner(calls));
  const ciphertext = Buffer.from("secret-json", "utf8").toString("base64").split("").reverse().join("");

  assert.equal(store.unprotectString(ciphertext), "secret-json");
  assert.equal(store.unprotectString(ciphertext), "secret-json");
  assert.equal(store.unprotectString(`${ciphertext}\n`), "secret-json");
  assert.deepEqual(calls, ["Unprotect"]);
});

test("a value just protected reads back without starting PowerShell again", () => {
  const calls = [];
  store.setProtectionRunnerForTests(fakeRunner(calls));

  const ciphertext = store.protectString("fresh-token");
  assert.equal(store.unprotectString(ciphertext), "fresh-token");
  assert.deepEqual(calls, ["Protect"]);
});

test("a failed decrypt is not remembered, so the next read retries", () => {
  let fail = true;
  const calls = [];
  store.setProtectionRunnerForTests((mode, input) => {
    calls.push(mode);
    if (fail) throw new Error("powershell timed out");
    return input.split("").reverse().join("");
  });
  const ciphertext = Buffer.from("later", "utf8").toString("base64").split("").reverse().join("");

  assert.throws(() => store.unprotectString(ciphertext), /timed out/);
  fail = false;
  assert.equal(store.unprotectString(ciphertext), "later");
  assert.deepEqual(calls, ["Unprotect", "Unprotect"]);
});
