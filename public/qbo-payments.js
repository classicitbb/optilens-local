(() => {
  'use strict';
  const root = document.getElementById('qboPaymentWorkspace');
  if (!root) return;
  const $ = (selector) => root.querySelector(selector);
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const labels = { all: 'All', ready: 'Ready for review', needs_review: 'Needs a look', exception: 'Exceptions', matched: 'Matched in QuickBooks' };
  const ISSUES = { missing_innovations: 'Missing in Innovations', missing_quickbooks: 'Missing in QuickBooks', discrepancy: 'Do not agree', failed: 'Failed or stuck', duplicate_risk: 'Possible duplicates' };
  let data = null, scope = 'all', query = '', issueScope = 'all';
  const money = (value) => Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-BB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  function renderFilters() {
    $('[data-payment-lanes]').innerHTML = Object.entries(labels).map(([key, label]) => `<button type="button" class="qbo-lane" data-payment-scope="${key}" aria-pressed="${scope === key}">${label} <strong>${data?.counts[key] ?? '—'}</strong></button>`).join('');
  }
  function renderTable() {
    const rows = (data?.rows || []).filter((r) => (scope === 'all' || r.status === scope) && [r.id, r.customer, r.account, r.method, ...(r.allocations || []).map((a) => a.invoiceNumber)].join(' ').toLowerCase().includes(query));
    $('[data-payment-table]').innerHTML = rows.length ? `<table class="qbo-table"><caption>Innovations receipts compared with QuickBooks — read-only</caption><thead><tr>${['Receipt', 'Date', 'Customer', 'Method', 'Amount', 'Discount', 'Status and evidence'].map((s) => `<th scope="col">${s}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr><th scope="row">${escape(r.id)}</th><td>${escape(r.date)}</td><td>${escape(r.customer)}<br><small>${escape(r.account)}</small></td><td>${escape(r.method)}</td><td class="qbo-num">${money(r.amount)}</td><td class="qbo-num">${money(r.discount)}</td><td><details><summary>${escape(labels[r.status])}</summary><div class="payment-evidence">
      <ul>${r.reasons.map((reason) => `<li>${escape(reason)}</li>`).join('')}</ul>
      <p>Invoices: ${(r.allocations || []).map((a) => `${escape(a.invoiceNumber)} (${money(a.amount)})`).join(', ') || 'None'}</p>
      <p>QuickBooks Payment: ${escape(r.qboPaymentId || 'Not matched')}. Deposits: ${escape(r.qboDepositIds.join(', ') || 'Not matched')}.</p>
      ${r.matchKind === 'historical_candidate' ? '<p>Historical candidate — confirm before linking. No marker has been added.</p>' : ''}
      <p>Proposed memo:</p><pre>${escape(r.memo)}</pre></div></details></td></tr>`).join('')}</tbody></table>` : `<p class="qbo-empty">${data ? (data.rows.length ? 'No receipts match this filter.' : 'No receipts found in this date range.') : 'Choose the receipt dates and compare with QuickBooks.'}</p>`;
  }
  function renderIssues() {
    const box = $('[data-payment-issues]'), found = data?.reconciliation;
    if (!found) { box.innerHTML = ''; return; }
    const shown = found.issues.filter((i) => issueScope === 'all' || i.kind === issueScope);
    const lane = (key, label, count) => `<button type="button" class="qbo-lane" data-issue-scope="${key}" aria-pressed="${issueScope === key}">${label} <strong>${count}</strong></button>`;
    box.innerHTML = `<h4>Needs attention</h4><div class="payment-filter-strip" role="group" aria-label="Reconciliation problems"><div class="qbo-lanes">${lane('all', 'All problems', found.issues.length)}${Object.entries(ISSUES).map(([key, label]) => lane(key, label, found.counts[key])).join('')}</div></div>
      ${shown.length ? `<div class="qbo-table-wrap payment-table-wrap" role="region" aria-label="Reconciliation problems" tabindex="0"><table class="qbo-table"><thead><tr>${['Problem', 'Customer', 'Date', 'Amount', 'OptiLens', 'Innovations', 'QuickBooks', 'What was found', 'Last changed'].map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${shown.map((i) => `<tr><td>${ISSUES[i.kind]}</td><td>${escape(i.customer)}</td><td>${escape(i.date)}</td><td class="qbo-num">${money(i.amount)} ${escape(i.currency || '')}</td><td>${i.receiptId ? `<button type="button" class="qbo-expand" data-open-payment="${escape(i.receiptId)}">${escape(i.number)}</button>` : '—'}</td><td>${escape(i.innovationsPaymentId || '—')}</td><td>${escape(i.qboPaymentId || '—')}</td><td class="payment-found">${(i.detail || []).map(escape).join('<br>')}</td><td>${i.updatedAt ? escape(new Date(i.updatedAt).toLocaleString()) : '—'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="qbo-empty">Nothing here needs attention.</p>'}<h4>Every receipt compared</h4>`;
  }
  function render() { renderFilters(); renderIssues(); renderTable(); }
  async function compare(event) {
    event.preventDefault();
    const button = $('[data-payment-compare]');
    if (button.disabled) return;
    button.disabled = true;
    root.setAttribute('aria-busy', 'true');
    $('[data-payment-notice]').textContent = 'Reading receipts and comparing invoice allocations, payments and deposits…';
    // Clear old evidence so a failed new comparison cannot look current.
    data = null; render();
    try {
      const params = new URLSearchParams(new FormData($('form')));
      const response = await fetch(`/api/automation/qbo-payments/reconciliation?${params}`, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(180000) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Payment comparison failed.');
      data = result;
      $('[data-payment-notice]').textContent = `${result.environment}. Compared ${new Date(result.checkedAt).toLocaleString()}. ${result.notices.join(' ')}${result.comparisonComplete ? '' : ' Comparison incomplete; all receipts are held.'}`;
      render();
    } catch (error) {
      $('[data-payment-notice]').textContent = error.name === 'TimeoutError' ? 'Comparison timed out. Choose fewer receipts or a narrower date range and retry.' : error.message;
    } finally { button.disabled = false; root.removeAttribute('aria-busy'); }
  }
  root.addEventListener('click', (event) => {
    const issue = event.target.closest('[data-issue-scope]');
    if (issue) { issueScope = issue.dataset.issueScope; renderIssues(); $(`[data-issue-scope="${issueScope}"]`).focus(); }
    const open = event.target.closest('[data-open-payment]');
    if (open) document.dispatchEvent(new CustomEvent('payments:open', { detail: open.dataset.openPayment }));
    const button = event.target.closest('[data-payment-scope]');
    if (button) {
      scope = button.dataset.paymentScope;
      root.querySelectorAll('[data-payment-scope]').forEach((tab) => tab.setAttribute('aria-pressed', String(tab === button)));
      renderTable();
    }
  });
  $('[data-payment-search]').addEventListener('input', (event) => { query = event.target.value.toLowerCase().trim(); renderTable(); });
  $('form').addEventListener('submit', compare);
  const today = new Date();
  const calendarDate = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Barbados', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  $('[name="to"]').value = calendarDate(today);
  $('[name="from"]').value = calendarDate(new Date(today.getTime() - 90 * 86400000));
  render();
})();
