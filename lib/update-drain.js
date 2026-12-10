const fs = require("node:fs");
const MAX_AGE_MS = 10 * 60 * 1000;
const MONITOR_PATHS = new Set(["/api/health/live", "/api/monitor/update-drain", "/api/monitor/updates", "/api/monitor/updates/logs", "/api/system/updates", "/api/system/updates/logs"]);

function createUpdateDrain(marker, pid = process.pid, now = Date.now) {
  let activeRequests = 0;
  function stage() {
    try {
      const token = JSON.parse(fs.readFileSync(marker, "utf8").replace(/^\uFEFF/, ""));
      const age = now() - Date.parse(token.requestedAt);
      return token.pid === pid && age >= 0 && age < MAX_AGE_MS ? (token.stage === "stop" ? "stop" : "drain") : "";
    } catch { return ""; }
  }
  function tracks(method, pathname) {
    return !(method === "GET" && MONITOR_PATHS.has(pathname));
  }
  async function run(action) {
    activeRequests++;
    try { return await action(); } finally { activeRequests--; }
  }
  return { requested: () => Boolean(stage()), stopRequested: () => stage() === "stop", tracks, run, activeRequests: () => activeRequests };
}
module.exports = { createUpdateDrain };
