(() => {
  'use strict';
  const root = document.getElementById('paymentsDesk');
  if (!root) return;
  const API = '/api/automation/qbo-payments';
  const captureDialog = document.getElementById('paymentCapture');
  const detailDialog = document.getElementById('paymentDetail');
  const form = captureDialog.querySelector('form');
  const $ = (selector, from = root) => from.querySelector(selector);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (value, currency) => (value == null ? '—' : `${Number(value).toLocaleString('en-BB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${esc(currency)}` : ''}`);
  const toCents = (value) => (/^\d+(\.\d{1,2})?$/.test(String(value).trim()) ? Math.round(Number(value) * 100) : null);
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Barbados', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  // crypto.randomUUID is missing on plain-http LAN addresses.
  const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const STATES = {
    captured: ['Needs a customer', 'attention'], awaiting_match: ['Awaiting match', 'attention'], ready_for_review: ['Ready for review', 'ready'],
    posting_innovations: ['Posting to Innovations', 'ready'], posted_innovations: ['Posted in Innovations', 'new'], synced_quickbooks: ['Synced to QuickBooks', 'posted'],
    exception: ['Exception', 'exception'], cancelled: ['Cancelled', 'new']
  };
  const EVENTS = { captured: 'Recorded', customer_set: 'Customer chosen', allocations_saved: 'Invoices matched', approved_for_innovations: 'Approved for Innovations', innovations_retry: 'Sent to Innovations again', verified_in_innovations: 'Found and verified in Innovations', linked_to_innovations: 'Linked to an Innovations receipt', exception_raised: 'Exception raised', withdrawn: 'Withdrawn from posting', cancelled: 'Cancelled', synced_to_quickbooks: 'Recorded in QuickBooks' };
  const pill = (state) => `<span class="qbo-pill" data-tone="${STATES[state]?.[1] || 'new'}">${esc(STATES[state]?.[0] || state)}</span>`;
  let queue = null, scope = 'all', query = '', current = null, matching = null, opener = 0;

  async function api(path, body) {
    const response = await fetch(`${API}${path}`, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(90000),
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The request failed. Try again.');
    return result;
  }
  const problemText = (error) => (error.name === 'TimeoutError' ? 'No answer yet. It may still have gone through, so refresh before trying again.' : error.message);
  // One action at a time per dialog; a double click cannot send twice.
  async function busy(host, work) {
    if (host.getAttribute('aria-busy') === 'true') return;
    host.setAttribute('aria-busy', 'true');
    const controls = [...host.querySelectorAll('button:not([data-close])')].filter((b) => !b.disabled);
    controls.forEach((b) => { b.disabled = true; });
    try { await work(); }
    finally { controls.forEach((b) => { b.disabled = false; }); host.removeAttribute('aria-busy'); }
  }
  const say = (host, text, tone = '') => { const node = host.querySelector('[data-message]'); node.textContent = text; node.dataset.tone = tone; };

  /* Queue */
  function renderQueue() {
    const counts = queue?.counts || {};
    const lanes = [['all', 'All', queue ? queue.rows.length : '—'], ...Object.entries(STATES).filter(([key]) => key !== 'cancelled').map(([key, [label]]) => [key, label, queue ? counts[key] || 0 : '—'])];
    $('[data-lanes]').innerHTML = lanes.map(([key, label, count]) => `<button type="button" class="qbo-lane" data-scope="${key}" ${key === 'exception' ? 'data-tone="exception"' : ''} aria-pressed="${scope === key}">${label} <strong>${count}</strong></button>`).join('');
    const rows = (queue?.rows || []).filter((r) => (scope === 'all' || r.state === scope) && [r.number, r.customer, r.account, r.method, r.reference, r.innovationsPaymentId, r.amount].join(' ').toLowerCase().includes(query));
    $('[data-table]').innerHTML = rows.length ? `<table class="qbo-table"><thead><tr>${['Payment', 'Date', 'Customer', 'Method', 'Received', 'On invoices', 'Status', 'Innovations', 'QuickBooks'].map((h, i) => `<th scope="col"${i === 4 || i === 5 ? ' class="qbo-num"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr class="qbo-row">
      <td><button type="button" class="qbo-expand" data-open="${esc(r.key)}">${esc(r.number)}</button><small>${r.origin === 'walk_in' ? 'Walk-in' : 'Entered in Innovations'}</small></td>
      <td>${esc(r.date)}</td><td class="qbo-customer">${esc(r.customer)}<small>${esc(r.account || 'No account yet')}</small></td><td>${esc(r.method)}</td>
      <td class="qbo-num">${money(r.amount, r.currency)}</td><td class="qbo-num">${money(r.allocated)}</td>
      <td>${pill(r.state)}${r.problem ? `<small class="payment-problem">${esc(r.problem)}</small>` : ''}</td>
      <td>${esc(r.innovationsPaymentId || '—')}</td><td>${esc(r.qboPaymentId || '—')}</td></tr>`).join('')}</tbody></table>`
      : `<p class="qbo-empty">${!queue ? 'Loading payments…' : queue.rows.length ? 'No payments match this filter.' : 'No payments in the last 30 days.'}</p>`;
  }
  async function loadQueue(note) {
    try {
      queue = await api('/queue');
      $('[data-record]').hidden = !queue.can.capture;
      $('[data-check-all]').hidden = !queue.can.capture || !(queue.counts.posting_innovations > 0);
      document.querySelector('[data-payment-view="compare"]').hidden = !queue.can.compare;
      const off = [queue.posting.enabled ? '' : 'Posting to Innovations is switched off on this server.', queue.quickbooks.enabled ? '' : 'Sending payments to QuickBooks is switched off on this server.'];
      say(root, [note, ...off, ...queue.notices].filter(Boolean).join(' '));
    } catch (error) { queue ??= { rows: [], counts: {}, can: {}, posting: {}, quickbooks: { missing: [] } }; say(root, problemText(error), 'error'); }
    renderQueue();
  }

  /* Customer search, shared by the capture form and the "needs a customer" step */
  function customerSearch(host, onPick) {
    const input = host.querySelector('[data-customer-search]'), list = host.querySelector('[data-customer-results]');
    let timer, request = 0;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const id = ++request, search = input.value.trim();
      if (search.length < 2) { list.innerHTML = ''; return; }
      timer = setTimeout(async () => {
        let html;
        try {
          const { customers } = await api(`/customers?search=${encodeURIComponent(search)}`);
          html = customers.length ? customers.map((c) => `<li><button type="button" data-pick='${esc(JSON.stringify(c))}'>${esc(c.name)} <small>${esc(c.account)} · ${esc(c.currency || 'no currency set')}</small></button></li>`).join('') : '<li>No active customer matches.</li>';
        } catch (error) { html = `<li>${esc(problemText(error))}</li>`; }
        if (id === request) list.innerHTML = html;
      }, 250);
    });
    list.addEventListener('click', (event) => { const pick = event.target.closest('[data-pick]'); if (pick) { request++; list.innerHTML = ''; input.value = ''; onPick(JSON.parse(pick.dataset.pick)); } });
  }

  /* Capture */
  let captureKey = null, customer = null;
  function chooseCustomer(value) {
    customer = value;
    $('[data-chosen]', form).hidden = !value;
    $('[data-chosen-name]', form).textContent = value ? `${value.name} (${value.account})` : '';
    $('[data-find]', form).hidden = Boolean(value) || form.elements.isNewCustomer.checked;
    form.elements.isNewCustomer.closest('label').hidden = Boolean(value);
    if (value?.currency) form.elements.currency.value = value.currency;
    form.elements.currency.disabled = Boolean(value?.currency);
    if (value && !form.elements.payerName.value) form.elements.payerName.value = value.name;
  }
  function syncCapture() {
    const method = form.elements.methodCode.value, fresh = form.elements.isNewCustomer.checked;
    $('[data-fee]', form).hidden = method !== '3';
    if (method !== '3') form.elements.processorFee.value = '';
    form.elements.reference.required = method !== '2';
    form.elements.payerContact.required = fresh;
    $('[data-find]', form).hidden = Boolean(customer) || fresh;
  }
  function openCapture() {
    form.reset(); captureKey = newKey(); chooseCustomer(null);
    form.elements.paymentDate.value = today(); form.elements.paymentDate.max = today();
    $('[data-customer-results]', form).innerHTML = '';
    say(form, ''); syncCapture(); captureDialog.showModal();
  }
  form.addEventListener('change', syncCapture);
  $('[data-change-customer]', form).addEventListener('click', () => { chooseCustomer(null); syncCapture(); $('[data-customer-search]', form).focus(); });
  customerSearch(form, chooseCustomer);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!customer && !form.elements.isNewCustomer.checked) { say(form, 'Choose the customer, or tick “New customer”.', 'error'); return; }
    busy(form, async () => {
      say(form, 'Recording…');
      const value = (name) => form.elements[name].value.trim();
      try {
        const { receipt, created } = await api('/receipts', { captureKey, receivedConfirmed: form.elements.receivedConfirmed.checked, customerId: customer?.customerId ?? null, isNewCustomer: form.elements.isNewCustomer.checked,
          payerName: value('payerName'), payerContact: value('payerContact'), amount: value('amount'), currency: form.elements.currency.value, paymentDate: value('paymentDate'), methodCode: Number(value('methodCode')),
          reference: value('reference'), processorFee: value('processorFee') || null, invoiceHint: value('invoiceHint'), note: value('note') });
        captureDialog.close();
        await loadQueue(created ? `${receipt.number} recorded.` : `${receipt.number} was already recorded.`);
        await openReceipt(receipt.receiptId);
      } catch (error) { say(form, problemText(error), 'error'); }
    });
  });

  /* Detail */
  const fact = (label, value, wide) => (value ? `<div${wide ? ' class="qbo-fact-wide"' : ''}><dt>${label}</dt><dd>${value}</dd></div>` : '');
  const button = (action, label, secondary) => `<button type="button" class="button ${secondary ? 'secondary' : 'primary'}" data-action="${action}">${label}</button>`;
  function matchingHtml(receipt) {
    if (!matching) return '<p>Loading open invoices…</p>';
    if (matching.error) return `<p class="qbo-error">${esc(matching.error)}</p>${button('reload', 'Try again', true)}`;
    const saved = new Map(receipt.allocations.map((a) => [a.invoiceId, a.amount]));
    const chosen = saved.size ? saved : new Map(matching.suggestion.allocations.map((a) => [a.invoiceId, a.amount]));
    const gone = receipt.allocations.filter((a) => !matching.invoices.some((i) => i.invoiceId === a.invoiceId)).map((a) => a.invoiceId);
    const basis = { named: 'Filled in from the invoice numbers given at the counter.', exact: 'Filled in because one open invoice has exactly this balance.', full_balance: 'Filled in because this pays the whole account balance.', none: '' }[matching.suggestion.basis];
    const hint = saved.size ? '' : [basis, matching.suggestion.note, basis && 'Check it before saving.'].filter(Boolean).join(' ');
    return `<h4>Invoices this payment covers</h4>${hint ? `<p>${esc(hint)}</p>` : ''}${gone.length ? `<p class="qbo-error">No longer open: ${esc(gone.join(', '))}. Match again.</p>` : ''}
      <div class="qbo-table-wrap payment-match-table">${matching.invoices.length ? `<table class="qbo-table"><thead><tr><th scope="col">Invoice</th><th scope="col">Date</th><th scope="col">Patient</th><th scope="col" class="qbo-num">Owing</th><th scope="col" class="qbo-num">Held by others</th><th scope="col" class="qbo-num">Apply</th></tr></thead><tbody>${matching.invoices.map((i) => `<tr><td>${i.invoiceId}</td><td>${esc(i.date)}</td><td>${esc(i.patient)}</td><td class="qbo-num">${money(i.amountDue)}</td><td class="qbo-num">${i.reserved === '0.00' ? '—' : money(i.reserved)}</td>
        <td class="qbo-num"><input inputmode="decimal" data-invoice="${i.invoiceId}" data-available="${i.available}" aria-label="Apply to invoice ${i.invoiceId}" value="${esc(chosen.get(i.invoiceId) || '')}"><button type="button" class="qbo-expand" data-fill="${i.invoiceId}" aria-label="Apply as much as possible to invoice ${i.invoiceId}">Fill</button></td></tr>`).join('')}</tbody></table>` : '<p class="qbo-empty">This account has no open invoices.</p>'}</div>
      <p class="payment-total" data-total aria-live="polite"></p>
      <label data-reason hidden>Why is some left unapplied? <input name="unappliedReason" maxlength="300" value="${esc(receipt.unappliedReason || '')}" placeholder="For example: deposit on next order"></label>
      <div class="qbo-fix">${button('save-match', 'Save match')}${matching.invoices.length ? button('oldest', 'Fill oldest first', true) + button('clear', 'Clear', true) : ''}</div>`;
  }
  function stepHtml({ receipt, instructions, candidates }) {
    const { can, posting, quickbooks } = queue;
    const parts = [];
    const similar = candidates?.length ? `<div class="payment-callout" data-tone="attention"><h4>Similar receipts already in Innovations</h4><ul>${candidates.map((c) => `<li>Receipt ${esc(c.id)}, ${esc(c.date)}, ${money(c.amount)}, ${esc(c.method)}, reference ${esc(c.reference || 'none')}. ${c.differences.length ? `Not the same: ${esc(c.differences.join(' '))}` : `Everything agrees. ${can.approve ? `<button type="button" class="qbo-expand" data-link="${esc(c.id)}">This is the same payment</button>` : ''}`}</li>`).join('')}</ul>${receipt.state === 'ready_for_review' && can.approve ? button('post-anyway', 'It is a different payment: approve anyway', true) : ''}</div>` : '';
    if (receipt.state === 'captured' && can.capture) parts.push('<h4>Choose the Innovations customer</h4><p>For a new customer, create the account in Innovations first, then find it here.</p><label>Find customer <input type="search" data-customer-search autocomplete="off" placeholder="Name or account number"></label><ul class="payment-results" data-customer-results></ul>');
    if (['awaiting_match', 'ready_for_review'].includes(receipt.state) && can.capture) parts.push(matchingHtml(receipt));
    if (receipt.state === 'ready_for_review') parts.push(`<div class="payment-callout"><h4>Approve for Innovations</h4>${!can.approve ? '<p>Someone who can manage Automation needs to approve this payment.</p>' : !posting.enabled ? '<p>Posting is switched off on this server, so the payment waits here.</p>' : `<p>${posting.automatic ? 'OptiLens will send exactly this payment, then read it back.' : 'You will get the exact entry to key into Innovations. OptiLens then reads it back.'}</p>${button('post', 'Approve payment')}`}</div>`);
    if (instructions) parts.push(`<div class="payment-callout"><h4>Enter this once in Innovations</h4><p>Innovations has no way for OptiLens to add a receipt, so key it there exactly as shown. The reference is how OptiLens finds it.</p><dl class="qbo-facts">${fact('Reference', `<strong class="payment-reference">${esc(instructions.reference)}</strong>`)}${fact('Account', `${esc(instructions.account)}<br>${esc(instructions.customer)}`)}${fact('Date', esc(instructions.date))}${fact('Method', esc(instructions.method))}${fact('Amount', money(instructions.amount, instructions.currency))}${fact('Leave unapplied', Number(instructions.unapplied) ? money(instructions.unapplied) : '')}${fact('Apply to invoices', instructions.allocations.map((a) => `${a.invoiceId}: ${money(a.amount)}`).join('<br>'), true)}</dl></div>`);
    if (['posting_innovations', 'exception', 'posted_innovations', 'synced_quickbooks'].includes(receipt.state) && can.capture) parts.push(`<div class="qbo-fix">${button('check', 'Check Innovations')}${posting.automatic && receipt.state === 'exception' && !receipt.innovationsPaymentId && can.approve ? button('retry', 'Send again', true) : ''}</div>`);
    if (similar) parts.push(similar);
    if (['posting_innovations', 'exception'].includes(receipt.state) && !receipt.innovationsPaymentId && can.approve) parts.push(`<details><summary>Entered without the reference?</summary><div class="qbo-fix"><label>Innovations receipt number <input name="innovationsPaymentId" inputmode="numeric"></label>${button('link', 'Link receipt', true)}</div></details>`);
    if (receipt.state === 'posted_innovations' || (receipt.state === 'exception' && receipt.innovationsPaymentId)) parts.push(quickbooksHtml(can, quickbooks));
    if (['posting_innovations', 'exception'].includes(receipt.state) && can.approve) parts.push(`<details><summary>Stop posting this payment</summary><p>Sends it back to matching. Not possible while Innovations still holds it.</p>${button('withdraw', 'Return to matching', true)}</details>`);
    if (['captured', 'awaiting_match', 'ready_for_review', 'exception'].includes(receipt.state) && can.capture) parts.push(`<details><summary>Cancel this payment</summary><div class="qbo-fix"><label>Reason <input name="cancelReason" maxlength="300"></label>${button('cancel', 'Cancel payment', true)}</div></details>`);
    return parts.join('');
  }
  const quickbooksHtml = (can, qb) => `<div class="payment-callout"><h4>QuickBooks</h4>${!qb.enabled ? '<p>Sending payments to QuickBooks is switched off on this server.</p>' : qb.missing.length ? `<p>Not set up yet: ${esc(qb.missing.join(', '))}.</p>` : can.approve ? `<p>Checks QuickBooks first, and records the payment only if it is not there.</p>${button('quickbooks', 'Send to QuickBooks')}` : '<p>Someone who can manage Automation can send this to QuickBooks.</p>'}</div>`;
  function renderDetail() {
    const r = current.receipt, body = $('[data-body]', detailDialog);
    $('h3', detailDialog).textContent = `${r.number} · ${r.customerName || r.payerName}`;
    body.innerHTML = `<p>${pill(r.state)}</p>${r.problemDetail ? `<p class="qbo-error">${esc(r.problemDetail)}</p>` : ''}
      <dl class="qbo-facts">${fact('Received', money(r.amount, r.currency))}${fact('On invoices', r.allocations.length ? money(r.allocations.reduce((sum, a) => sum + toCents(a.amount), 0) / 100) : '')}${fact('Unapplied', r.unappliedAmount == null ? '' : `${money(r.unappliedAmount)}${r.unappliedReason ? `<br>${esc(r.unappliedReason)}` : ''}`)}${fact('Processor fee (not deducted)', r.processorFee == null ? '' : money(r.processorFee))}
      ${fact('Date', esc(r.paymentDate))}${fact('Method', esc({ 1: 'Cheque', 2: 'Cash', 3: 'Credit card', 4: 'Direct debit' }[r.methodCode]))}${fact('Reference', esc(r.reference))}${fact('Payer', `${esc(r.payerName)}${r.payerContact ? `<br>${esc(r.payerContact)}` : ''}`)}${fact('Invoices given', esc(r.invoiceHint))}${fact('Innovations receipt', esc(r.innovationsPaymentId))}${fact('QuickBooks payment', r.qboPaymentId ? `${esc(r.qboPaymentId)}${r.qboDepositId ? `, deposit ${esc(r.qboDepositId)}` : ''}` : '')}${fact('Note', esc(r.note), true)}
      ${['awaiting_match', 'ready_for_review'].includes(r.state) && queue.can.capture ? '' : fact('Matched invoices', r.allocations.map((a) => `${a.invoiceId}: ${money(a.amount)}`).join('<br>'), true)}</dl>
      <div class="payment-step">${stepHtml(current)}</div>
      <details class="payment-history"><summary>History (${r.history.length})</summary><ol>${r.history.map((h) => `<li><time>${esc(new Date(h.at).toLocaleString())}</time> ${esc(EVENTS[h.event] || h.event)}${h.actor ? `, ${esc(h.actor)}` : ''}${h.detail?.text || h.detail?.reason ? `: ${esc(h.detail.text || h.detail.reason)}` : ''}</li>`).join('')}</ol></details>`;
    if (r.state === 'captured' && queue.can.capture) customerSearch(body, (c) => act('customer', { customerId: c.customerId }, `Customer set to ${c.name}.`));
    updateTotal();
  }
  function updateTotal() {
    const node = $('[data-total]', detailDialog);
    if (!node) return;
    const inputs = [...detailDialog.querySelectorAll('[data-invoice]')];
    let total = 0, wrong = false;
    for (const input of inputs) {
      const amount = input.value.trim() ? toCents(input.value) : 0;
      const bad = amount === null || amount > toCents(input.dataset.available);
      input.setAttribute('aria-invalid', String(bad)); wrong ||= bad; total += amount || 0;
    }
    const left = toCents(current.receipt.amount) - total;
    node.dataset.tone = wrong || left < 0 ? 'error' : '';
    node.textContent = wrong ? 'An amount is not valid, or is more than the invoice still owes.' : left < 0 ? `${money(-left / 100)} more than was received.` : `${money(total / 100)} applied, ${money(left / 100)} left unapplied.`;
    $('[data-reason]', detailDialog).hidden = wrong || left <= 0;
    $('[data-action="save-match"]', detailDialog).disabled = wrong || left < 0;
  }
  async function loadMatching() {
    const id = current.receipt.receiptId, token = opener;
    matching = null;
    if (!['awaiting_match', 'ready_for_review'].includes(current.receipt.state) || !queue.can.capture) return;
    renderDetail();
    let result;
    try { result = await api(`/receipts/${id}/matching`); } catch (error) { result = { error: problemText(error) }; }
    if (token === opener) matching = result;
  }
  async function show(result) { current = result; await loadMatching(); renderDetail(); }
  async function openReceipt(id) {
    const token = ++opener;
    $('h3', detailDialog).textContent = 'Loading…'; $('[data-body]', detailDialog).innerHTML = ''; say(detailDialog, '');
    if (!detailDialog.open) detailDialog.showModal();
    try { const result = await api(`/receipts/${id}`); if (token === opener) await show(result); } catch (error) { if (token === opener) say(detailDialog, problemText(error), 'error'); }
  }
  function openInnovations(row) {
    opener++; current = null; matching = null;
    $('h3', detailDialog).textContent = `Innovations receipt ${row.innovationsPaymentId} · ${row.customer}`; say(detailDialog, '');
    $('[data-body]', detailDialog).innerHTML = `<p>${pill(row.state)}</p>${row.problem ? `<p class="qbo-error">${esc(row.problem)}</p>` : ''}<p>Entered directly in Innovations. OptiLens never posts it back there.</p>
      <dl class="qbo-facts">${fact('Received', money(row.amount, row.currency))}${fact('Discount given', row.discount ? money(row.discount) : '')}${fact('On invoices', money(row.allocated))}${fact('Date', esc(row.date))}${fact('Method', esc(row.method))}${fact('Reference', esc(row.reference))}${fact('Account', esc(row.account))}${fact('QuickBooks payment', esc(row.qboPaymentId))}${fact('Invoices', row.allocations.map((a) => `${esc(a.invoiceNumber)}: ${money(a.amount)}`).join('<br>'), true)}</dl>
      ${row.state === 'synced_quickbooks' ? '' : quickbooksHtml(queue.can, queue.quickbooks)}`;
    detailDialog.dataset.innovations = row.innovationsPaymentId;
    detailDialog.showModal();
  }
  const OUTCOMES = { similar_found: 'Not approved yet. Innovations already has something similar: check it below.', awaiting_entry: 'Approved. Enter it in Innovations now, then press Check Innovations.', verified: 'Found in Innovations, and every detail agrees.', not_found: 'Not in Innovations yet.', exception: 'This payment needs attention.', unchanged: 'Nothing to check yet.' };
  const act = (action, extra = {}, done) => busy(detailDialog, async () => {
    say(detailDialog, 'Working…');
    try {
      const result = await api(`/receipts/${current.receipt.receiptId}/${action}`, { version: current.receipt.version, ...extra });
      await loadQueue(); await show(result);
      say(detailDialog, done || OUTCOMES[result.outcome] || 'Saved.', result.outcome === 'exception' ? 'error' : '');
    } catch (error) { say(detailDialog, problemText(error), 'error'); }
  });
  const sendToQuickBooks = () => busy(detailDialog, async () => {
    const id = current?.receipt.innovationsPaymentId || detailDialog.dataset.innovations;
    say(detailDialog, 'Checking QuickBooks…');
    try {
      const result = await api(`/innovations/${id}/quickbooks`, {});
      await loadQueue();
      if (result.receipt) await show(result);
      else { const row = queue.rows.find((r) => r.innovationsPaymentId === id); if (row) { detailDialog.close(); openInnovations(row); } }
      const text = { posted: 'Recorded in QuickBooks and read back.', matched: 'Already in QuickBooks. Nothing was added.', held: `Held: ${(result.reasons || []).join(' ')}`, disabled: 'Sending to QuickBooks is switched off.', failed: result.error || 'QuickBooks did not confirm. Send again: it will not create a second payment.' }[result.status] || result.status;
      say(detailDialog, text, ['held', 'failed'].includes(result.status) ? 'error' : '');
    } catch (error) { say(detailDialog, problemText(error), 'error'); }
  });
  function fill(allocations) {
    const amounts = new Map(allocations.map((a) => [String(a.invoiceId), a.amount]));
    detailDialog.querySelectorAll('[data-invoice]').forEach((input) => { input.value = amounts.get(input.dataset.invoice) || ''; });
    updateTotal();
  }
  const field = (name) => $(`[name="${name}"]`, detailDialog)?.value.trim() || '';
  // Approval covers the saved match, so what is on screen must be what was saved.
  function approve(extra) {
    const saved = new Map(current.receipt.allocations.map((a) => [String(a.invoiceId), toCents(a.amount)]));
    const inputs = [...detailDialog.querySelectorAll('[data-invoice]')];
    const changed = inputs.some((i) => (toCents(i.value) || 0) !== (saved.get(i.dataset.invoice) || 0)) || (inputs.length && field('unappliedReason') !== (current.receipt.unappliedReason || ''));
    if (changed) say(detailDialog, 'You changed the match. Save it before approving.', 'error'); else act('post', extra);
  }
  const ACTIONS = {
    reload: () => busy(detailDialog, () => show(current)),
    oldest: () => fill(matching.oldestFirst.allocations), clear: () => fill([]),
    'save-match': () => act('allocations', { allocations: [...detailDialog.querySelectorAll('[data-invoice]')].filter((i) => toCents(i.value)).map((i) => ({ invoiceId: Number(i.dataset.invoice), amount: i.value.trim() })), unappliedReason: field('unappliedReason') || null }, 'Match saved.'),
    post: () => approve(), 'post-anyway': () => approve({ acceptSimilar: true }), check: () => act('check'), retry: () => act('retry'),
    link: () => (/^\d{1,9}$/.test(field('innovationsPaymentId')) ? act('link', { innovationsPaymentId: field('innovationsPaymentId') }) : say(detailDialog, 'Type the Innovations receipt number.', 'error')),
    withdraw: () => act('withdraw', {}, 'Returned to matching.'), cancel: () => act('cancel', { reason: field('cancelReason') }, 'Payment cancelled.'), quickbooks: sendToQuickBooks
  };
  detailDialog.addEventListener('input', (event) => { if (event.target.matches('[data-invoice]')) updateTotal(); });
  detailDialog.addEventListener('click', (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.action) ACTIONS[target.dataset.action]?.();
    if (target.dataset.link) act('link', { innovationsPaymentId: target.dataset.link });
    if (target.dataset.fill) {
      const input = $(`[data-invoice="${target.dataset.fill}"]`, detailDialog);
      const others = [...detailDialog.querySelectorAll('[data-invoice]')].filter((i) => i !== input).reduce((sum, i) => sum + (toCents(i.value) || 0), 0);
      const amount = Math.min(toCents(input.dataset.available), Math.max(0, toCents(current.receipt.amount) - others));
      input.value = amount ? (amount / 100).toFixed(2) : ''; updateTotal();
    }
  });
  for (const dialog of [captureDialog, detailDialog]) dialog.addEventListener('click', (event) => { if (event.target.closest('[data-close]')) dialog.close(); });

  root.addEventListener('click', (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.scope) { scope = target.dataset.scope; renderQueue(); $(`[data-scope="${scope}"]`).focus(); }
    if (target.dataset.open) { const row = queue.rows.find((r) => r.key === target.dataset.open); if (row.origin === 'walk_in') openReceipt(row.key); else openInnovations(row); }
    if (target.matches('[data-record]')) openCapture();
    if (target.matches('[data-refresh]')) busy(root, () => loadQueue());
    if (target.matches('[data-check-all]')) busy(root, async () => { try { const { checked, verified } = await api('/check-posting', {}); await loadQueue(`Checked ${checked}: ${verified} found in Innovations.`); } catch (error) { say(root, problemText(error), 'error'); } });
  });
  $('[data-search]').addEventListener('input', (event) => { query = event.target.value.toLowerCase().trim(); renderQueue(); });

  /* Queue and comparison share the tab */
  const views = { desk: root, compare: document.getElementById('qboPaymentWorkspace') };
  document.querySelectorAll('[data-payment-view]').forEach((tab) => tab.addEventListener('click', () => {
    for (const [name, panel] of Object.entries(views)) panel.hidden = name !== tab.dataset.paymentView;
    document.querySelectorAll('[data-payment-view]').forEach((item) => item.setAttribute('aria-pressed', String(item === tab)));
  }));
  document.addEventListener('payments:open', (event) => openReceipt(event.detail));
  // Only read Innovations once someone actually opens the Payments tab.
  const panel = document.getElementById('payments');
  let loaded = false;
  const start = () => { if (!panel.hidden && !loaded) { loaded = true; loadQueue(); } };
  new MutationObserver(start).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  renderQueue(); start();
})();
