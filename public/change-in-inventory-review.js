(() => {
  "use strict";
  // Change in Inventory: review the evidence and the proposed QuickBooks journal, then post it on a person's say-so.
  const root = document.querySelector("[data-inventory-review]");
  const tab = document.querySelector('[data-tab="change-in-inventory"]');
  if (!root || !tab) return;
  const base = "/api/automation/change-in-inventory";
  const $ = s => root.querySelector(s);
  const status = $("[data-review-status]"), body = $("[data-review-body]"), monthInput = $("[data-review-month]");
  const fmt = new Intl.NumberFormat("en-BB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = cents => fmt.format(cents / 100);
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
  const table = (cols, rows) => {
    const t = el("table", null, "qbo-table"); const h = t.createTHead().insertRow();
    cols.forEach(c => { const th = el("th", c); th.scope = "col"; h.append(th); });
    const tb = t.createTBody();
    rows.forEach(r => { const tr = tb.insertRow(); r.forEach(v => { const td = tr.insertCell(); if (v instanceof Node) td.append(v); else td.textContent = v; }); });
    return t;
  };
  async function api(path, payload) {
    const opts = { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(60000) };
    if (payload) Object.assign(opts, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const res = await fetch(base + path, opts);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Request failed (" + res.status + ").");
    return json;
  }
  function download(month, file) {
    return async () => {
      try {
        const { name, content } = await api("/evidence?month=" + encodeURIComponent(month) + "&file=" + encodeURIComponent(file));
        const a = el("a"); a.href = URL.createObjectURL(new Blob([content], { type: name.endsWith(".csv") ? "text/csv" : "application/json" }));
        a.download = name; document.body.append(a); a.click(); a.remove();
      } catch (e) { status.textContent = e.message; }
    };
  }
  function render(p) {
    const parts = [];
    parts.push(el("h5", "1. Valuation for " + p.month));
    parts.push(table(["", "Prior close", "This close"], [
      ["Lenses", money(p.previous.lenses), money(p.current.lenses)],
      ["Miscellaneous (frames included)", money(p.previous.misc), money(p.current.misc)],
      ["Frames, if separate", money(p.previous.frames), money(p.current.frames)],
      ["Total", money(p.opening), money(p.closing)]]));
    parts.push(el("p", "Change: " + money(p.change) + " BBD (" + (p.change > 0 ? "stock went up" : p.change < 0 ? "stock went down" : "no change") + ")."));
    parts.push(el("h5", "2. Evidence"));
    parts.push(el("p", "Source: " + p.run.source + " · saved " + new Date(p.run.savedAt).toLocaleString("en-BB", { timeZone: "America/Barbados" })));
    const ev = p.evidence;
    if (ev.kind === "scheduled") {
      parts.push(el("p", "Figures come from the Innovations reports the accountant uses: Lens Inventory \u2018On Hand with Costs\u2019 (sum of cost total) and \u2018Wholesale Misc Items with on hand cost\u2019 (sum of on-hand cost), read twice a minute apart."));
      if (ev.summary?.checks) parts.push(table(["Check", "Result", "Detail"], ev.summary.checks.map(c => [c.name, c.ok ? "Passed" : (c.blocking ? "Failed" : "Review"), c.detail])));
      const row = el("div", null, "inventory-change-actions");
      ev.files.forEach(f => { const b = el("button", f.includes("lens") ? "Download lens report lines" : f.includes("misc") ? "Download misc report lines" : "Download run summary", "button"); b.type = "button"; b.addEventListener("click", download(ev.month, f)); row.append(b); });
      parts.push(row);
    } else if (ev.kind === "workbook") parts.push(el("p", "Figures were imported from the accountant's Change in Inventory workbook, taken from the same two Innovations reports. No line-level report is stored for this month."));
    else parts.push(el("p", "Figures were entered by hand on this page. Check them against the valuation report named in the source."));
    parts.push(el("h5", "3. Already in QuickBooks"));
    parts.push(p.existing.length ? table(["QuickBooks entry", "Number", "Date", "Amount (BBD)"], p.existing.map(x => [x.id, x.docNumber || "\u2014", x.date, fmt.format(x.total)]))
      : el("p", "No Change in Inventory journal found in QuickBooks for this month."));
    parts.push(el("h5", "4. Proposed QuickBooks journal"));
    if (p.journal) {
      parts.push(el("p", "Journal entry dated " + p.journal.date + ", memo \u2018" + p.journal.memo + "\u2019, in BBD."));
      parts.push(table(["Account", "Debit (BBD)", "Credit (BBD)"], p.journal.lines.map(l => [l.account, l.debit ? fmt.format(l.debit) : "\u2014", l.credit ? fmt.format(l.credit) : "\u2014"])));
    } else parts.push(el("p", "No journal is needed."));
    if (p.blockers.length) { const ul = el("ul"); p.blockers.forEach(b => ul.append(el("li", b))); const box = el("div"); box.setAttribute("role", "alert"); box.append(el("p", "Posting is not available:"), ul); parts.push(box); }
    if (p.journal) {
      const label = el("label"); const box = document.createElement("input"); box.type = "checkbox"; box.disabled = !p.canPost;
      label.append(box, " Based on the evidence above and the calculation from it, I agree this is the entry I would make in QuickBooks.");
      const post = el("button", "Post to QuickBooks", "button"); post.type = "button"; post.disabled = true;
      box.addEventListener("change", () => { post.disabled = !box.checked || !p.canPost; });
      post.addEventListener("click", async () => {
        post.disabled = true; box.disabled = true; status.textContent = "Posting to QuickBooks\u2026";
        try {
          const done = await api("/post", { month: p.month, runId: p.run.runId, reviewed: true });
          status.textContent = "Posted to QuickBooks as journal " + (done.docNumber || done.quickBooksId) + " for " + fmt.format(done.amount) + " BBD.";
          await open(p.month, true);
        } catch (e) { status.textContent = e.message; post.disabled = !box.checked; box.disabled = !p.canPost; }
      });
      parts.push(el("h5", "5. Approve"), label, post);
    }
    if (p.postedByOptiLens.length) parts.push(table(["Posted by OptiLens", "Status", "QuickBooks entry"], p.postedByOptiLens.map(x => [new Date(x.at || x.startedAt).toLocaleString("en-BB", { timeZone: "America/Barbados" }), x.status, x.docNumber || x.quickBooksId || "\u2014"])));
    body.replaceChildren(...parts); body.hidden = false;
  }
  async function open(month, keepStatus) {
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) { status.textContent = "Choose the month to review."; return; }
    if (!keepStatus) status.textContent = "Loading the evidence and checking QuickBooks\u2026";
    try { render(await api("/proposal?month=" + encodeURIComponent(month))); if (!keepStatus) status.textContent = ""; }
    catch (e) { body.hidden = true; status.textContent = e.message; }
  }
  $("[data-review-open]").addEventListener("click", () => open(monthInput.value));
  tab.addEventListener("click", async () => {
    if (monthInput.value) return;
    try { const s = await api(""); if (s.months?.[0]) monthInput.value = s.months[0].month; } catch { /* the main panel shows the error */ }
  });
})();
