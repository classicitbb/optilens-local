/**
 * import-change-in-inventory-history.js — load the past months (Jan 2022 to Nov 2026) from
 * data/inventory-change/lily-workbook-history.json into the Change in Inventory page history.
 * Each month is checked against the change the workbook recorded; a mismatch stops the import.
 * Safe to re-run: each month has a fixed save ID, so nothing is saved twice.
 * Usage: node scripts/import-change-in-inventory-history.js [--dry-run]
 */
"use strict";
const path = require("path");
const crypto = require("crypto");
const sql = require("mssql");
const { calculate } = require("../lib/change-in-inventory");

const IMPORT_USER_ID = "00000000-0000-0000-0000-0000000c1a02"; // marks rows imported from the workbook
const file = path.join(__dirname, "..", "data", "inventory-change", "lily-workbook-history.json");
const opId = period => {
  const h = crypto.createHash("md5").update("lily-workbook:" + period).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

async function main() {
  const { source, months } = require(file);
  const dryRun = process.argv.includes("--dry-run");
  const runs = months.map(m => {
    const text = `Imported from the accountant's workbook, sheet ${m.period}`;
    const report = calculate({ month: m.period, previous: m.previous, current: m.current });
    const recorded = Math.round(Number(m.recordedChange) * 100);
    if (Math.abs(report.change - recorded) > 1) throw new Error(`${m.period}: calculated ${report.change} cents, workbook says ${recorded}.`);
    return { report, text };
  });
  console.log(`${runs.length} months checked against the workbook (${source}).`);
  if (dryRun) return;
  const pool = await require("../lib/db").getAppPool();
  let added = 0;
  for (const { report, text } of runs) {
    const input = JSON.stringify({ previous: report.previous, current: report.current, source: text });
    const r = await pool.request().input("operation", sql.UniqueIdentifier, opId(report.month))
      .input("period", sql.Char(7), report.month).input("input", sql.NVarChar(2000), input)
      .input("actor", sql.UniqueIdentifier, IMPORT_USER_ID).query(`
        IF NOT EXISTS (SELECT 1 FROM core.inventory_change_runs WHERE operation_id = @operation)
        BEGIN
          INSERT INTO core.inventory_change_runs (operation_id, period, input_json, created_by_user_id)
          VALUES (@operation, @period, @input, @actor);
          SELECT 1 AS added;
        END ELSE SELECT 0 AS added;`);
    added += r.recordset[0].added;
  }
  console.log(`Added ${added} month(s); ${runs.length - added} were already there.`);
}
main().then(() => process.exit(0)).catch(e => { console.error("Import failed: " + e.message); process.exit(1); });
