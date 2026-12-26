"use strict";

const { calculate, derive, stats, fail } = require("./change-in-inventory");
const { createService } = require("./change-in-inventory-qbo");
const base = "/api/automation/change-in-inventory";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toRecord = row => {
  const { previous, current, source } = JSON.parse(row.input_json);
  return { ...derive(row.period, previous, current), source, runId: String(row.run_id), savedAt: row.created_at };
};

async function history(month) {
  const pool = await require("./db").getAppPool();
  const request = pool.request().input("period", month || null);
  const { recordset } = await request.query(month
    ? `SELECT TOP (100) run_id, period, input_json, created_at FROM core.inventory_change_runs
         WHERE period = @period ORDER BY run_id DESC`
    : `WITH latest AS (
           SELECT run_id, period, input_json, created_at,
             ROW_NUMBER() OVER (PARTITION BY period ORDER BY run_id DESC) AS revision_order
           FROM core.inventory_change_runs)
         SELECT TOP (240) run_id, period, input_json, created_at FROM latest
         WHERE revision_order = 1 ORDER BY period DESC`);
  return recordset.map(toRecord);
}

async function save(report, source, operationId, actorId) {
  const { getAppPool } = require("./db");
  const sql = require("mssql");
  const pool = await getAppPool();
  const input = JSON.stringify({ previous: report.previous, current: report.current, source });
  const result = await pool.request().input("operation", sql.UniqueIdentifier, operationId)
    .input("period", sql.Char(7), report.month).input("input", sql.NVarChar(2000), input)
    .input("actor", sql.UniqueIdentifier, actorId).query(`
      SET XACT_ABORT ON;
      BEGIN TRAN;
      IF NOT EXISTS (SELECT 1 FROM core.inventory_change_runs WITH (UPDLOCK, HOLDLOCK) WHERE operation_id = @operation)
        INSERT INTO core.inventory_change_runs (operation_id, period, input_json, created_by_user_id)
        VALUES (@operation, @period, @input, @actor);
      SELECT run_id, period, input_json, created_at, created_by_user_id FROM core.inventory_change_runs WHERE operation_id = @operation;
      COMMIT;
    `);
  const row = result.recordset[0];
  if (row.period !== report.month || row.input_json !== input || String(row.created_by_user_id).toLowerCase() !== actorId.toLowerCase()) {
    throw fail("This save ID already belongs to a different run. Preview it again.", 409);
  }
  return toRecord(row);
}

function createInventoryChangeRoutes({ readHistory = history, saveReport = save } = {}) {
  let service = null;
  const review = () => service || (service = createService({
    latestRun: async month => {
      const run = (await readHistory(month))[0];
      return run && { ...run, checksStatus: (/checks (\w+)/.exec(run.source || "") || [])[1] || null };
    },
    qbo: require("./qbo-invoice-sync").qboAccess,
    productionApplyEnabled: () => require("./qbo-invoice-sync").productionApplyEnabled(),
    audit: event => require("./audit").recordAuditEvent(event)
  }));
  return async function handleChangeInInventoryRoute({ req, res, url, handleApi, readJsonBody, requirePermission }) {
    if (url.pathname !== base && !url.pathname.startsWith(base + "/")) return false;
    await handleApi(res, async () => {
      const actor = await requirePermission(req, "platform.admin");
      try {
        if (req.method === "POST" && (req.headers?.["content-type"] || "").split(";")[0].trim() !== "application/json") {
          throw fail("Send a JSON calculation.", 415);
        }
        if (url.pathname === base && req.method === "GET") {
          const month = url.searchParams.get("month");
          if (month && !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw fail("Choose a valid reporting month.");
          const rows = await readHistory(month);
          return month ? { revisions: rows } : stats(rows);
        }
        if (url.pathname === base + "/preview" && req.method === "POST") return calculate(await readJsonBody(req));
        if (url.pathname === base && req.method === "POST") {
          const body = await readJsonBody(req);
          const report = calculate(body);
          const source = typeof body.source === "string" ? body.source.trim() : "";
          if (!source || source.length > 180) throw fail("Enter a valuation report reference (up to 180 characters).");
          if (typeof body.operationId !== "string" || !uuid.test(body.operationId)) throw fail("Preview the adjustment before saving.");
          return await saveReport(report, source, body.operationId, actor.userId);
        }
        if (url.pathname === base + "/proposal" && req.method === "GET") return await review().proposal(url.searchParams.get("month"));
        if (url.pathname === base + "/evidence" && req.method === "GET") return review().readEvidence(url.searchParams.get("month"), url.searchParams.get("file"));
        if (url.pathname === base + "/post" && req.method === "POST") {
          const body = await readJsonBody(req);
          return await review().post({ month: body.month, runId: body.runId, reviewed: body.reviewed }, actor.userId);
        }
        throw fail("Inventory change route not found.", 404);
      } catch (error) {
        if ([400, 404, 409, 413, 415, 502].includes(error.statusCode)) throw error;
        throw fail("Change in Inventory is unavailable. Check the application database and migration status.", 503);
      }
    });
    return true;
  };
}

module.exports = { createInventoryChangeRoutes, handleChangeInInventoryRoute: createInventoryChangeRoutes() };
