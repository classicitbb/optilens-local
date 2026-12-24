(() => {
  "use strict";
  const root = document.querySelector("#change-in-inventory");
  const tab = document.querySelector('[data-tab="change-in-inventory"]');
  if (!root || !tab) return;
  const $ = selector => root.querySelector(selector);
  const base = "/api/automation/change-in-inventory";
  const form = $("#inventoryChangeForm");
  const save = $("[data-inventory-save]");
  const preview = $("[data-inventory-preview]");
  const revisions = $("[data-inventory-revisions]");
  const status = $("[data-inventory-status]");
  const keys = ["lenses", "misc", "frames"];
  const formatter = new Intl.NumberFormat("en-BB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = cents => formatter.format(cents / 100);
  let pending = null, months = [], busy = false, opened = false;
  const el = (tag, value) => {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  };
  async function request(path = "", body) {
    const options = { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(20000) };
    if (body) Object.assign(options, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const res = await fetch(base + path, options);
    const json = await res.json();
    if (!res.ok) throw new Error(res.status === 403 ? "Only an OptiLens administrator can access inventory valuations." : (json.error || "Unable to open inventory calculations."));
    return json;
  }
  function table(columns, rows) {
    const t = el("table", ""); t.className = "qbo-table";
    const head = t.createTHead().insertRow();
    columns.forEach(col => { const th = el("th", col); th.scope = "col"; head.append(th); });
    const tbody = t.createTBody();
    for (const row of rows) {
      const tr = tbody.insertRow();
      for (const value of row) {
        const td = tr.insertCell();
        if (typeof value === "object") td.append(value);
        else td.textContent = value;
      }
    }
    return t;
  }
  function priorMonth(value) {
    const [year, month] = value.split("-").map(Number);
    return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
  }
  function openingWarning(result) {
    const saved = months.find(r => r.month === priorMonth(result.month));
    if (!saved || saved.closing === result.opening) return null;
    const node = el("p", "Check the prior close: it differs from the saved " + saved.month + " close of " + money(saved.closing) + " BBD by " + money(result.opening - saved.closing) + " BBD.");
    node.setAttribute("role", "alert");
    return node;
  }
  function renderPreview(result) {
    preview.replaceChildren(el("h4", "Journal preview"),
      el("p", "Prior close: " + money(result.opening) + " · Current close: " + money(result.closing) + " · Change: " + money(result.change) + " BBD"),
      result.journal.length ? table(["Account", "Debit (BBD)", "Credit (BBD)"], result.journal.map(line => [line.account, line.debit ? money(line.debit) : "—", line.credit ? money(line.credit) : "—"]))
        : el("p", "The valuation is unchanged. No journal would be needed."),
      el("p", "This is the whole change in valuation, including any difference that receipts, usage, counts and cost changes do not explain. It has not been reconciled to stock movements. Investigate and get accounting approval before posting it."));
    const warning = openingWarning(result);
    if (warning) preview.prepend(warning);
    preview.hidden = false;
  }
  function invalidate() {
    pending = null;
    save.disabled = true;
    preview.hidden = true;
  }
  function body() {
    const f = new FormData(form);
    const read = p => Object.fromEntries(keys.map(k => [k, f.get(p + "-" + k)]));
    return { month: f.get("month"), source: f.get("source"), previous: read("previous"), current: read("current") };
  }
  async function refresh() {
    const data = await request();
    months = data.months;
    $("[data-inventory-stats]").textContent = months.length
      ? "Latest " + data.recentCount + " saved months: " + data.increases + " increases · " + data.decreases + " decreases · " + data.unchanged + " unchanged."
      : "No calculations saved yet.";
    $("[data-inventory-history]").replaceChildren(...(months.length ? [table(["Month", "Prior close", "Closing value", "Change (BBD)", "Revisions"], months.map(r => {
      const b = el("button", "View");
      b.type = "button";
      b.setAttribute("aria-label", "View saved revisions for " + r.month);
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          const { revisions: rows } = await request("?month=" + encodeURIComponent(r.month));
          revisions.replaceChildren(el("h4", "Saved revisions: " + r.month),
            table(["Saved (Barbados)", "Source reference", "Prior close", "Closing value", "Change (BBD)"], rows.map(item => [
              new Date(item.savedAt).toLocaleString("en-BB", { timeZone: "America/Barbados" }),
              item.source, money(item.opening), money(item.closing), money(item.change)])));
          revisions.hidden = false;
        } catch (e) { status.textContent = e.message; }
        finally { b.disabled = false; }
      });
      return [r.month, money(r.opening), money(r.closing), money(r.change), b];
    }))] : []));
  }
  tab.addEventListener("click", async () => {
    if (opened) return;
    opened = true;
    try { await refresh(); }
    catch (e) { status.textContent = e.message; opened = false; }
  });
  form.addEventListener("input", invalidate);
  $("[data-inventory-prior]").addEventListener("click", () => {
    if (busy || !/^20\d\d-(0[1-9]|1[0-2])$/.test(form.elements.month.value)) {
      status.textContent = "Choose the reporting month first."; return;
    }
    const prior = priorMonth(form.elements.month.value);
    const saved = months.find(r => r.month === prior);
    if (!saved) { status.textContent = "No saved calculation for " + prior + ". Enter the prior close from its valuation report."; return; }
    for (const key of keys) form.elements["previous-" + key].value = (saved.current[key] / 100).toFixed(2);
    invalidate();
    status.textContent = "Loaded " + prior + " closing amounts. Check them against the valuation report.";
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    invalidate(); busy = true; status.textContent = "Calculating…";
    const input = body();
    try {
      const result = await request("/preview", input);
      if (JSON.stringify(input) !== JSON.stringify(body())) { status.textContent = "Inputs changed. Preview again."; return; }
      pending = { ...input, operationId: crypto.randomUUID() };
      renderPreview(result); save.disabled = false;
      status.textContent = "Preview only. Nothing has been posted.";
    } catch (e) { status.textContent = e.message; }
    finally { busy = false; }
  });
  save.addEventListener("click", async () => {
    if (!pending || busy) return;
    busy = true; save.disabled = true;
    status.textContent = "Saving calculation…";
    try {
      await request("", pending);
      pending = null;
      status.textContent = "Calculation saved. Nothing was posted to QuickBooks.";
      revisions.hidden = true;
      try { await refresh(); } catch { status.textContent += " Reopen the page to refresh history."; }
    } catch (e) { status.textContent = e.message; save.disabled = !pending; }
    finally { busy = false; }
  });
})();
