"use strict";
// Monthly Change in Inventory pull. Plain program, no AI.
// Reads Innovations (read-only pool) with the exact SQL of the accountant's two interactive reports:
//   lenses: Inventory > Lens inventory > "On Hand with Costs" (CustomReportSQL 277), sum of CostTotal
//   misc:   Inventory > Misc items > "Wholesale Misc Items with on hand cost" (CustomReportSQL 276), sum of OHCost
// Frames are inside the misc report (confirmed by the accountant, Dec 22 2026), so frames stay 0.
// Writes only to optilens_local (core.inventory_change_runs) and to data/inventory-change/. Never posts to QuickBooks.

const fs = require("fs");
const path = require("path");
const { calculate } = require("./change-in-inventory");

const JOB_USER_ID = "00000000-0000-0000-0000-0000000c1a01"; // marks runs saved by the scheduled job
const SWING_LIMIT = 0.15; // flag a category that moved more than 15% vs the prior close
const TZ = "America/Barbados";

const LENS_SQL = `
SELECT LensMfgr.Name AS MfgrName, MaterialGroup.Name AS MaterialGroupName, Materials.Name AS MaterialName,
       LensType.Name AS LensTypeName, LensOptions.Name AS OptionName, LensItem.LensItemID, LensItem.Name,
       LensItem.Diameter, LensItem.Base_Sphere, LensItem.Add_Cyl,
       LensItem.OnHand_R, LensItem.OnHand_L, LensItem.OnHand_P, LensItem.Cost,
       ((LensItem.OnHand_R + LensItem.OnHand_L + LensItem.OnHand_P * 2) * LensItem.Cost) AS CostTotal
FROM MaterialGroup MaterialGroup, Materials Materials, MFTypes MFTypes, LensType LensType,
     LensOptions LensOptions, LensItem LensItem, LensMfgr LensMfgr
WHERE (Materials.GroupNum = MaterialGroup.Groupnum)
  AND (MFTypes.MtrlNum = Materials.MtrlNum) AND (MFTypes.GroupNum = Materials.GroupNum)
  AND (LensType.MFnum = MFTypes.MFNum) AND (LensType.Groupnum = MFTypes.GroupNum) AND (LensType.Matlnum = MFTypes.MtrlNum)
  AND (LensOptions.Lnum = LensType.Lnum) AND (LensOptions.MFnum = LensType.MFnum)
  AND (LensOptions.Matlnum = LensType.Matlnum) AND (LensOptions.Groupnum = LensType.Groupnum)
  AND (LensItem.[Option] = LensOptions.Num) AND (LensItem.LensType = LensOptions.Lnum)
  AND (LensItem.MFType = LensOptions.MFnum) AND (LensItem.Material = LensOptions.Matlnum)
  AND (LensItem.MaterialGroup = LensOptions.Groupnum) AND (LensMfgr.num = LensItem.Manufacturer)
  AND ((LensItem.OnHand_R > 0) OR (LensItem.OnHand_L > 0) OR (LensItem.OnHand_P > 0))
ORDER BY MfgrName, MaterialGroupName, MaterialName, LensTypeName, OptionName`;

const MISC_SQL = `
SELECT MI.MiscItemID, MI.SKU, MI.Desc1, MI.Desc2, MI.PriceGroupID, MI.MiscItemGroupID,
       MI.OnHand, MI.Cost, MI.Cost * MI.OnHand AS OHCost
FROM dbo.MiscItems MI
WHERE MI.OnHand <> 0 AND MI.Flags & 1 = 0 AND MI.Flags & 4 = 4
  AND (MI.PriceGroupID IN (5, 11, 16, 23) OR MI.MiscItemGroupID = 83)
ORDER BY MI.Desc1, MI.Desc2`;

const FRESH_SQL = `SELECT MAX(RecordCreated) AS last_stock_tx FROM dbo.StockTransactions`;

