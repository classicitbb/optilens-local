"use strict";
// Change in Inventory: review proposal, evidence and the person-approved post to QuickBooks.
// Nothing here runs on a timer. A journal is created in QuickBooks only when an OptiLens admin
// presses "Post to QuickBooks" after ticking that they reviewed the evidence.
// Accounts match the accountant's monthly entries in QuickBooks; their IDs are kept on the host.

const fs = require("fs");
const path = require("path");
const { derive, fail } = require("./change-in-inventory");

const DATA = path.join(__dirname, "..", "data", "inventory-change");
const ACCOUNTS_FILE = path.join(DATA, "qbo-accounts.json");
const LEDGER_FILE = path.join(DATA, "postings.json");
const LOCK_FILE = path.join(DATA, "posting.lock");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_RE = /^20\d\d-(0[1-9]|1[0-2])$/;
const EVIDENCE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(lens-on-hand-with-costs\.csv|wholesale-misc-on-hand-cost\.csv|summary\.json)$/;

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const accounts = () => readJson(ACCOUNTS_FILE, null) || fail("QuickBooks accounts for Change in Inventory are not configured.", 503);
const lastDay = month => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const plusDays = (ymd, days) => new Date(Date.parse(ymd + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10);
const label = month => `Change in Inventory - ${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;
const money = cents => Number((cents / 100).toFixed(2));

function buildJournal(run, acc = accounts()) {
  const report = derive(run.month, run.previous, run.current);
  if (report.change === 0) return { report, payload: null };
  const amount = money(Math.abs(report.change));
  const up = report.change > 0; // stock went up: Dr Inventory, Cr Change in inventory - COS
  const line = (posting, account) => ({
    Amount: amount, DetailType: "JournalEntryLineDetail", Description: label(run.month),
    JournalEntryLineDetail: { PostingType: posting, AccountRef: { value: account.id, name: account.name } }
  });
  const payload = {
    TxnDate: lastDay(run.month), CurrencyRef: { value: "BBD" },
    PrivateNote: `OptiLens Change in Inventory ${run.month} run ${run.runId}`,
    Line: [line(up ? "Debit" : "Credit", acc.inventory), line(up ? "Credit" : "Debit", acc.cost)]
  };
  return { report, payload };
}

// Any journal in QuickBooks that already records this month's change, whether it was keyed by hand or OptiLens posted it.
function matchExisting(month, entries) {
  const want = label(month).toLowerCase();
  const short = `change in inventory - ${MONTHS[Number(month.slice(5)) - 1].slice(0, 3).toLowerCase()}`;
  return entries.filter(je => {
    const text = [je.PrivateNote, ...(je.Line || []).map(l => l.Description)].join(" ").toLowerCase();
    return text.includes(`optilens change in inventory ${month}`) ||
      ((text.includes(want) || text.includes(short)) && text.includes(month.slice(0, 4)));
  }).map(je => ({ id: je.Id, docNumber: je.DocNumber || null, date: je.TxnDate,
    total: (je.Line || []).filter(l => l.JournalEntryLineDetail?.PostingType === "Debit").reduce((s, l) => s + Number(l.Amount || 0), 0) }));
}

function evidenceFor(run) {
  const m = /backup data\/inventory-change\/(\d{4}-\d{2})\/([0-9T-]+)/.exec(run.source || "");
  if (!m) return { kind: /Imported from [^,]*workbook/.test(run.source || "") ? "workbook" : "manual", files: [], summary: null };
  const dir = path.join(DATA, m[1]);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.startsWith(m[2]) && EVIDENCE_RE.test(f)) : [];
  const summaryFile = files.find(f => f.endsWith("summary.json"));
  return { kind: "scheduled", month: m[1], files, summary: summaryFile ? readJson(path.join(dir, summaryFile), null) : null };
}

function readEvidence(month, file) {
  if (!MONTH_RE.test(month || "") || !EVIDENCE_RE.test(file || "")) throw fail("Choose a valid evidence file.");
  const full = path.join(DATA, month, file);
  if (!fs.existsSync(full)) throw fail("That evidence file is not on this computer.", 404);
  return { name: file, content: fs.readFileSync(full, "utf8") };
}

function postedLocally(month) { return (readJson(LEDGER_FILE, []) || []).filter(p => p.month === month); }
function recordLocally(entry) {
  const all = readJson(LEDGER_FILE, []) || [];
  all.push(entry);
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(LEDGER_FILE + ".tmp", JSON.stringify(all, null, 2));
  fs.renameSync(LEDGER_FILE + ".tmp", LEDGER_FILE);
}

function createService({ latestRun, qbo, audit = async () => {}, productionApplyEnabled = () => true, loadAccounts = accounts }) {
  async function quickBooksEntries(month) {
    const config = await qbo.accessConfig();
    const q = await qbo.qboQuery(config, `SELECT * FROM JournalEntry WHERE TxnDate >= '${month}-01' AND TxnDate <= '${plusDays(lastDay(month), 10)}' MAXRESULTS 500`);
    return { config, entries: q.JournalEntry || [] };
  }

  async function proposal(month) {
    if (!MONTH_RE.test(month || "")) throw fail("Choose a valid reporting month.");
    const run = await latestRun(month);
    if (!run) throw fail(`No saved calculation for ${month}.`, 404);
    const acc = loadAccounts();
    const { report, payload } = buildJournal(run, acc);
    let existing = [], quickBooksError = null;
    try { existing = matchExisting(month, (await quickBooksEntries(month)).entries); }
    catch (e) { quickBooksError = e.message; }
    const local = postedLocally(month);
    const blockers = [];
    if (!payload) blockers.push("The valuation did not change, so there is nothing to post.");
    if (existing.length) blockers.push("QuickBooks already has a Change in Inventory journal for this month.");
    if (local.length) blockers.push("OptiLens already posted this month.");
    if (quickBooksError) blockers.push("QuickBooks could not be checked: " + quickBooksError);
    if (run.checksStatus === "BLOCKED") blockers.push("The scheduled run's checks did not pass.");
    return { month, run: { runId: run.runId, source: run.source, savedAt: run.savedAt },
      opening: report.opening, closing: report.closing, change: report.change, previous: report.previous, current: report.current,
      journal: payload ? { date: payload.TxnDate, memo: payload.Line[0].Description,
        lines: payload.Line.map(l => ({ account: l.JournalEntryLineDetail.AccountRef.name, accountId: l.JournalEntryLineDetail.AccountRef.value,
          debit: l.JournalEntryLineDetail.PostingType === "Debit" ? l.Amount : 0, credit: l.JournalEntryLineDetail.PostingType === "Credit" ? l.Amount : 0 })) } : null,
      evidence: evidenceFor(run), existing, postedByOptiLens: local, blockers, canPost: blockers.length === 0 };
  }

  async function post({ month, runId, reviewed }, actorUserId) {
    if (reviewed !== true) throw fail("Tick that you reviewed the evidence and agree with the journal.");
    if (fs.existsSync(LOCK_FILE) && Date.now() - fs.statSync(LOCK_FILE).mtimeMs < 5 * 60e3) throw fail("A post is already in progress. Wait a minute and refresh.", 409);
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(LOCK_FILE, String(process.pid));
    try {
      const view = await proposal(month);
      if (String(view.run.runId) !== String(runId)) throw fail("A newer calculation was saved for this month. Review it again before posting.", 409);
      if (!view.canPost) throw fail(view.blockers.join(" "), 409);
      const run = await latestRun(month);
      const { payload } = buildJournal(run, loadAccounts());
      const config = await qbo.accessConfig();
      if (config.environment === "production" && !productionApplyEnabled()) throw fail("QuickBooks production posting is switched off on this server.", 409);
      // Re-check QuickBooks immediately before the write.
      const again = matchExisting(month, (await quickBooksEntries(month)).entries);
      if (again.length) throw fail("QuickBooks already has a Change in Inventory journal for this month.", 409);
      const pending = { month, runId: run.runId, actorUserId, startedAt: new Date().toISOString(), status: "sending" };
      recordLocally(pending);
      let created;
      try { created = (await qbo.qboRequest(config, "/journalentry?minorversion=65", { method: "POST", body: payload })).JournalEntry; }
      catch (e) {
        recordLocally({ ...pending, status: "uncertain", error: e.message, at: new Date().toISOString() });
        throw fail("QuickBooks did not confirm the journal. Check QuickBooks before trying again: " + e.message, 502);
      }
      const done = { ...pending, status: "posted", quickBooksId: created.Id, docNumber: created.DocNumber || null, amount: payload.Line[0].Amount, at: new Date().toISOString() };
      recordLocally(done);
      await audit({ moduleCode: "automation", actorUserId, eventType: "automation.change_in_inventory.posted", entityType: "InventoryChangeRun", entityId: String(run.runId), eventData: done }).catch(() => {});
      return done;
    } finally { fs.rmSync(LOCK_FILE, { force: true }); }
  }

  return { proposal, post, readEvidence };
}

module.exports = { buildJournal, matchExisting, evidenceFor, readEvidence, createService, label, lastDay };
