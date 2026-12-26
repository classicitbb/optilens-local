/**
 * run-change-in-inventory.js — monthly Change in Inventory pull. A plain program: no AI in the run.
 *
 * Usage:
 *   node scripts/run-change-in-inventory.js            scheduled mode: does nothing unless it is the last weekday
 *                                                      after 5 PM, or the first weekday before 9 AM (Barbados time)
 *   node scripts/run-change-in-inventory.js --dry-run  read and check now, write backup files, save nothing
 *   node scripts/run-change-in-inventory.js --month 2026-12 --now   save a run for that month right now
 *   --no-recheck   skip the second read (testing only)
 *
 * Steps: read the accountant's two Innovations reports (read-only pool), read them again a minute later,
 * run the checks, write line-level CSV backups and a summary under data/inventory-change/<month>/,
 * and save the run to the Change in Inventory page unless a blocking check fails.
 * Never posts to QuickBooks and never writes to Innovations.
 * Exit codes: 0 saved or nothing to do, 2 blocked by a check, 1 error.
 */
"use strict";
const path = require("path");
const crypto = require("crypto");
const pull = require("../lib/change-in-inventory-pull");

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
const root = path.join(__dirname, "..");
const seedFile = path.join(root, "data", "inventory-change", "seed.json");
const money = cents => new Intl.NumberFormat("en-BB", { minimumFractionDigits: 2 }).format(cents / 100);

async function main() {
  const now = new Date();
  const dryRun = flag("--dry-run");
  let month = value("--month");
  if (month && !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`Invalid --month "${month}".`);
  if (!month) {
    const due = pull.closingMonthFor(now);
    if (!due && !dryRun) { console.log("Not a month-end window. Nothing to do."); return 0; }
    month = due ? due.month : pull.localParts(now).month;
  }

  const { getLiveSourcePool, getAppPool } = require("../lib/db");
  const appPool = await getAppPool();
  if (!dryRun && !flag("--now") && !value("--month")) {
    const done = await appPool.request().input("period", month).input("actor", pull.JOB_USER_ID).query(
      `SELECT COUNT(*) AS n FROM core.inventory_change_runs WHERE period = @period AND created_by_user_id = @actor`);
    if (done.recordset[0].n > 0) { console.log(`${month} already has a scheduled run. Nothing to do.`); return 0; }
  }

  const source = await getLiveSourcePool();
  const first = await pull.readValuation(source);
  let second = null;
  if (!flag("--no-recheck")) {
    await new Promise(r => setTimeout(r, 60000));
    second = await pull.readValuation(source);
  }
  const previous = await pull.previousClose(appPool, month, seedFile);
  const result = pull.runChecks({ first, second, previous, now });
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const status = result.blocked.length ? "BLOCKED" : result.warnings.length ? "REVIEW" : "OK";

  let report = null;
  if (previous) {
    const sourceText = `Scheduled Innovations pull ${pull.localParts(now).ymd} · checks ${status} · backup data/inventory-change/${month}/${stamp}`;
    report = pull.buildReport({ month, previous, current: first, source: sourceText });
    report.sourceText = sourceText;
  }
  const summary = {
    month, readAt: first.readAt, status, dryRun, previous,
    current: { lenses: first.lenses, misc: first.misc, frames: 0 },
    report: report && { opening: report.opening, closing: report.closing, change: report.change, journal: report.journal },
    checks: result.checks,
    sql: { lenses: "Innovations CustomReportSQL 277 On Hand with Costs", misc: "Innovations CustomReportSQL 276 Wholesale Misc Items with on hand cost" }
  };
  const files = pull.writeBackup(path.join(root, "data", "inventory-change", month), stamp, first, summary);

  console.log(`Change in Inventory ${month} (${status})`);
  console.log(`  Lenses ${money(first.lenses)}  Misc ${money(first.misc)}  Total ${money(first.lenses + first.misc)} BBD`);
  if (previous) console.log(`  Prior close ${previous.month} (${previous.from}): ${money(previous.lenses + previous.misc + (previous.frames || 0))}`);
  if (report) {
    console.log(`  Change ${money(report.change)} BBD`);
    for (const line of report.journal) console.log(`  ${line.account}: Dr ${money(line.debit)} Cr ${money(line.credit)}`);
  } else console.log("  No prior close saved or seeded, so no journal.");
  for (const c of result.checks) console.log(`  [${c.ok ? "ok" : c.blocking ? "BLOCK" : "warn"}] ${c.name}: ${c.detail}`);
  console.log(`  Backup: ${files.summary}`);

  if (dryRun) { console.log("Dry run: nothing saved."); return 0; }
  if (result.blocked.length || !report) { console.log("Not saved: fix the blocking check and run again."); return 2; }
  const saved = await pull.saveRun(appPool, report, report.sourceText, crypto.randomUUID());
  console.log(`Saved run ${saved.run_id} to the Change in Inventory page. Nothing was posted to QuickBooks.`);
  return 0;
}

main().then(code => process.exit(code)).catch(error => { console.error(`Change in Inventory pull failed: ${error.message}`); process.exit(1); });