// Money to cents without float drift: SQL money arrives as a JS number with at most 4 decimals.
const toCents = value => Math.round(Number(value || 0) * 100);
const sumCents = (rows, field) => rows.reduce((total, row) => total + Math.round(Number(row[field] || 0) * 10000), 0) / 100;
const centsToString = cents => (cents / 100).toFixed(2);

async function readValuation(pool) {
  const lens = (await pool.request().query(LENS_SQL)).recordset;
  const misc = (await pool.request().query(MISC_SQL)).recordset;
  const fresh = (await pool.request().query(FRESH_SQL)).recordset[0];
  return {
    lensRows: lens, miscRows: misc,
    lenses: Math.round(sumCents(lens, "CostTotal")),
    misc: Math.round(sumCents(misc, "OHCost")),
    lastStockTx: fresh?.last_stock_tx ? new Date(fresh.last_stock_tx) : null,
    readAt: new Date()
  };
}

function localParts(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short"
  }).formatToParts(date).map(p => [p.type, p.value]));
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, month: `${parts.year}-${parts.month}`, hour: Number(parts.hour), weekday: parts.weekday };
}

const isWeekday = d => { const w = new Date(d + "T12:00:00Z").getUTCDay(); return w >= 1 && w <= 5; };
function lastWeekdayOf(month) {
  const [y, m] = month.split("-").map(Number);
  for (let day = new Date(Date.UTC(y, m, 0)).getUTCDate(); day > 0; day--) {
    const d = `${month}-${String(day).padStart(2, "0")}`;
    if (isWeekday(d)) return d;
  }
}
function firstWeekdayOf(month) {
  for (let day = 1; day <= 7; day++) { const d = `${month}-0${day}`; if (isWeekday(d)) return d; }
}
function priorMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

// Which month (if any) this run should close, per the accountant: after close on the last working day,
// or first thing on the first working day of the new month.
function closingMonthFor(now, { endHour = 17, morningHour = 9 } = {}) {
  const t = localParts(now);
  if (t.ymd === lastWeekdayOf(t.month) && t.hour >= endHour) return { month: t.month, window: "last working day, after close" };
  if (t.ymd === firstWeekdayOf(t.month) && t.hour < morningHour) return { month: priorMonth(t.month), window: "first working day, before opening" };
  return null;
}

function runChecks({ first, second, previous, now }) {
  const checks = [];
  const add = (name, ok, detail, blocking = true) => checks.push({ name, ok, blocking, detail });
  const today = localParts(now).ymd;
  const lastTx = first.lastStockTx ? localParts(first.lastStockTx).ymd : null;
  add("Innovations data is live", !!lastTx && (Date.now() - first.lastStockTx.getTime()) < 4 * 24 * 3600e3,
    lastTx ? `Last stock transaction ${first.lastStockTx.toISOString()}` : "No stock transactions found");
  add("Totals stable between two reads", !second || (first.lenses === second.lenses && first.misc === second.misc),
    second ? `First ${centsToString(first.lenses)} / ${centsToString(first.misc)}, second ${centsToString(second.lenses)} / ${centsToString(second.misc)}` : "Second read skipped");
  add("Reports returned lines", first.lensRows.length > 0 && first.miscRows.length > 0,
    `${first.lensRows.length} lens lines, ${first.miscRows.length} misc lines`);
  for (const key of ["lenses", "misc"]) {
    const prior = previous?.[key];
    if (!prior) { add(`${key} move vs prior close`, true, "No prior close to compare", false); continue; }
    const swing = (first[key] - prior) / prior;
    add(`${key} move vs prior close`, Math.abs(swing) <= SWING_LIMIT,
      `${(swing * 100).toFixed(1)}% (${centsToString(prior)} to ${centsToString(first[key])})`, false);
  }
  const zeroLens = first.lensRows.filter(r => !Number(r.Cost)).length;
  const zeroMisc = first.miscRows.filter(r => !Number(r.Cost)).length;
  add("Lines with zero cost (info)", true, `${zeroLens} lens, ${zeroMisc} misc, valued at 0 as in the accountant's reports`, false);
  const negMisc = first.miscRows.filter(r => Number(r.OnHand) < 0).length;
  const negLens = first.lensRows.filter(r => r.OnHand_R < 0 || r.OnHand_L < 0 || r.OnHand_P < 0).length;
  add("Lines with negative on hand (info)", true, `${negLens} lens, ${negMisc} misc, counted as in the accountant's reports`, false);
  const blocked = checks.filter(c => c.blocking && !c.ok);
  const warnings = checks.filter(c => !c.blocking && !c.ok);
  return { checks, blocked, warnings, today };
}

