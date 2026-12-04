const { execFileSync } = require("node:child_process");
const path = require("node:path");

const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const protectionScript = path.join(__dirname, "..", "scripts", "protect-local-data.ps1");

// Each protect/unprotect starts PowerShell and blocks the event loop until it
// answers. Callers such as the QuickBooks status in /api/health re-read the same
// protected file on every request, and on a host where PowerShell is slow to start
// that froze the whole service long enough for the watchdog to kill it. A given
// ciphertext always decrypts to the same plaintext, so remember recent results.
const CACHE_LIMIT = 64;
const plaintextByCiphertext = new Map();

function remember(ciphertext, plaintext) {
  plaintextByCiphertext.delete(ciphertext);
  plaintextByCiphertext.set(ciphertext, plaintext);
  while (plaintextByCiphertext.size > CACHE_LIMIT) {
    plaintextByCiphertext.delete(plaintextByCiphertext.keys().next().value);
  }
}

function protectString(value) {
  const plaintext = String(value);
  const ciphertext = runProtection("Protect", plaintext);
  remember(ciphertext, plaintext);
  return ciphertext;
}

function unprotectString(value) {
  const ciphertext = String(value).trim();
  if (plaintextByCiphertext.has(ciphertext)) {
    const plaintext = plaintextByCiphertext.get(ciphertext);
    remember(ciphertext, plaintext);
    return plaintext;
  }
  const plaintext = Buffer.from(runProtection("Unprotect", ciphertext), "base64").toString("utf8");
  remember(ciphertext, plaintext);
  return plaintext;
}

let runner = defaultRunner;

function runProtection(mode, value) {
  const input = mode === "Protect"
    ? Buffer.from(String(value), "utf8").toString("base64")
    : String(value);
  return runner(mode, input);
}

function defaultRunner(mode, input) {
  return execFileSync(powershell, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy", "Bypass",
    "-File", protectionScript,
    "-Mode", mode
  ], {
    input,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
    maxBuffer: 1024 * 1024
  }).trim();
}

// Test hook: replace the PowerShell runner and clear the cache.
function setProtectionRunnerForTests(next) {
  runner = next || defaultRunner;
  plaintextByCiphertext.clear();
}

module.exports = { protectString, unprotectString, setProtectionRunnerForTests };