function buildReport({ month, previous, current, source }) {
  return calculate({
    month,
    previous: { lenses: centsToString(previous.lenses), misc: centsToString(previous.misc), frames: centsToString(previous.frames || 0) },
    current: { lenses: centsToString(current.lenses), misc: centsToString(current.misc), frames: "" },
    source
  });
}

async function previousClose(appPool, month, seedFile) {
  const prior = priorMonth(month);
  const { recordset } = await appPool.request().input("period", prior).query(
    `SELECT TOP (1) input_json FROM core.inventory_change_runs WHERE period = @period ORDER BY run_id DESC`);
  if (recordset[0]) {
    const { current } = JSON.parse(recordset[0].input_json);
    return { month: prior, from: "saved run", lenses: current.lenses, misc: current.misc, frames: current.frames || 0 };
  }
  if (seedFile && fs.existsSync(seedFile)) {
    const seed = JSON.parse(fs.readFileSync(seedFile, "utf8"))[prior];
    if (seed) return { month: prior, from: "seed file", lenses: toCents(seed.lenses), misc: toCents(seed.misc), frames: toCents(seed.frames || 0) };
  }
  return null;
}

async function saveRun(appPool, report, source, operationId) {
  const sql = require("mssql");
  const input = JSON.stringify({ previous: report.previous, current: report.current, source });
  const result = await appPool.request().input("operation", sql.UniqueIdentifier, operationId)
    .input("period", sql.Char(7), report.month).input("input", sql.NVarChar(2000), input)
    .input("actor", sql.UniqueIdentifier, JOB_USER_ID).query(`
      SET XACT_ABORT ON; BEGIN TRAN;
      IF NOT EXISTS (SELECT 1 FROM core.inventory_change_runs WITH (UPDLOCK, HOLDLOCK) WHERE operation_id = @operation)
        INSERT INTO core.inventory_change_runs (operation_id, period, input_json, created_by_user_id)
        VALUES (@operation, @period, @input, @actor);
      SELECT run_id, created_at FROM core.inventory_change_runs WHERE operation_id = @operation;
      COMMIT;`);
  return result.recordset[0];
}

function csv(rows) {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const cell = v => { const s = v == null ? "" : (v instanceof Date ? v.toISOString() : String(v)); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(","), ...rows.map(r => cols.map(c => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}

function writeBackup(dir, stamp, valuation, summary) {
  fs.mkdirSync(dir, { recursive: true });
  const files = {
    lens: path.join(dir, `${stamp}-lens-on-hand-with-costs.csv`),
    misc: path.join(dir, `${stamp}-wholesale-misc-on-hand-cost.csv`),
    summary: path.join(dir, `${stamp}-summary.json`)
  };
  fs.writeFileSync(files.lens, csv(valuation.lensRows));
  fs.writeFileSync(files.misc, csv(valuation.miscRows));
  fs.writeFileSync(files.summary, JSON.stringify(summary, null, 2));
  return files;
}

module.exports = {
  JOB_USER_ID, SWING_LIMIT, LENS_SQL, MISC_SQL,
  readValuation, runChecks, buildReport, previousClose, saveRun, writeBackup,
  closingMonthFor, lastWeekdayOf, firstWeekdayOf, priorMonth, centsToString, toCents, localParts
};
