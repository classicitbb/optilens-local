(() => {
  const state = { orders: [], current: null, pollTimer: null, submissionReturnTimer: null, customerTimer: null, selectedCustomer: null, canWrite: false, canRelease: false, userId: null, username: "", catalog: null, coatings: null, lensLabels: {}, lensCombos: {}, images: {}, pdDerived: new Set(), edTouched: false, mode: "photo", voice: emptyVoice(), frequentCustomers: null, bulk: { items: [], uploading: false, batchId: null }, batch: null, batchTimer: null };
  const $ = (selector) => document.querySelector(selector);
  const screens = [...document.querySelectorAll(".screen")];
  const pathLabels = {
    "patient.name": "Patient name",
    "patient.reference": "Patient reference",
    "prescription.od.sphere": "OD sphere",
    "prescription.od.cylinder": "OD cylinder",
    "prescription.od.axis": "OD axis",
    "prescription.od.add": "OD ADD",
    "prescription.od.prism": "OD prism",
    "prescription.od.base": "OD base",
    "prescription.os.sphere": "OS sphere",
    "prescription.os.cylinder": "OS cylinder",
    "prescription.os.axis": "OS axis",
    "prescription.os.add": "OS ADD",
    "prescription.os.prism": "OS prism",
    "prescription.os.base": "OS base",
    "pd.type": "PD type",
    "pd.binocular": "Binocular PD",
    "pd.od": "OD PD",
    "pd.os": "OS PD",
    "pd.nearOd": "Near OD PD",
    "pd.nearOs": "Near OS PD",
    "pd.nearBinocular": "Near binocular PD",
    "lensRequest.lensType": "Lens type",
    "lensRequest.materialGroup": "Material group",
    "lensRequest.design": "Lens design",
    "lensRequest.material": "Lens material",
    "lensRequest.option": "Lens option",
    "lensRequest.coating": "Lens coating",
    "lensRequest.coatingSku": "Lens coating",
    "lensRequest.catalogAlias": "Active lens",
    "frame.status": "Frame workflow",
    "frame.model": "Frame model",
    "frame.color": "Frame color",
    "frame.a": "Frame A",
    "frame.b": "Frame B",
    "frame.dbl": "Frame DBL",
    "frame.ed": "Frame ED",
    "frame.segHeightOd": "OD OC height",
    "frame.segHeightOs": "OS OC height"
  };

  async function init() {
    try {
      const auth = await api("/api/auth/me");
      state.userId = auth.user?.userId || null;
      state.username = auth.user?.username || auth.user?.displayName || "";
      state.canWrite = (auth.user?.permissions || []).includes("rx-capture.write");
      state.canRelease = (auth.user?.permissions || []).includes("rx-capture.release");
      state.isAdmin = (auth.user?.permissions || []).includes("platform.admin");
      $("#newRxButton").hidden = !state.canWrite;
      $("#saveReviewButton").hidden = !state.canWrite;
      wireEvents();
      restoreBatch();
      await loadOrders();
    } catch (error) {
      if (error.status !== 401) showNotice(error.message, true);
    }
  }

  function wireEvents() {
    $("#newRxButton").addEventListener("click", () => showScreen("captureScreen"));
    $("#refreshOrdersButton").addEventListener("click", loadOrders);
    $("#ordersSearch").addEventListener("input", searchOrders);
    document.querySelectorAll("[data-back]").forEach((button) => button.addEventListener("click", () => returnToRecentOrders()));
    // Camera, gallery, drag-and-drop and paste all fill the one image; the latest wins.
    document.querySelectorAll("[data-image-input]").forEach((input) => input.addEventListener("change", () => {
      const file = input.files[0];
      input.value = "";
      if (file) setImage(file);
    }));
    wireImageDropZone();
    wireBulkUpload();
    wireSiteSettings();
    $("#manualEntryButton").addEventListener("click", startManualEntry);
    document.querySelectorAll("[data-mode]").forEach((button) => {
      button.addEventListener("click", () => switchMode(button.dataset.mode));
      button.addEventListener("keydown", modeSwitchKeys);
    });
    $("#recordButton").addEventListener("click", toggleRecording);
    document.addEventListener("keydown", captureShortcuts);
    window.addEventListener("beforeunload", warnUnsavedDictation);
    $("#customerSearch").addEventListener("focus", showFrequentCustomers);
    renderSegmentBoxes();
    $("#labLensButton").addEventListener("click", chooseLabLenses);
    document.querySelectorAll('[name="eyeMode"]').forEach((radio) => radio.addEventListener("change", () => {
      fieldForPath("prescription.eyeMode").value = radio.value;
      renderEyeMode();
      runValidation();
      renderIssues(currentDraft());
    }));
    $("#ownLensButton").addEventListener("click", chooseOwnLenses);
    document.querySelectorAll("[data-clear-section]").forEach((button) => button.addEventListener("click", () => clearSection(button.dataset.clearSection)));
    $("#customerSearch").addEventListener("input", searchCustomers);
    $("#customerSearch").addEventListener("keydown", customerSearchKeys);
    $("#customerSearch").addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== $("#customerSearch")) renderCustomerResults([]); }, 150));
    window.addEventListener("scroll", positionCustomerResults, true);
    window.addEventListener("resize", positionCustomerResults);
    $("#captureForm").addEventListener("submit", submitCapture);
    // The review form has no submit button, so Enter never saves by accident;
    // saving and submitting are explicit (buttons or Ctrl+S / Ctrl+Enter).
    $("#reviewForm").addEventListener("submit", (event) => event.preventDefault());
    $("#reviewForm").addEventListener("keydown", advanceOnEnter);
    $("#reviewForm").addEventListener("focusin", (event) => revealReviewField(event.target));
    window.visualViewport?.addEventListener("resize", () => revealReviewField(document.activeElement));
    $("#saveReviewButton").addEventListener("click", saveReview);
    $("#reprocessButton").addEventListener("click", reprocess);
    document.querySelectorAll("[data-discard]").forEach((button) => button.addEventListener("click", discardOrder));
    $("#submitOrderButton").addEventListener("click", submitOrder);
    $("#retryReleaseButton").addEventListener("click", retryRelease);
    $("#addMeasurementsButton").addEventListener("click", () => {
      state.measurementsOpened = true;
      renderFrameState();
      fieldForPath("frame.a").focus();
    });
    document.addEventListener("keydown", reviewShortcuts);
    // Every dropdown uses the website's combo list; Enter on a pick moves on.
    document.querySelectorAll("#reviewForm select").forEach((select) => window.RxCombo.select(select, { onAdvance: (field) => focusNextField(field), keepOpenOnScroll: true }));
    document.querySelectorAll("[data-lens]").forEach((input) => {
      const key = input.dataset.lens;
      state.lensCombos[key] = window.RxCombo.combo(input, {
        keepOpenOnScroll: true,
        items: () => state.lensLabels[key] || [],
        allItems: () => [...new Set(lensMatches({}, null).map((item) => lensValue(item, key)))].sort(compareLensValues(key)),
        pinned: key === "design" ? isOwnLensDesign : undefined,
        onAdvance: (field) => focusNextField(field),
        synonyms: LENS_SHORTHAND
      });
      input.addEventListener("input", () => onLensInput(input.dataset.lens));
      input.addEventListener("change", () => onLensCommit(input.dataset.lens));
    });
    document.querySelectorAll("[data-path]").forEach((input) => {
      const update = (event) => {
        if (["patient.name", "patient.reference"].includes(input.dataset.path) && !event.isComposing) uppercaseInputValue(input);
        resolveIssue(input.dataset.path);
        if (input.dataset.path === "frame.status") renderFrameState();
        if (event.type === "input" && /^pd\.(?:binocular|od|os)$/.test(input.dataset.path)) syncPd(input.dataset.path);
        if (event.type === "input" && /^frame\.(?:a|b|ed)$/.test(input.dataset.path)) syncEd(input.dataset.path);
        runValidation(event.type !== "input");
      };
      input.addEventListener("input", update);
      input.addEventListener("change", update);
      if (["patient.name", "patient.reference"].includes(input.dataset.path)) {
        input.addEventListener("compositionend", () => uppercaseInputValue(input));
      }
      if (input.tagName === "INPUT" && !input.readOnly) {
        input.addEventListener("blur", () => {
          const formatted = window.RxValidation.formatField(input.dataset.path, input.value);
          if (formatted !== input.value) input.value = formatted;
          runValidation();
        });
      }
    });
  }

  async function loadOrders() {
    const query = $("#ordersSearch").value.trim();
    const params = new URLSearchParams({ limit: query ? "100" : "30" });
    if (query) params.set("q", query);
    if (state.batch && $("#batchOnly").checked) { params.set("batch", state.batch.id); params.set("limit", "300"); }
    const payload = await api(`/api/rx-capture/orders?${params}`);
    // A slower earlier response must not overwrite results for newer text.
    if ($("#ordersSearch").value.trim() !== query) return;
    state.orders = payload.orders || [];
    const list = $("#ordersList");
    list.replaceChildren(...state.orders.map((order) => orderButton(order)));
    $("#ordersEmpty").textContent = query ? `No orders match "${query}".` : "No RX captures yet.";
    $("#ordersEmpty").hidden = state.orders.length > 0;
    updateNextReady();
  }

  let ordersSearchTimer = null;
  function searchOrders() {
    clearTimeout(ordersSearchTimer);
    ordersSearchTimer = setTimeout(() => loadOrders().catch((error) => showNotice(error.message, true)), 250);
  }

  function orderRow(order, onClick = () => openOrder(order.id)) {
    const row = document.createElement("tr");
    row.className = "order-row";
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `Open ${order.patientName || "prescription"}`);
    const patient = document.createElement("strong");
    patient.textContent = order.patientName || order.fileName || "Patient not identified";
    if (!order.patientName) patient.className = "is-unidentified";
    const patientCell = document.createElement("td");
    const accountCell = document.createElement("td");
    accountCell.className = "order-meta";
    accountCell.textContent = order.customer?.account || "Not assigned";
    const rxNumberCell = document.createElement("td");
    rxNumberCell.className = "order-meta order-rx-number";
    rxNumberCell.textContent = rxNumberLabel(order);
    const lensCell = document.createElement("td");
    lensCell.className = "order-lens orders-lens-column";
    lensCell.textContent = selectedLensLabel(order);
    const capturedByCell = document.createElement("td");
    capturedByCell.className = "order-meta order-captured-by";
    capturedByCell.textContent = capturedByLabel(order);
    const status = document.createElement("span");
    status.className = "status-pill";
    status.dataset.status = order.status;
    status.textContent = statusLabel(order.status);
    const dateCell = document.createElement("td");
    dateCell.className = "order-meta";
    dateCell.textContent = formatDate(order.createdAt);
    const statusCell = document.createElement("td");
    statusCell.append(status);
    // Narrow screens drop the Captured by column; the name carries it instead.
    const byline = document.createElement("small");
    byline.className = "order-byline";
    byline.textContent = `by ${capturedByLabel(order)}`;
    patientCell.append(patient, byline);
    row.append(patientCell, accountCell, rxNumberCell, lensCell, capturedByCell, dateCell, statusCell);
    // The row is the requested single action. Avoid a nested button, which
    // creates two competing interactive targets for assistive technology.
    row.addEventListener("click", onClick);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onClick();
      }
    });
    return row;
  }

  function orderButton(order, onClick) {
    return orderRow(order, onClick);
  }

  // Orders are shared across authorised users; show who captured each one.
  function capturedByLabel(order) {
    return order.createdByUsername || order.createdByDisplayName || "Unknown";
  }

  function selectedLensLabel(order) {
    const request = order.normalizedOrder?.lensRequest;
    if (!request?.catalogAlias) return "Not selected";
    return [request.material, request.lensType, request.style, request.option].filter(Boolean).join(" · ") || "Selected lens";
  }

  function rxNumberLabel(order) {
    const match = String(order.generatedFilename || "").match(/^(\d+)_/);
    return match ? match[1] : "Not assigned";
  }

  function setImage(file) {
    if (!isImageOrPdf(file)) return showNotice("That file is not an image or PDF. Choose a photo, screenshot, scan or PDF of the prescription.", true);
    // A pasted or dropped image while dictating means the employee wants Photo.
    if (state.mode === "voice") {
      switchMode("photo");
      if (state.mode !== "photo") return;
    }
    state.images.primary = file;
    $("#globalStatus").hidden = true;
    $("#clipboardOffer").hidden = true;
    previewFile("primary");
  }

  const isPdf = (file) => file.type === "application/pdf" || (!file.type && /\.pdf$/i.test(file.name || ""));
  const isImageOrPdf = (file) => file.type.startsWith("image/") || isPdf(file);

  // Clipboard images arrive unnamed (or as "image.png"); name them by time.
  function pastedFile(blob) {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const extension = (blob.type.split("/")[1] || "png").replace("jpeg", "jpg");
    return new File([blob], `pasted-image-${stamp}.${extension}`, { type: blob.type || "image/png" });
  }

  const canReadClipboard = () => window.isSecureContext && typeof navigator.clipboard?.read === "function";

  async function readClipboardImage() {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((value) => value.startsWith("image/"));
      if (type) return pastedFile(await item.getType(type));
    }
    return null;
  }

  async function pasteFromClipboard() {
    try {
      const file = await readClipboardImage();
      if (file) setImage(file);
      else showNotice("The clipboard has no image. Copy a picture or take a screenshot, then paste again.", true);
    } catch {
      showNotice("The browser blocked clipboard access. Press Ctrl+V, or right-click the prescription card and choose Paste.", true);
    }
  }

  // Once clipboard access has been allowed (the Paste image button asks), a
  // freshly copied picture or screenshot is offered when this screen opens or
  // the window regains focus. Never asks for permission by itself.
  async function offerClipboardImage() {
    if (!canReadClipboard() || !$("#captureScreen").classList.contains("active") || state.images.primary) return;
    try {
      const permission = await navigator.permissions.query({ name: "clipboard-read" });
      if (permission.state !== "granted") return;
      const file = await readClipboardImage();
      const signature = file && `${file.type}:${file.size}`;
      if (!file || signature === state.clipboardSeen) return;
      state.clipboardSeen = signature;
      state.clipboardOffer = file;
      $("#clipboardOfferPreview").src = await fileToDataUrl(file);
      $("#clipboardOffer").hidden = false;
    } catch { /* no permission API or clipboard access: paste still works */ }
  }

  // The prescription card accepts a dropped image file and a pasted image
  // (Ctrl+V anywhere on this screen, or right-click / long-press -> Paste on the card).
  function wireImageDropZone() {
    const zone = $("#imageDropZone");
    const captureActive = () => $("#captureScreen").classList.contains("active");
    const ordersActive = () => $("#ordersScreen").classList.contains("active");
    const imageFrom = (items) => [...(items || [])].find((item) => item.kind === "file" && (item.type.startsWith("image/") || item.type === "application/pdf"))?.getAsFile() || null;
    let depth = 0;
    zone.addEventListener("dragenter", (event) => { event.preventDefault(); depth += 1; zone.classList.add("dragging"); });
    zone.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove("dragging"); });
    zone.addEventListener("dragover", (event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; });
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      depth = 0;
      zone.classList.remove("dragging");
      const dropped = [...(event.dataTransfer?.files || [])];
      if (dropped.length > 1) return openBulk(dropped);
      const file = dropped[0] || imageFrom(event.dataTransfer?.items);
      if (file) setImage(file);
    });
    // A file dropped beside the card must not navigate away from the form.
    window.addEventListener("dragover", (event) => { if (captureActive() || ordersActive()) event.preventDefault(); });
    window.addEventListener("drop", (event) => { if (captureActive() || ordersActive()) event.preventDefault(); });
    document.addEventListener("paste", (event) => {
      if (!captureActive()) return;
      const file = imageFrom(event.clipboardData?.items);
      if (!file) return;
      event.preventDefault();
      setImage(file.name && file.name !== "image.png" || isPdf(file) ? file : pastedFile(file));
    });
    $("#pasteImageButton").hidden = !canReadClipboard();
    $("#pasteImageButton").addEventListener("click", pasteFromClipboard);
    $("#useClipboardImage").addEventListener("click", () => { if (state.clipboardOffer) setImage(state.clipboardOffer); });
    $("#dismissClipboardImage").addEventListener("click", () => { $("#clipboardOffer").hidden = true; });
    window.addEventListener("focus", offerClipboardImage);
  }

  // ---- Site settings (administrators) -----------------------------------------
  // Lab number, operator, agent name and the Innovations folders for this site.
  // A blank field uses the built-in default, shown as the placeholder.
  function wireSiteSettings() {
    $("#siteSettingsButton").hidden = !state.isAdmin;
    $("#siteSettingsButton").addEventListener("click", openSiteSettings);
    $("#settingsForm").addEventListener("submit", saveSiteSettings);
    $("#settingsCheck").addEventListener("click", checkSiteFolders);
    if (state.isAdmin) reminderForSiteSettings();
  }

  // A licensed site cannot submit until its own lab details are saved; tell
  // the administrator on the first screen rather than on the first failed submit.
  async function reminderForSiteSettings() {
    try {
      const view = await api("/api/rx-capture/site-settings");
      if (view.missingForRelease?.length) showNotice("Site settings are not saved yet. Open Site settings and enter the lab number, remote operator and Innovations incoming folder before submitting any order.", true);
    } catch { /* the settings screen reports its own errors */ }
  }

  async function openSiteSettings() {
    try {
      const view = await api("/api/rx-capture/site-settings");
      renderSiteSettings(view);
      showScreen("settingsScreen");
    } catch (error) {
      showNotice(error.message, true);
    }
  }

  function renderSiteSettings(view) {
    const container = $("#settingsFields");
    container.replaceChildren(...view.fields.map((field) => {
      const label = document.createElement("label");
      label.textContent = field.label;
      const input = document.createElement("input");
      input.name = field.key;
      input.maxLength = field.max;
      input.autocomplete = "off";
      input.value = view.saved[field.key] || "";
      input.placeholder = view.effective[field.key] ? `Default: ${view.effective[field.key]}` : "Not set";
      if (field.key === "incomingFolder" && view.incomingFromVault) input.title = "The Credentials Vault entry overrides this value.";
      label.append(input);
      return label;
    }));
    $("#settingsVaultNote").hidden = !view.incomingFromVault;
    const missing = view.missingForRelease || [];
    const note = $("#settingsMissing");
    note.hidden = missing.length === 0;
    note.textContent = missing.length ? "Still needed before this site can submit to Innovations: lab number, remote operator and incoming folder." : "";
    $("#settingsCheckResult").hidden = true;
  }

  async function saveSiteSettings(event) {
    event.preventDefault();
    const settings = Object.fromEntries([...$("#settingsForm").querySelectorAll("input[name]")].map((input) => [input.name, input.value.trim()]));
    const button = $("#settingsSave");
    button.disabled = true;
    try {
      const view = await api("/api/rx-capture/site-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings })
      });
      renderSiteSettings(view);
      showNotice("Site settings saved.");
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  async function checkSiteFolders() {
    const list = $("#settingsCheckResult");
    const button = $("#settingsCheck");
    button.disabled = true;
    try {
      const { folders } = await api("/api/rx-capture/site-settings/check", { method: "POST" });
      list.replaceChildren(...folders.map((folder) => {
        const item = document.createElement("li");
        const ok = folder.configured && folder.exists && folder.writable;
        item.dataset.ok = String(ok);
        item.textContent = !folder.configured ? `${folder.label}: not set`
          : ok ? `${folder.label}: reachable and writable`
            : `${folder.label}: ${folder.exists ? "not writable" : "not found"}${folder.error ? ` (${folder.error})` : ""}`;
        return item;
      }));
      list.hidden = false;
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  // ---- Bulk upload ------------------------------------------------------------
  // Drag 10 to 100 PDFs or images onto Recent orders or onto the New prescription
  // drop area. Each file is uploaded as its own order for the customer picked
  // here, queued on the server, read a few at a time, and listed as Ready to
  // submit when finished. A person still reviews every order before it is sent.
  const BATCH_STORAGE_KEY = "optilens.rxCapture.batch";

  function wireBulkUpload() {
    const zone = $("#bulkDropZone");
    let zoneDepth = 0;
    zone.addEventListener("dragenter", (event) => { event.preventDefault(); zoneDepth += 1; zone.classList.add("dragging"); });
    zone.addEventListener("dragleave", () => { zoneDepth = Math.max(0, zoneDepth - 1); if (!zoneDepth) zone.classList.remove("dragging"); });
    zone.addEventListener("dragover", (event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; });
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      zoneDepth = 0;
      zone.classList.remove("dragging");
      addBulkFiles(event.dataTransfer?.files);
    });
    $("#bulkFiles").addEventListener("change", (event) => {
      const files = [...event.target.files];
      event.target.value = "";
      addBulkFiles(files);
    });
    $("#bulkClear").addEventListener("click", () => resetBulk());
    $("#bulkUploadButton").addEventListener("click", () => openBulk([]));

    // Recent orders is a drop target too: dropping files there opens the bulk
    // list, where the customer is chosen before anything is uploaded.
    const panel = document.querySelector(".orders-panel");
    let panelDepth = 0;
    const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
    panel.addEventListener("dragenter", (event) => { if (!hasFiles(event)) return; event.preventDefault(); panelDepth += 1; panel.classList.add("dragging"); });
    panel.addEventListener("dragleave", () => { panelDepth = Math.max(0, panelDepth - 1); if (!panelDepth) panel.classList.remove("dragging"); });
    panel.addEventListener("dragover", (event) => { if (!hasFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; });
    panel.addEventListener("drop", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      panelDepth = 0;
      panel.classList.remove("dragging");
      if (!state.canWrite) return showNotice("You do not have permission to create RX Capture orders.", true);
      openBulk(event.dataTransfer.files);
    });

    $("#batchDismiss").addEventListener("click", dismissBatch);
    $("#batchOnly").addEventListener("change", () => loadOrders().catch((error) => showNotice(error.message, true)));
    $("#nextReadyButton").addEventListener("click", openNextReady);
  }

  // Opens the capture screen in bulk mode and adds any dropped files.
  function openBulk(files) {
    showScreen("captureScreen");
    if (!switchMode("bulk")) return;
    if (files && files.length) addBulkFiles(files);
    else renderBulk();
  }

  function addBulkFiles(files) {
    const { accepted, rejected } = window.RxBulk.acceptFiles(files, state.bulk.items);
    state.bulk.items.push(...accepted);
    renderBulk();
    if (rejected.length) {
      const shown = rejected.slice(0, 3).map((item) => `${item.name} (${item.reason})`).join("; ");
      showNotice(`${rejected.length} file${rejected.length === 1 ? " was" : "s were"} not added: ${shown}${rejected.length > 3 ? "…" : ""}`, true);
    }
  }

  function resetBulk() {
    state.bulk = { items: [], uploading: false, batchId: null };
    renderBulk();
  }

  const BULK_STATE_LABELS = { ready: "Ready", uploading: "Uploading…", queued: "Queued", duplicate: "Already uploaded", error: "Failed" };

  function renderBulk() {
    const items = state.bulk.items;
    const list = $("#bulkList");
    list.replaceChildren(...items.map((item) => {
      const row = document.createElement("li");
      row.className = "bulk-item";
      row.dataset.status = item.status;
      const name = document.createElement("span");
      name.className = "bulk-name";
      name.textContent = item.file.name;
      const size = document.createElement("small");
      size.textContent = window.RxBulk.formatSize(item.file.size);
      const status = document.createElement("span");
      status.className = "bulk-state";
      status.textContent = BULK_STATE_LABELS[item.status] || item.status;
      if (item.message && ["duplicate", "error"].includes(item.status)) status.title = item.message;
      row.append(name, size, status);
      if (item.status === "ready" && !state.bulk.uploading) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "bulk-remove";
        remove.setAttribute("aria-label", `Remove ${item.file.name}`);
        remove.textContent = "×";
        remove.addEventListener("click", () => { state.bulk.items = state.bulk.items.filter((entry) => entry !== item); renderBulk(); });
        row.append(remove);
      }
      return row;
    }));
    const counts = window.RxBulk.countItems(items);
    const waiting = counts.ready + counts.error;
    const summary = $("#bulkSummary");
    summary.hidden = items.length === 0;
    summary.textContent = [
      `${items.length} file${items.length === 1 ? "" : "s"}`,
      counts.queued ? `${counts.queued} uploaded` : "",
      counts.duplicate ? `${counts.duplicate} already uploaded` : "",
      counts.error ? `${counts.error} failed` : ""
    ].filter(Boolean).join(" · ");
    $("#bulkClear").hidden = items.length === 0 || state.bulk.uploading;
    renderSubmitLabel();
    $("#submitCaptureButton").disabled = state.mode === "bulk" && (state.bulk.uploading || waiting === 0);
  }

  function renderSubmitLabel() {
    const button = $("#submitCaptureButton");
    if (state.mode !== "bulk") { button.textContent = "SUBMIT FOR EXTRACTION"; button.disabled = false; return; }
    const counts = window.RxBulk.countItems(state.bulk.items);
    const waiting = counts.ready + counts.error;
    if (state.bulk.uploading) button.textContent = "UPLOADING…";
    else if (counts.error && !counts.ready) button.textContent = `RETRY ${counts.error} FAILED`;
    else button.textContent = waiting ? `UPLOAD ${waiting} FILE${waiting === 1 ? "" : "S"}` : "ADD FILES TO UPLOAD";
  }

  async function submitBulk() {
    if (state.bulk.uploading) return;
    if (!state.selectedCustomer) return showNotice("Select the ERP customer before uploading the prescriptions.", true);
    const items = state.bulk.items;
    if (!items.some((item) => item.status === "ready" || item.status === "error")) return showNotice("Add the prescription files first.", true);
    const customer = state.selectedCustomer;
    state.bulk.batchId ||= window.RxBulk.newBatchId();
    const batchId = state.bulk.batchId;
    state.bulk.uploading = true;
    renderBulk();
    try {
      await window.RxBulk.uploadAll(items, async (item) => {
        const dataUrl = await imageDataUrl(item.file);
        await api("/api/rx-capture/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ images: [{ name: item.file.name, dataUrl }], customer, batch: { id: batchId, fileName: item.file.name } })
        });
      }, { onUpdate: renderBulk });
    } finally {
      state.bulk.uploading = false;
    }
    const counts = window.RxBulk.countItems(items);
    if (counts.queued) watchBatch(batchId, customer.name);
    if (counts.error || counts.duplicate) {
      renderBulk();
      showNotice(`${counts.queued} file${counts.queued === 1 ? "" : "s"} queued. ${counts.error + counts.duplicate} need attention below; the rest are being read.`, counts.error > 0);
      return;
    }
    resetBulk();
    resetCapture();
    await returnToRecentOrders();
    showNotice(`${counts.queued} prescription${counts.queued === 1 ? "" : "s"} queued. They are read a few at a time and appear below as Ready to submit.`);
  }

  // Follows one bulk upload until every file has been read.
  function watchBatch(batchId, customerName) {
    state.batch = { id: batchId, customer: customerName || "", summary: null };
    try { sessionStorage.setItem(BATCH_STORAGE_KEY, JSON.stringify({ id: batchId, customer: customerName || "" })); } catch { /* private window */ }
    $("#batchOnly").checked = true;
    pollBatch();
  }

  function restoreBatch() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(BATCH_STORAGE_KEY) || "null");
      if (saved && typeof saved.id === "string") state.batch = { id: saved.id, customer: saved.customer || "", summary: null };
    } catch { /* nothing remembered */ }
    if (state.batch) pollBatch();
  }

  async function pollBatch() {
    clearTimeout(state.batchTimer);
    const batch = state.batch;
    if (!batch) return;
    try {
      const payload = await api(`/api/rx-capture/batches/${encodeURIComponent(batch.id)}`);
      if (state.batch !== batch) return;
      // An upload whose orders were all discarded (or that no longer exists) has nothing to follow.
      if (!payload.batch.total) return dismissBatch();
      batch.summary = payload.batch;
      renderBatchBanner();
      if ($("#ordersScreen").classList.contains("active")) await loadOrders();
      if (!payload.batch.finished) state.batchTimer = setTimeout(pollBatch, 3000);
    } catch (error) {
      if (state.batch === batch) state.batchTimer = setTimeout(pollBatch, 8000);
    }
  }

  function renderBatchBanner() {
    const banner = $("#batchBanner");
    const batch = state.batch;
    banner.hidden = !batch;
    if (!batch) return;
    const summary = batch.summary;
    $("#batchTitle").textContent = batch.customer ? `Bulk upload · ${batch.customer}` : "Bulk upload";
    $("#batchProgress").textContent = window.RxBulk.progressText(summary);
    $("#batchBar").value = window.RxBulk.percentDone(summary);
    banner.dataset.finished = String(Boolean(summary?.finished));
  }

  function dismissBatch() {
    clearTimeout(state.batchTimer);
    state.batch = null;
    try { sessionStorage.removeItem(BATCH_STORAGE_KEY); } catch { /* private window */ }
    renderBatchBanner();
    loadOrders().catch((error) => showNotice(error.message, true));
  }

  // From a finished review, jump to the next order that is ready to submit
  // (oldest first, after the one on screen).
  function nextReadyOrder() {
    const current = state.current;
    const ready = state.orders
      .filter((order) => order.status === "READY_FOR_REVIEW" && order.id !== current?.id)
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    if (!ready.length) return null;
    const after = ready.find((order) => !current || new Date(order.createdAt) >= new Date(current.createdAt));
    return after || ready[0];
  }

  function updateNextReady() {
    const button = $("#nextReadyButton");
    if (!button) return;
    const next = $("#reviewScreen").classList.contains("active") ? nextReadyOrder() : null;
    button.hidden = !next;
  }

  function openNextReady() {
    const next = nextReadyOrder();
    if (next) openOrder(next.id);
  }

  async function submitCapture(event) {
    event.preventDefault();
    if (state.mode === "voice") return submitDictation();
    if (state.mode === "bulk") return submitBulk();
    const { primary } = state.images;
    if (!state.selectedCustomer) return showNotice("Select the ERP customer before submitting the prescription.", true);
    if (!primary) return showNotice("Choose a prescription image first.", true);
    const button = $("#submitCaptureButton");
    button.disabled = true;
    button.textContent = "PREPARING IMAGE…";
    try {
      const images = [];
      images.push({ name: primary.name, dataUrl: await imageDataUrl(primary) });
      button.textContent = "SUBMITTING…";
      const payload = await api("/api/rx-capture/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images, customer: state.selectedCustomer })
      });
      resetCapture();
      await showOrder(payload.order);
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = "SUBMIT FOR EXTRACTION";
    }
  }

  // Manual entry: same customer check, no photo, straight to an empty review.
  async function startManualEntry() {
    if (!state.selectedCustomer) {
      showNotice("Select the ERP customer before entering the prescription.", true);
      $("#customerSearch").focus();
      return;
    }
    const button = $("#manualEntryButton");
    button.disabled = true;
    try {
      const payload = await api("/api/rx-capture/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manual: true, customer: state.selectedCustomer })
      });
      resetCapture();
      await showOrder(payload.order);
      fieldForPath("patient.name")?.focus();
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  function resetCapture() {
    $("#captureForm").reset();
    clearSelectedCustomer();
    state.images = {};
    state.clipboardOffer = null;
    $("#clipboardOffer").hidden = true;
    previewFile("primary");
    state.voice = emptyVoice();
    resetBulk();
    state.frequentCustomers = null;
    renderSegmentBoxes();
    renderClips();
  }

  async function openOrder(id) {
    try {
      const payload = await api(`/api/rx-capture/orders/${encodeURIComponent(id)}`);
      await showOrder(payload.order);
    } catch (error) {
      showNotice(error.message, true);
    }
  }

  async function showOrder(order) {
    state.current = order;
    // Any authorised writer can pick up an order another user captured.
    const canEdit = state.canWrite;
    showScreen("reviewScreen");
    $("#reviewStatus").dataset.status = order.status;
    $("#reviewStatus").textContent = statusLabel(order.status);
    $("#reviewCapturedBy").textContent = `Captured by ${capturedByLabel(order)}`;
    const waiting = ["NEW", "PROCESSING"].includes(order.status);
    $("#processingPanel").hidden = !waiting;
    $("#processingNote").textContent = order.status === "NEW" ? "This prescription is waiting in line. It is read automatically; you can return to recent orders." : "This usually takes less than a minute. You can return to recent orders while it processes.";
    $("#failedPanel").hidden = order.status !== "FAILED";
    $("#reviewForm").hidden = !order.normalizedOrder || waiting;
    const failureMessage = order.errorMessage || "Try the extraction again or create a new capture.";
    $("#failedMessage").textContent = order.normalizedOrder
      ? `${failureMessage} The last saved values remain available below for review.`
      : failureMessage;
    const editable = canEdit && !["APPROVED", "RX_GENERATED", "STAGED", "RELEASED"].includes(order.status);
    state.canEdit = editable;
    state.lensResolved = null;
    state.lastValidation = null;
    if (state.current?.id !== state.renderedOrderId) state.measurementsOpened = false;
    state.renderedOrderId = order.id;
    $("#reprocessButton").hidden = !editable;
    $("#saveReviewButton").hidden = !editable;
    const discardable = canEdit && ["NEW", "NEEDS_INFO", "READY_FOR_REVIEW", "FAILED"].includes(order.status);
    document.querySelectorAll("[data-discard]").forEach((button) => { button.hidden = !discardable; });
    document.querySelectorAll("#reviewForm :is(input, select, textarea)").forEach((input) => { input.disabled = !editable; });
    document.querySelectorAll("[data-clear-section]").forEach((button) => { button.hidden = !editable; });
    if (order.normalizedOrder) {
      renderOrder(order.normalizedOrder);
      renderFrameState();
      await renderLensSelection(order);
      renderSubmission(order);
    }
    runValidation();
    renderApprovalActions(order);
    stopPolling();
    if (waiting) state.pollTimer = setTimeout(pollCurrentOrder, 1800);
    updateNextReady();
  }

  async function pollCurrentOrder() {
    if (!state.current) return;
    try {
      const payload = await api(`/api/rx-capture/orders/${encodeURIComponent(state.current.id)}`);
      await showOrder(payload.order);
    } catch (error) {
      showNotice(error.message, true);
    }
  }

  function renderOrder(order) {
    order.frame ||= {};
    order.frame.status ||= "TO_BE_TRACED";
    // Undetected mounting and model start from the usual job: a plastic frame, model unknown.
    order.frame.mounting ||= "plastic";
    order.frame.model ||= "Unknown";
    if (order.frame.supplied == null) order.frame.supplied = order.frame.status !== "UNCUT";
    document.querySelectorAll("[data-path]").forEach((input) => {
      const raw = valueAtPath(order, input.dataset.path) ?? "";
      input.value = /^prescription\.(od|os)\.(sphere|cylinder|add)$/.test(input.dataset.path) ? window.RxValidation.formatField(input.dataset.path, raw) : raw;
      input.classList.remove("missing", "uncertain");
    });
    fieldForPath("prescription.eyeMode").value ||= "pair";
    renderEyeMode();
    restorePdDerivation();
    const edValue = window.RxValidation.num(fieldForPath("frame.ed").value);
    const edEstimate = window.RxValidation.edFor(fieldForPath("frame.a").value, fieldForPath("frame.b").value);
    const extractedEd = window.RxValidation.num(state.current?.extractedOrder?.frame?.ed);
    // A value still matching extraction was not entered by the operator. Replace
    // it with the A/B calculation; retain only a later deliberate override.
    state.edTouched = Number.isFinite(edValue)
      && !(edEstimate !== null && Math.abs(edValue - edEstimate) < 0.05)
      && !(Number.isFinite(extractedEd) && Math.abs(edValue - extractedEd) < 0.05);
    // Fill whichever side the photo left blank.
    const pdBlank = (path) => !fieldForPath(path).value.trim();
    if (state.canEdit && pdBlank("pd.binocular")) syncPd("pd.od");
    else if (state.canEdit && pdBlank("pd.od") && pdBlank("pd.os")) syncPd("pd.binocular");
    syncEd(state.canEdit ? "frame.a" : null);
    for (const path of effectiveMissingFields(order)) fieldForPath(path)?.classList.add("missing");
    for (const path of order.uncertainFields || []) fieldForPath(path)?.classList.add("uncertain");
    // Dictated orders explain each flag with the words that produced it.
    const flags = state.current?.extractedOrder?.voiceFlags || {};
    document.querySelectorAll("[data-path]").forEach((input) => {
      const flag = flags[input.dataset.path];
      if (flag && input.classList.contains("uncertain")) input.title = voiceFlagText(flag);
      else input.removeAttribute("title");
    });
    renderIssues(order);
  }

  // Lens selection mirrors the CV website rx-order form: material, design and
  // colour option are three linked choices over the active group-1 catalogue,
  // each narrowing the other two. Every complete choice is exactly one alias.
  const LENS_KEYS = ["material", "design", "option"];
  const LENS_LABELS = { material: "material", design: "design", option: "colour option" };
  const LENS_TYPE_ORDER = ["Single Vision", "Bifocal", "Trifocal", "Progressive"];
  // Shorthand operators type, as it appears on prescriptions and order sheets.
  const LENS_SHORTHAND = {
    ft: ["flat"], rd: ["round"], sv: ["single", "singlevision"], bf: ["bifocal"], tf: ["trifocal"],
    pal: ["progressive"], prog: ["progressive"], pc: ["poly"], polycarbonate: ["poly"],
    cr39: ["plastic"], cr: ["plastic"], hi: ["1.67", "1.74"], trans: ["transitions"], transitions: ["trans"],
    grey: ["gray"], photo: ["photochromic"], ar: ["ar", "hmc", "shmc"], uc: ["uncoated", "unc"], src: ["srcoated", "src"]
  };
  const lensInput = (key) => $(`#lens${key[0].toUpperCase()}${key.slice(1)}`);
  const setLensValue = (key, value) => { lensInput(key).value = value || ""; state.lensCombos?.[key]?.setCommitted(value || ""); };
  const designLabel = (item) => [item.lensType, item.style].filter(Boolean).join(" · ");
  const lensValue = (item, key) => (key === "material" ? item.material : key === "design" ? designLabel(item) : item.option);

  async function loadCatalog() {
    if (state.catalog) return;
    const [catalogPayload, coatingPayload] = await Promise.all([api("/api/rx-capture/catalog"), api("/api/rx-capture/coatings")]);
    state.catalog = (catalogPayload.items || []).filter((item) => String(item.materialGroupCode || "1") === "1");
    state.coatings = coatingPayload.items || [];
    state.drillRimlessReady = catalogPayload.drillRimlessReady === true;
    state.lensUniverse = Object.fromEntries(LENS_KEYS.map((key) => [key, new Set(state.catalog.map((item) => lensValue(item, key)).filter(Boolean))]));
  }

  async function renderLensSelection(order) {
    const request = order.normalizedOrder.lensRequest ||= {};
    try {
      await loadCatalog();
    } catch (error) {
      showNotice(`Catalogue choices are unavailable: ${error.message}`, true);
      return;
    }
    fillOptions(fieldForPath("lensRequest.coatingSku"), state.coatings.map((item) => ({ value: item.sku, label: item.description })), request.coatingSku, "No coating selected");
    renderLensEvidence(order.extractedOrder?.lensRequest);
    let values = knownLensValues(lensValuesFromRequest(request));
    let guessed = Boolean(order.normalizedOrder.lensGuessed);
    if (!LENS_KEYS.some((key) => values[key]) && state.canEdit) {
      try {
        const payload = await api(`/api/rx-capture/orders/${encodeURIComponent(order.id)}/alias-suggestion`);
        const guess = payload.suggestion?.guess;
        if (guess) {
          values = knownLensValues({ material: guess.material, design: designLabel(guess), option: guess.option });
          guessed = LENS_KEYS.some((key) => values[key]);
        }
      } catch { /* the employee chooses from the lists instead */ }
    }
    state.lensSource = request.source || (isOwnLensDesign(values.design || "") ? "own" : "lab");
    if (values.design && isOwnLensDesign(values.design) !== (state.lensSource === "own")) {
      values = { ...values, design: "", option: "" };
    }
    for (const key of LENS_KEYS) {
      setLensValue(key, values[key]);
      lensInput(key).classList.toggle("guessed", guessed && Boolean(values[key]));
    }
    $("#lensGuessNote").hidden = !guessed;
    $("#ownLensButton").hidden = !state.canEdit || ![...state.lensUniverse.design].some(isOwnLensDesign);
    refreshLensLists();
  }

  function lensValuesFromRequest(request) {
    const byAlias = request.catalogAlias && state.catalog.find((item) => item.alias === String(request.catalogAlias));
    const source = byAlias || request;
    // Drafts saved before the two Innovations spellings were merged may say "Custom lens".
    const style = /^custom lens$/i.test(String(source.style || "")) ? "Custom Lens" : source.style;
    return { material: source.material, design: style ? designLabel({ ...source, style }) : "", option: source.option };
  }

  function knownLensValues(values) {
    return Object.fromEntries(LENS_KEYS.map((key) => [key, state.lensUniverse[key].has(values[key]) ? values[key] : ""]));
  }

  function renderLensEvidence(printed) {
    const parts = ["lensType", "design", "material", "option", "coating"].map((key) => String(printed?.[key] || "").trim()).filter(Boolean);
    const evidence = $("#lensEvidence");
    evidence.hidden = parts.length === 0;
    evidence.replaceChildren();
    if (!parts.length) return;
    const label = document.createElement("strong");
    label.textContent = "Printed on prescription: ";
    evidence.append(label, parts.join(" · "));
  }

  // A choice only narrows the others once it matches a catalogue value exactly;
  // half-typed search text is ignored until it is picked from the list.
  function lensChoices() {
    return Object.fromEntries(LENS_KEYS.map((key) => {
      const value = lensInput(key).value.trim();
      return [key, state.lensUniverse?.[key].has(value) ? value : ""];
    }));
  }

  function lensMatches(choices, except) {
    return state.catalog.filter((item) => (state.lensSource === "own" ? isOwnLensDesign(designLabel(item)) : !isOwnLensDesign(designLabel(item))) && LENS_KEYS.every((key) => key === except || !choices[key] || lensValue(item, key) === choices[key]));
  }

  function compareLensValues(key) {
    if (key !== "design") return (left, right) => left.localeCompare(right, undefined, { numeric: true });
    // Customer-supplied designs lead the list: they are the most common job.
    const rank = (value) => {
      if (isOwnLensDesign(value)) return -1;
      const index = LENS_TYPE_ORDER.indexOf(value.split(" · ")[0]);
      return index === -1 ? LENS_TYPE_ORDER.length : index;
    };
    return (left, right) => rank(left) - rank(right) || left.localeCompare(right, undefined, { numeric: true });
  }


  // The server merges Innovations' two spellings into one "Custom Lens" design per type.
  const isOwnLensDesign = (label) => label.endsWith(" · Custom Lens");

  // One action for the usual job: switch the design to the customer-supplied
  // ("Custom Lens") design of the current lens type, keeping material and
  // colour where they still fit; the normal conflict repair clears the rest.
  function chooseLabLenses() {
    if (!state.catalog || !state.canEdit) return;
    state.lensSource = "lab";
    if (isOwnLensDesign(lensChoices().design)) setLensValue("design", "");
    onLensCommit("design");
    lensInput("design").focus();
  }

  function chooseOwnLenses() {
    if (!state.catalog || !state.canEdit) return;
    state.lensSource = "own";
    const current = lensChoices().design.split(" · ")[0] || state.current?.normalizedOrder?.lensRequest?.lensType || "";
    const designs = [...state.lensUniverse.design].filter(isOwnLensDesign);
    const target = designs.find((label) => label.startsWith(`${current} · `)) || designs.find((label) => label.startsWith("Single Vision · ")) || designs[0];
    if (!target) return showNotice("No customer-supplied lens is available in the catalogue.", true);
    setLensValue("design", target);
    lensInput("design").classList.remove("guessed");
    onLensCommit("design");
    focusNextField(lensInput("design"));
  }

  // Empties every value in the Prescription or Lens selection card so the
  // employee can re-enter it from scratch. Nothing is saved until Save/Submit.
  function clearSection(section) {
    if (!state.canEdit) return;
    if (section === "prescription") {
      document.querySelectorAll(".prescription-card [data-path]").forEach((input) => {
        if (input.dataset.path === "prescription.eyeMode") return;
        input.value = "";
        input.classList.remove("missing", "uncertain");
      });
      state.pdDerived = new Set();
      runValidation(false);
      fieldForPath(`prescription.${window.RxValidation.activeSides(currentDraft())[0]}.sphere`).focus();
      return showNotice("Prescription cleared. Save the draft or enter the new values.");
    }
    for (const key of LENS_KEYS) {
      setLensValue(key, "");
      lensInput(key).classList.remove("guessed");
    }
    $("#lensGuessNote").hidden = true;
    $("#lensEvidence").hidden = true;
    const coating = fieldForPath("lensRequest.coatingSku");
    if (coating) coating.value = "";
    refreshLensLists();
    runValidation(false);
    lensInput("material").focus();
    showNotice("Lens selection cleared. Choose the material, design and colour option again.");
  }

  function refreshLensLists() {
    if (!state.catalog) return;
    const choices = lensChoices();
    for (const key of LENS_KEYS) {
      const values = [...new Set(lensMatches(choices, key).map((item) => lensValue(item, key)).filter(Boolean))].sort(compareLensValues(key));
      state.lensLabels[key] = values;
      state.lensCombos?.[key]?.refresh();
    }
    const matches = lensMatches(choices);
    state.lensResolved = LENS_KEYS.every((key) => choices[key]) && matches.length
      ? [...matches].sort((left, right) => left.alias.localeCompare(right.alias))[0]
      : null;
    const design = choices.design ? state.catalog.find((item) => designLabel(item) === choices.design) : null;
    setHiddenPath("lensRequest.materialGroup", "1");
    setHiddenPath("lensRequest.material", choices.material);
    setHiddenPath("lensRequest.lensType", design?.lensType || "");
    setHiddenPath("lensRequest.style", design?.style || "");
    setHiddenPath("lensRequest.option", choices.option);
    setHiddenPath("lensRequest.catalogAlias", state.lensResolved?.alias || "");
    setHiddenPath("lensRequest.source", state.lensSource);
    $("#ownLensButton").setAttribute("aria-pressed", String(state.lensSource === "own"));
    $("#labLensButton").setAttribute("aria-pressed", String(state.lensSource !== "own"));
    $("#labLensButton").disabled = !state.canEdit;
    $("#lensComboCount").textContent = `${matches.length} valid combination${matches.length === 1 ? "" : "s"}`;
    const summary = $("#lensSummary");
    summary.classList.toggle("resolved", Boolean(state.lensResolved));
    summary.replaceChildren();
    if (state.lensResolved) {
      const label = document.createElement("strong");
      label.textContent = [state.lensResolved.material, designLabel(state.lensResolved), state.lensResolved.option].join(" · ");
      const alias = document.createElement("span");
      alias.textContent = `Innovations alias ${state.lensResolved.alias}${state.lensResolved.customerSupplied ? " · customer-supplied lens" : ""}`;
      summary.append(label, alias);
    } else {
      summary.textContent = "Choose a material, design and colour option to identify the exact Innovations lens.";
    }
  }

  function setHiddenPath(path, value) {
    const input = fieldForPath(path);
    if (input) input.value = value || "";
  }

  function onLensInput(key) {
    lensInput(key).classList.remove("guessed");
    $("#lensGuessNote").hidden = !document.querySelector("[data-lens].guessed");
    refreshLensLists();
    runValidation(false);
  }

  // On commit, accept a case-insensitive match, then drop whichever other
  // choice conflicts (colour first, then design, then material) so the three
  // always describe a lens that exists, as the website form does.
  function onLensCommit(key) {
    if (!state.catalog) return;
    const input = lensInput(key);
    const typed = input.value.trim();
    if (typed && !state.lensUniverse[key].has(typed)) {
      const exact = [...state.lensUniverse[key]].find((value) => value.toLowerCase() === typed.toLowerCase());
      if (exact) input.value = exact;
    }
    const cleared = [];
    for (const other of ["option", "design", "material"]) {
      if (lensMatches(lensChoices()).length) break;
      if (other === key || !lensChoices()[other]) continue;
      setLensValue(other, "");
      lensInput(other).classList.remove("guessed");
      cleared.push(LENS_LABELS[other]);
    }
    if (cleared.length) showNotice(`Cleared the ${cleared.join(" and ")}: that combination is not on the Innovations catalogue.`);
    refreshLensLists();
    runValidation();
  }

  function lensIssues() {
    if (!state.catalog) return [];
    const issues = [];
    const choices = lensChoices();
    for (const key of LENS_KEYS) {
      const typed = lensInput(key).value.trim();
      if (typed && !choices[key] && document.activeElement !== lensInput(key)) issues.push({ path: `lens:${key}`, message: `Lens ${LENS_LABELS[key]} "${typed}" is not on the catalogue; pick one from the list.` });
    }
    if (!issues.length && !state.lensResolved) {
      const missing = LENS_KEYS.filter((key) => !choices[key]);
      const names = missing.map((key) => LENS_LABELS[key]);
      const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
      issues.push({ path: `lens:${missing[0] || "material"}`, message: `Choose the lens ${list} before submitting.` });
    }
    return issues;
  }

  function fillOptions(field, options, selected, placeholder) {
    if (!field) return;
    const current = selected ?? field.value;
    field.replaceChildren(new Option(placeholder, ""), ...options.map((item) => new Option(item.label, item.value)));
    field.value = options.some((item) => item.value === String(current || "")) ? String(current) : "";
  }

  // Binocular PD is a note the distance PDs come from, and vice versa: a
  // binocular PD fills blank (or previously derived) distance PDs, and two
  // distance PDs fill a blank (or previously derived) binocular PD. A value
  // the employee typed is never overwritten.
  function syncPd(changed) {
    if (fieldForPath("prescription.eyeMode").value !== "pair") return;
    const { num, formatField } = window.RxValidation;
    const fields = { binocular: fieldForPath("pd.binocular"), od: fieldForPath("pd.od"), os: fieldForPath("pd.os") };
    const path = (key) => `pd.${key}`;
    const free = (key) => !fields[key].value.trim() || state.pdDerived.has(path(key));
    const derive = (key, value) => {
      fields[key].value = value === null ? "" : formatField(path(key), String(Math.round(value * 100) / 100));
      if (value === null) return state.pdDerived.delete(path(key));
      state.pdDerived.add(path(key));
      resolveIssue(path(key));
    };
    // Half-typed values ("6" on the way to "64") derive nothing yet.
    const { binocularPd, monocularPd } = window.RxValidation.LIMITS;
    const plausible = (value, limits) => Number.isFinite(value) && value >= limits.min && value <= limits.max;
    state.pdDerived.delete(changed);
    if (changed === "pd.binocular") {
      if (!free("od") || !free("os")) return;
      const binocular = num(fields.binocular.value);
      const half = plausible(binocular, binocularPd) ? binocular / 2 : null;
      derive("od", half);
      derive("os", half);
      return;
    }
    if (!free("binocular")) return;
    const od = num(fields.od.value);
    const os = num(fields.os.value);
    derive("binocular", plausible(od, monocularPd) && plausible(os, monocularPd) ? od + os : null);
  }

  // A saved draft does not record which PD was derived; recover it from the
  // values so editing the source still updates the others.
  function restorePdDerivation() {
    const { num } = window.RxValidation;
    const [binocular, od, os] = ["pd.binocular", "pd.od", "pd.os"].map((path) => num(fieldForPath(path).value));
    state.pdDerived = new Set();
    if (![binocular, od, os].every(Number.isFinite)) return;
    if (Math.abs(od - binocular / 2) < 0.01 && Math.abs(os - binocular / 2) < 0.01) ["pd.od", "pd.os"].forEach((path) => state.pdDerived.add(path));
    else if (Math.abs(od + os - binocular) < 0.01) state.pdDerived.add("pd.binocular");
  }

  // ED follows A and B (sqrt(A^2 + B^2), as on the CV website order form)
  // until the employee types their own ED; clearing it returns to the estimate.
  function syncEd(changed) {
    const { edFor, FRAME_DEFAULTS } = window.RxValidation;
    const ed = fieldForPath("frame.ed");
    const a = fieldForPath("frame.a").value;
    const b = fieldForPath("frame.b").value;
    if (changed === "frame.ed") state.edTouched = Boolean(ed.value.trim());
    const estimate = edFor(a, b);
    if (!state.edTouched && changed && state.canEdit) ed.value = estimate === null ? "" : estimate.toFixed(1);
    const fallback = edFor(a.trim() || FRAME_DEFAULTS.a, b.trim() || FRAME_DEFAULTS.b);
    ed.placeholder = fallback === null ? "mm" : `${fallback.toFixed(1)} auto`;
    // Still on the estimate: Enter-to-advance hops from B straight to DBL.
    ed.tabIndex = state.edTouched ? 0 : -1;
    $("#edHint").textContent = !state.edTouched
      ? "Auto: √(A² + B²)"
      : estimate === null ? "Entered" : `Entered; A and B give ${estimate.toFixed(1)}`;
  }

  // The workflow decides the job type sent to Innovations. Measurements stay
  // tucked away for traced and uncut jobs unless the photo supplied them.
  function renderEyeMode() {
    const draft = currentDraft();
    document.querySelectorAll('[name="eyeMode"]').forEach((radio) => { radio.checked = radio.value === draft.prescription.eyeMode; });
    document.querySelectorAll(".prescription-card .rx-table input[data-path]").forEach((input) => {
      const active = window.RxValidation.isActivePath(draft, input.dataset.path);
      input.disabled = !state.canEdit || !active;
      input.closest("tr").classList.toggle("inactive-eye", !active);
    });
    fieldForPath("pd.binocular").closest("label").hidden = draft.prescription.eyeMode !== "pair";
  }

  function renderFrameState() {
    const status = fieldForPath("frame.status").value;
    const hasMeasurements = ["frame.a", "frame.b", "frame.dbl", "frame.ed"].some((path) => fieldForPath(path).value.trim());
    const showMeasurements = status === "MEASURED" || hasMeasurements || state.measurementsOpened;
    $("#frameMeasurements").hidden = !showMeasurements;
    $("#addMeasurementsButton").hidden = showMeasurements || !state.canEdit;
    $("#frameJobBadge").textContent = status === "UNCUT" ? "Uncut job" : "Edged job";
    $("#frameDefaultsNote").hidden = status === "UNCUT";
  }

  // Enter moves to the next field, like a keyed order-entry screen. Open
  // dropdowns handle their own Enter (pick, then move on) before this runs.
  function advanceOnEnter(event) {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
    const field = event.target;
    if (!field.matches("input, select") || field.type === "hidden") return;
    event.preventDefault();
    focusNextField(field, event.shiftKey);
  }

  // Measure the actual visible area: the sticky action bar and mobile keyboard
  // can cover an input even when the browser considers it inside the viewport.
  function revealReviewField(field) {
    if (!field?.matches?.("#reviewForm input:not([type=hidden]), #reviewForm select, #reviewForm textarea") || field.disabled || field.closest(".submission-bar")) return;
    const viewport = window.visualViewport;
    const top = Math.max(viewport?.offsetTop || 0, $("#app-shell-header")?.getBoundingClientRect().bottom || 0) + 12;
    const bar = $("#reviewForm .submission-bar").getBoundingClientRect();
    const viewportBottom = (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight);
    const bottom = Math.min(viewportBottom, bar.top > top && bar.top < viewportBottom ? bar.top : viewportBottom) - 16;
    const rect = field.getBoundingClientRect();
    if (rect.top >= top && rect.bottom <= bottom) return;
    window.scrollBy({ top: rect.top - top - Math.max(0, (bottom - top - rect.height) / 2), behavior: "instant" });
  }

  function focusNextField(field, backwards) {
    const fields = [...$("#reviewForm").querySelectorAll("input, select, textarea")]
      .filter((item) => item.type !== "hidden" && item.tabIndex >= 0 && !item.disabled && !item.readOnly && item.offsetParent !== null);
    const next = fields[fields.indexOf(field) + (backwards ? -1 : 1)];
    if (next) {
      next.focus();
      if (next.select && next.tagName === "INPUT") next.select();
    } else {
      $("#submitOrderButton").hidden || $("#submitOrderButton").disabled ? $("#saveReviewButton").focus() : $("#submitOrderButton").focus();
    }
  }

  function reviewShortcuts(event) {
    if ($("#submissionDialog").open) return;
    if (!$("#reviewScreen").classList.contains("active") || $("#reviewForm").hidden) return;
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === "KeyC") {
      event.preventDefault();
      chooseOwnLenses();
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!$("#saveReviewButton").hidden) saveReview(event);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const button = $("#submitOrderButton");
      if (!button.hidden && !button.disabled) submitOrder();
    }
  }

  async function renderSubmission(order) {
    const customer = order.customer || {};
    const summary = $("#submissionSummary");
    const describe = (account, labNum) => [
      `Ship to ${customer.name || "the selected customer"}`,
      `Innovations account ${account || "not set"}`,
      labNum ? `Lab ${labNum}` : null
    ].filter(Boolean).join(" · ");
    summary.textContent = describe(customer.account);
    if (!state.canEdit) return;
    try {
      const account = await api(`/api/rx-capture/orders/${encodeURIComponent(order.id)}/submission-account`);
      if (state.current?.id === order.id) summary.textContent = describe(account.customerNumber || customer.account, account.labNum);
    } catch { /* the ERP account shown above is what the server falls back to */ }
  }

  function renderApprovalActions(order) {
    const button = $("#submitOrderButton");
    const retry = $("#retryReleaseButton");
    const message = $("#approvalMessage");
    if (order.status === "RELEASED") {
      button.hidden = true;
      retry.hidden = true;
      message.textContent = `Released ${order.generatedFilename || "RX file"} to Innovations. The approved copy is archived.`;
      return;
    }
    retry.hidden = order.status !== "STAGED" || !state.canRelease;
    if (!retry.hidden) {
      button.hidden = true;
      message.textContent = "This RX is staged. Retry release only after an interrupted delivery; matching content is verified and never duplicated.";
      return;
    }
    button.hidden = !state.canEdit || !state.canRelease;
    if (!state.canEdit) {
      message.textContent = "";
      return;
    }
    updateSubmitState();
  }

  function updateSubmitState() {
    const order = state.current;
    if (!order || order.status === "RELEASED" || !state.canEdit) return;
    const errors = state.lastValidation?.errors || [];
    const blockers = [];
    if (!state.lensResolved) blockers.push("choose a lens material, design and colour option that exist together");
    if (errors.length) blockers.push(`fix the ${errors.length === 1 ? "value" : `${errors.length} values`} marked in red`);
    const mounting = fieldForPath("frame.mounting").value;
    const edged = fieldForPath("frame.status").value !== "UNCUT";
    const mountingHint = $("#frameMountingHint");
    const mountingBlocker = !edged ? "" : mounting === "legacy-rimless" ? "choose Grooved or Drill rimless for this older draft"
      : mounting === "drill-rimless" && !state.drillRimlessReady ? "verify the Innovations drill-rimless code before sending" : "";
    mountingHint.hidden = !mountingBlocker;
    mountingHint.textContent = mountingBlocker ? "You can save this draft, but to submit, " + mountingBlocker + "." : "";
    if (mountingBlocker) blockers.push(mountingBlocker);
    $("#submitOrderButton").disabled = blockers.length > 0;
    $("#approvalMessage").textContent = !state.canRelease
      ? "Save the draft. Submitting to Innovations needs release access."
      : blockers.length
        ? `To submit, ${blockers.join(" and ")}.`
        : "Ready. Submit saves this draft, creates the RX file, stages it and releases it to Innovations.";
  }

  function renderIssues(order) {
    const flags = state.current?.extractedOrder?.voiceFlags || {};
    const notes = state.current?.extractedOrder?.voiceNotes || [];
    const issues = [
      ...effectiveMissingFields(order).map((path) => ({ path, kind: "Missing" })),
      ...(order.uncertainFields || []).filter((path) => window.RxValidation.isActivePath(order, path)).map((path) => ({ path, kind: "Uncertain" }))
    ];
    $("#issuesCard").hidden = issues.length === 0 && notes.length === 0;
    $("#issuesList").replaceChildren(...issues.map((issue) => {
      const item = document.createElement("li");
      const flag = issue.kind === "Uncertain" ? flags[issue.path] : null;
      item.textContent = `${issue.kind}: ${pathLabels[issue.path] || issue.path}${flag ? ` (${voiceFlagText(flag)})` : ""}`;
      return item;
    }), ...notes.map((note) => {
      const item = document.createElement("li");
      item.textContent = `Note: ${note}`;
      return item;
    }));
  }

  function effectiveMissingFields(order) {
    const pdCovered = Boolean(order.pd?.binocular) || Boolean(order.pd?.od && order.pd?.os);
    return (order.missingFields || []).filter((path) => {
      if (!window.RxValidation.isActivePath(order, path)) return false;
      if (/^(frame|lensRequest)\./.test(path)) return false;
      if (path === "pd.type" || (pdCovered && /^pd\.(?:binocular|od|os)$/.test(path))) return false;
      if (/^prescription\.(od|os)\.(prism|base)$/.test(path)) return false;
      if (/^prescription\.(od|os)\.add$/.test(path)) return requiresAddPower(order);
      return true;
    });
  }

  function requiresAddPower(order) {
    const description = [order.lensRequest?.lensType, order.lensRequest?.design].filter(Boolean).join(" ");
    if (/\b(single[ -]?vision|sv)\b/i.test(description)) return false;
    return /\b(progressive|bifocal|trifocal|multifocal|occupational)\b/i.test(description);
  }

  function resolveIssue(path) {
    if (!state.current?.normalizedOrder) return;
    const input = fieldForPath(path);
    if (!input || !String(input.value).trim()) return;
    state.current.normalizedOrder.missingFields = (state.current.normalizedOrder.missingFields || []).filter((item) => item !== path);
    state.current.normalizedOrder.uncertainFields = (state.current.normalizedOrder.uncertainFields || []).filter((item) => item !== path);
    input.classList.remove("missing", "uncertain");
    renderIssues(state.current.normalizedOrder);
  }

  // Saves the reviewed values. Throws before the request when a value is
  // invalid, so an unsaved edit is never replaced by the stored copy.
  async function persistReview() {
    const order = JSON.parse(JSON.stringify(state.current.normalizedOrder));
    delete order.lensGuessed;
    document.querySelectorAll("[data-path]").forEach((input) => setAtPath(order, input.dataset.path, input.value.trim() || null));
    order.lensRequest.materialGroup = "1";
    order.patient.name = normalizePatientName(order.patient.name);
    fieldForPath("patient.name").value = order.patient.name || "";
    order.frame.supplied = order.frame.status !== "UNCUT";
    const { errors } = runValidation();
    if (errors.length) {
      focusField(errors[0].path);
      throw new Error(`Fix ${errors.length} value${errors.length === 1 ? "" : "s"} before saving: ${errors[0].message}`);
    }
    const payload = await api(`/api/rx-capture/orders/${encodeURIComponent(state.current.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ normalizedOrder: order })
    });
    return payload.order;
  }

  async function saveReview(event) {
    event.preventDefault();
    if (!state.current?.normalizedOrder) return;
    const button = $("#saveReviewButton");
    button.disabled = true;
    try {
      await showOrder(await persistReview());
      const mountingHint = $("#frameMountingHint");
      showNotice(!mountingHint.hidden ? "Draft saved. Check the mounting note before submitting."
        : state.lensResolved ? "Draft saved. Submit it to Innovations when ready."
          : "Draft saved. Complete the lens selection to submit it.");
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  function currentDraft() {
    const draft = JSON.parse(JSON.stringify(state.current?.normalizedOrder || {}));
    document.querySelectorAll("#reviewForm [data-path]").forEach((input) => {
      try { setAtPath(draft, input.dataset.path, input.value.trim() || null); } catch { /* path absent from this draft */ }
    });
    return draft;
  }

  function runValidation(reveal = true) {
    const card = $("#validationCard");
    if (!state.current?.normalizedOrder || $("#reviewForm").hidden) {
      card.hidden = true;
      return { errors: [], warnings: [] };
    }
    const result = window.RxValidation.validateOrder(currentDraft());
    result.warnings.push(...lensIssues());
    state.lastValidation = result;
    updateSubmitState();
    if (!reveal) {
      card.hidden = true;
      document.querySelectorAll("#reviewForm :is([data-path], [data-lens])").forEach((input) => {
        input.classList.remove("invalid", "warned");
        input.removeAttribute("aria-invalid");
      });
      return result;
    }
    document.querySelectorAll("#reviewForm :is([data-path], [data-lens])").forEach((input) => {
      input.classList.remove("invalid", "warned");
      input.removeAttribute("aria-invalid");
    });
    for (const item of result.warnings) visibleField(item.path)?.classList.add("warned");
    for (const item of result.errors) {
      const input = visibleField(item.path);
      input?.classList.add("invalid");
      input?.setAttribute("aria-invalid", "true");
    }
    renderValidationList($("#validationErrors"), result.errors);
    renderValidationList($("#validationWarnings"), result.warnings);
    card.classList.toggle("has-errors", result.errors.length > 0);
    card.hidden = result.errors.length + result.warnings.length === 0;
    return result;
  }

  // Lens values are stored in hidden inputs; problems point at the visible choice.
  function visibleField(path) {
    const lensKey = path.startsWith("lens:") ? path.slice(5)
      : { "lensRequest.material": "material", "lensRequest.lensType": "design", "lensRequest.style": "design", "lensRequest.option": "option", "lensRequest.catalogAlias": "material" }[path];
    return lensKey ? lensInput(lensKey) : fieldForPath(path);
  }

  function renderValidationList(list, items) {
    list.replaceChildren(...items.map((item) => {
      const row = document.createElement("li");
      const link = document.createElement("button");
      link.type = "button";
      link.className = "validation-link";
      link.textContent = item.message;
      link.addEventListener("click", () => focusField(item.path));
      row.append(link);
      if (item.fix && !fieldForPath(item.path)?.disabled) {
        const fix = document.createElement("button");
        fix.type = "button";
        fix.className = "validation-fix";
        fix.textContent = item.fix.label;
        fix.addEventListener("click", () => applyFix(item.fix));
        row.append(fix);
      }
      return row;
    }));
  }

  function applyFix(fix) {
    if (fix.type === "minus-cylinder") {
      fieldForPath(`prescription.${fix.side}.sphere`).value = fix.values.sphere;
      fieldForPath(`prescription.${fix.side}.cylinder`).value = fix.values.cylinder;
      fieldForPath(`prescription.${fix.side}.axis`).value = String(fix.values.axis);
    }
    runValidation();
  }

  function focusField(path) {
    const input = visibleField(path);
    if (!input) return;
    input.scrollIntoView({ block: "center", behavior: "smooth" });
    input.focus({ preventScroll: true });
  }

  async function reprocess() {
    if (!state.current) return;
    try {
      const payload = await api(`/api/rx-capture/orders/${encodeURIComponent(state.current.id)}/reprocess`, { method: "POST" });
      await showOrder(payload.order);
    } catch (error) {
      showNotice(error.message, true);
    }
  }

  async function discardOrder() {
    if (!state.current) return;
    const name = state.current.patientName || "this prescription";
    if (!window.confirm(`Discard the draft for ${name}? It will be removed from your orders and cannot be restored.`)) return;
    try {
      await api(`/api/rx-capture/orders/${encodeURIComponent(state.current.id)}`, { method: "DELETE" });
      stopPolling();
      state.current = null;
      showScreen("ordersScreen");
      showNotice("Draft discarded.");
      await loadOrders();
    } catch (error) {
      showNotice(error.message, true);
    }
  }

  // One action: save the reviewed draft, record the submission choices, then
  // stage and release. Saving clears any earlier choices, so all three run together.
  function confirmSubmission(title, description, details, confirmLabel) {
    const dialog = $("#submissionDialog");
    if (dialog.open) return Promise.resolve(false);
    $("#submissionDialogTitle").textContent = title;
    $("#submissionDialogDescription").textContent = description;
    $("#submissionDialogConfirm").textContent = confirmLabel;
    $("#submissionDialogDetails").replaceChildren(...details.flatMap(([label, value]) => {
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = label;
      detail.textContent = value;
      return [term, detail];
    }));
    dialog.returnValue = "";
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => {
        const confirmed = dialog.returnValue === "confirm";
        dialog.returnValue = "";
        resolve(confirmed);
      }, { once: true });
      dialog.showModal();
    });
  }

  async function submitOrder() {
    if (!state.current?.normalizedOrder || !state.lensResolved) return;
    const lens = [state.lensResolved.material, designLabel(state.lensResolved), state.lensResolved.option].join(" · ");
    const draft = currentDraft();
    const frame = draft.frame?.status === "UNCUT" ? "Uncut" : "Edged / enclosed";
    const customer = state.current.customer?.name || "the selected customer";
    const patient = normalizePatientName(draft.patient?.name) || "patient not identified";
    if (!await confirmSubmission("Submit to Innovations?", "This saves the draft, creates the RX file, stages it and releases it to Innovations.", [
      ["Patient", patient], ["Customer", customer], ["Lens", lens],
      ["Eyes", ({ pair: "Pair", right: "Right only (OD)", left: "Left only (OS)" })[draft.prescription.eyeMode || "pair"]], ["Frame", frame]
    ], "Submit to Innovations")) return;
    const id = encodeURIComponent(state.current.id);
    const button = $("#submitOrderButton");
    button.disabled = true;
    button.textContent = "SUBMITTING…";
    let saved = false;
    try {
      await persistReview();
      saved = true;
      await api(`/api/rx-capture/orders/${id}/resolution`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resolution: {} }) });
      const payload = await api(`/api/rx-capture/orders/${id}/submit`, { method: "POST" });
      await showOrder(payload.order);
      startSubmissionReturnCountdown();
    } catch (error) {
      if (saved) await api(`/api/rx-capture/orders/${id}`).then((payload) => showOrder(payload.order)).catch(() => {});
      showNotice(error.message, true);
    } finally {
      button.textContent = "SUBMIT TO INNOVATIONS";
      updateSubmitState();
    }
  }

  async function retryRelease() {
    const order = state.current;
    if (!order || order.status !== "STAGED" || !state.canRelease) return;
    if (!await confirmSubmission("Retry release?", "Matching archived and incoming content will be reused; a different file will never be overwritten.", [["RX file", order.generatedFilename || "Staged RX"]], "Retry release")) return;
    const button = $("#retryReleaseButton");
    button.disabled = true;
    button.textContent = "RELEASING…";
    try {
      const payload = await api(`/api/rx-capture/orders/${encodeURIComponent(order.id)}/release`, { method: "POST" });
      await showOrder(payload.order);
      showNotice("RX release was reconciled and archived.");
    } catch (error) {
      await api(`/api/rx-capture/orders/${encodeURIComponent(order.id)}`).then((payload) => showOrder(payload.order)).catch(() => {});
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = "RETRY RELEASE";
    }
  }


  async function imageDataUrl(file) {
    // PDFs go to the server as they are; the extractor reads their pages.
    if (isPdf(file)) {
      if (file.size > 8 * 1024 * 1024) throw new Error("Choose a PDF smaller than 8 MB.");
      return (await fileToDataUrl(file)).replace(/^data:[^;,]*/, "data:application/pdf");
    }
    if (file.size > 18 * 1024 * 1024) throw new Error("Choose an image smaller than 18 MB.");
    const sourceUrl = await fileToDataUrl(file);
    try {
      const image = await loadImage(sourceUrl);
      const maxDimension = 2200;
      const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d", { alpha: false });
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", .9);
    } catch {
      if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) {
        throw new Error("This phone could not convert that image. Use a JPEG or PNG photo.");
      }
      return sourceUrl;
    }
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = url;
    });
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function previewFile(slot) {
    const file = state.images[slot];
    const preview = $(`#${slot}Preview`);
    const name = $(`#${slot}FileName`);
    preview.closest(".file-card").classList.toggle("has-image", Boolean(file));
    $(`#${slot}Pdf`).hidden = !file || !isPdf(file);
    if (!file || isPdf(file)) {
      preview.removeAttribute("src");
      preview.hidden = true;
      name.textContent = file?.name || "";
      return;
    }
    name.textContent = file.name;
    try {
      preview.src = await fileToDataUrl(file);
      preview.hidden = false;
    } catch {
      preview.hidden = true;
    }
  }

  function cancelSubmissionReturn() {
    if (state.submissionReturnTimer) clearTimeout(state.submissionReturnTimer);
    state.submissionReturnTimer = null;
  }

  async function returnToRecentOrders({ afterSubmission = false } = {}) {
    cancelSubmissionReturn();
    stopPolling();
    showScreen("ordersScreen");
    try {
      await loadOrders();
      if (afterSubmission) showNotice("RX submitted to Innovations and archived.");
    } catch (error) {
      showNotice(error.message, true);
    }
  }

  function startSubmissionReturnCountdown() {
    cancelSubmissionReturn();
    let secondsRemaining = 2;
    const tick = () => {
      if (secondsRemaining === 0) {
        state.submissionReturnTimer = null;
        returnToRecentOrders({ afterSubmission: true });
        return;
      }
      showNotice(`RX submitted to Innovations and archived. Returning to recent orders in ${secondsRemaining} second${secondsRemaining === 1 ? "" : "s"}.`);
      secondsRemaining -= 1;
      state.submissionReturnTimer = setTimeout(tick, 1000);
    };
    tick();
  }

  function showScreen(id) {
    cancelSubmissionReturn();
    screens.forEach((screen) => screen.classList.toggle("active", screen.id === id));
    document.body.dataset.screen = id;
    window.scrollTo({ top: 0, behavior: "instant" });
    $("#globalStatus").hidden = true;
    if (id === "captureScreen") offerClipboardImage();
  }

  function showNotice(message, isError = false) {
    const notice = $("#globalStatus");
    notice.textContent = message;
    notice.className = `notice${isError ? " error" : ""}`;
    notice.hidden = false;
  }

  function stopPolling() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  function valueAtPath(object, path) {
    return path.split(".").reduce((value, key) => value?.[key], object);
  }

  function setAtPath(object, path, value) {
    const keys = path.split(".");
    const final = keys.pop();
    const target = keys.reduce((current, key) => current[key], object);
    target[final] = path.endsWith(".axis") && value !== null ? Number(value) : value;
  }

  function fieldForPath(path) {
    return [...document.querySelectorAll("[data-path]")].find((input) => input.dataset.path === path) || null;
  }

  function statusLabel(status) {
    if (status === "READY_FOR_REVIEW") return "READY TO SUBMIT";
    if (status === "NEW") return "QUEUED";
    return String(status || "NEW").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    // Compact for a dense list: the year only when it is not this one.
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleString([], { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit" });
  }

  async function searchCustomers() {
    const query = $("#customerSearch").value.trim();
    state.selectedCustomer = null;
    renderSelectedCustomer();
    clearTimeout(state.customerTimer);
    if (query.length < 2) return showFrequentCustomers();
    state.customerTimer = setTimeout(async () => {
      try {
        const payload = await api(`/api/rx-capture/customers?q=${encodeURIComponent(query)}`);
        if ($("#customerSearch").value.trim() === query) renderCustomerResults(payload.customers || []);
      } catch (error) {
        renderCustomerResults([]);
        showNotice(error.message, true);
      }
    }, 180);
  }

  // Customer matches use the same list as every other dropdown: it floats
  // under the search field, and Up/Down + Enter pick without the mouse.
  function renderCustomerResults(customers) {
    const results = $("#customerResults");
    const search = $("#customerSearch");
    state.customerMatches = customers;
    state.customerActive = customers.length ? 0 : -1;
    results.replaceChildren(...customers.map((customer, index) => {
      const button = document.createElement("button");
      button.id = `customer-option-${index}`;
      button.type = "button";
      button.className = `cbopt customer-result${index === state.customerActive ? " act" : ""}`;
      button.tabIndex = -1;
      button.setAttribute("role", "option");
      const name = document.createElement("strong");
      name.textContent = customer.name;
      const detail = document.createElement("small");
      detail.textContent = `${customer.account} · ID ${customer.id}`;
      button.append(name, detail);
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => pickCustomer(customer));
      return button;
    }));
    results.hidden = customers.length === 0;
    results.classList.toggle("on", customers.length > 0);
    search.setAttribute("aria-expanded", String(customers.length > 0));
    if (customers.length) search.setAttribute("aria-activedescendant", `customer-option-${state.customerActive}`);
    else search.removeAttribute("aria-activedescendant");
    positionCustomerResults();
  }

  function positionCustomerResults() {
    const results = $("#customerResults");
    if (results.hidden) return;
    const rect = $("#customerSearch").getBoundingClientRect();
    Object.assign(results.style, { left: `${rect.left}px`, top: `${rect.bottom + 4}px`, width: `${rect.width}px` });
  }

  function pickCustomer(customer) {
    state.selectedCustomer = customer;
    $("#customerSearch").value = customer.name;
    renderSelectedCustomer();
    renderCustomerResults([]);
  }

  function customerSearchKeys(event) {
    const matches = state.customerMatches || [];
    if (!matches.length || !["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Escape") return renderCustomerResults([]);
    if (event.key === "Enter") return pickCustomer(matches[Math.max(state.customerActive, 0)]);
    state.customerActive = Math.min(Math.max(state.customerActive + (event.key === "ArrowDown" ? 1 : -1), 0), matches.length - 1);
    [...$("#customerResults").children].forEach((option, index) => option.classList.toggle("act", index === state.customerActive));
    $("#customerSearch").setAttribute("aria-activedescendant", `customer-option-${state.customerActive}`);
    $("#customerResults").children[state.customerActive]?.scrollIntoView({ block: "nearest" });
  }

  function renderSelectedCustomer() {
    const selected = $("#selectedCustomer");
    if (!state.selectedCustomer) {
      selected.textContent = "Search and select the customer before photographing or dictating the prescription.";
      selected.classList.remove("is-selected");
      return;
    }
    selected.textContent = `Selected: ${state.selectedCustomer.name} (${state.selectedCustomer.account}, ID ${state.selectedCustomer.id})`;
    selected.classList.add("is-selected");
  }

  function clearSelectedCustomer() {
    state.selectedCustomer = null;
    renderCustomerResults([]);
    renderSelectedCustomer();
  }

  function normalizePatientName(value) {
    const name = window.RxValidation.stripPatientTitle(value).replace(/\s+/g, " ");
    if (!name) return null;
    if (name.includes(",")) {
      const [last, ...first] = name.split(",");
      return (first.join(" ").trim() ? `${last.trim()}, ${first.join(" ").trim()}` : last.trim()).toUpperCase();
    }
    const parts = name.split(" ");
    if (parts.length < 2) return name.toUpperCase();
    const last = parts.pop();
    return `${last}, ${parts.join(" ")}`.toUpperCase();
  }

  function uppercaseInputValue(input) {
    const uppercase = input.value.toUpperCase();
    if (uppercase !== input.value) input.value = uppercase;
  }

  async function api(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...options });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) returnAfterSignIn();
    if (!response.ok) throw Object.assign(new Error(payload.error || `Request failed (${response.status}).`), { status: response.status });
    return payload;
  }

  // The session has expired: sign in on the home page, then come straight back here.
  function returnAfterSignIn() {
    if (state.signingIn) return;
    state.signingIn = true;
    stopPolling();
    location.assign(`/?next=${encodeURIComponent(location.pathname + location.search)}`);
  }

  // ---- Voice / typed intake -------------------------------------------------
  // The capture page records clips, transcribes each one, splits the text into
  // labelled boxes the employee checks and edits, and submits that text for
  // extraction instead of photos. Audio stays in page memory only until its
  // transcription succeeds.
  const MAX_CLIP_MS = 3 * 60 * 1000;
  const MIN_CLIP_MS = 1000;
  const SILENCE_LEVEL = 0.02;

  function emptyVoice() {
    return { segments: {}, clips: [], clipCount: 0, raw: "", recording: null, readiness: null };
  }

  function switchMode(mode) {
    if (mode === state.mode) return true;
    const hasPhotos = Boolean(state.images.primary);
    const hasDictation = hasVoiceContent();
    const hasBulk = state.bulk.items.some((item) => item.status === "ready" || item.status === "error");
    if (state.mode === "photo" && hasPhotos && !confirm(mode === "voice" ? "Discard the selected photos and dictate instead?" : "Discard the selected photo and upload files in bulk instead?")) return false;
    if (state.mode === "voice" && (hasDictation || state.voice.recording) && !confirm(mode === "photo" ? "Discard the dictation and use photos instead?" : "Discard the dictation and upload files in bulk instead?")) return false;
    if (state.mode === "bulk" && hasBulk && !confirm("Clear the files waiting to upload?")) return false;
    if (state.mode === "photo") {
      state.images = {};
      previewFile("primary");
    } else if (state.mode === "voice") {
      stopRecording(true);
      state.voice = emptyVoice();
      renderSegmentBoxes();
      renderClips();
    } else if (state.mode === "bulk") {
      resetBulk();
    }
    state.mode = mode;
    document.querySelectorAll("[data-mode]").forEach((button) => {
      const selected = button.dataset.mode === mode;
      button.setAttribute("aria-checked", String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    $("#photoMode").hidden = mode !== "photo";
    $("#voiceMode").hidden = mode !== "voice";
    $("#bulkMode").hidden = mode !== "bulk";
    $("#manualEntryButton").hidden = mode === "bulk";
    renderBulk();
    if (mode === "voice") checkVoiceReadiness();
    return true;
  }

  function modeSwitchKeys(event) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const options = [...document.querySelectorAll("[data-mode]")];
    const current = options.indexOf(event.currentTarget);
    const direction = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : -1;
    const next = event.key === "Home" ? options[0]
      : event.key === "End" ? options.at(-1)
        : options[(current + direction + options.length) % options.length];
    if (switchMode(next.dataset.mode)) next.focus();
    else event.currentTarget.focus();
  }

  function hasVoiceContent() {
    return Object.values(currentSegments()).some(Boolean) || state.voice.clips.length > 0;
  }

  // Recording needs a secure page, a recorder, and the server's AI key. Typing
  // into the boxes still works when any of them is missing.
  async function checkVoiceReadiness() {
    let reason = null;
    if (!window.isSecureContext) reason = "This device doesn't trust the OptiLens certificate, so the microphone is blocked. Install it from /cert, or type into the boxes below.";
    else if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) reason = "This browser can't record audio. Type into the boxes below, or use a current Chrome, Edge or Safari.";
    if (!reason && state.voice.readiness === null) {
      try {
        const status = await api("/api/rx-capture/voice-status");
        if (!status.available) reason = status.reason || "Voice transcription is not available.";
      } catch (error) {
        reason = error.message;
      }
    }
    state.voice.readiness = reason || "";
    const button = $("#recordButton");
    button.disabled = Boolean(reason);
    if (reason) setVoiceStatus(reason, true);
  }

  function captureShortcuts(event) {
    if (!$("#captureScreen").classList.contains("active")) return;
    if (!(event.altKey && !event.ctrlKey && !event.metaKey && event.code === "KeyV")) return;
    event.preventDefault();
    if (state.mode !== "voice") switchMode("voice");
    else if (!$("#recordButton").disabled) toggleRecording();
  }

  async function toggleRecording() {
    if (state.voice.recording) return stopRecording(false);
    if (state.voice.readiness === null) await checkVoiceReadiness();
    if ($("#recordButton").disabled) return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      const blocked = error?.name === "NotAllowedError" || error?.name === "SecurityError";
      setVoiceStatus(blocked ? "Microphone blocked. Allow the microphone for this site in the browser settings, or type into the boxes below." : "No microphone was found. Type into the boxes below.", true);
      return;
    }
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    const recording = { recorder, stream, chunks, startedAt: Date.now(), peak: 0, discard: false };
    recording.meter = startLevelMeter(stream, recording);
    recorder.addEventListener("dataavailable", (event) => { if (event.data?.size) chunks.push(event.data); });
    recorder.addEventListener("stop", () => finishRecording(recording));
    recording.limit = setTimeout(() => stopRecording(false), MAX_CLIP_MS);
    recording.tick = setInterval(renderRecordTimer, 250);
    state.voice.recording = recording;
    recorder.start();
    $("#recordButton").classList.add("is-recording");
    $("#recordLabel").textContent = "Stop";
    setVoiceStatus("Listening… tap Stop (or Alt+V) when you have finished.");
    renderRecordTimer();
  }

  function stopRecording(discard) {
    const recording = state.voice.recording;
    if (!recording) return;
    recording.discard = discard;
    if (recording.recorder.state !== "inactive") recording.recorder.stop();
  }

  function startLevelMeter(stream, recording) {
    try {
      const context = new (window.AudioContext || window.webkitAudioContext)();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      // A timer, not animation frames: frames stop when the page is hidden,
      // which would leave the peak at zero and reject a good recording.
      recording.sampler = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
        recording.peak = Math.max(recording.peak, level);
        $("#recordLevel").value = level;
      }, 100);
      if (context.state !== "running") context.resume().catch(() => { recording.peak = 1; });
      return context;
    } catch {
      recording.peak = 1;
      return null;
    }
  }

  function renderRecordTimer() {
    const recording = state.voice.recording;
    const elapsed = recording ? Date.now() - recording.startedAt : 0;
    const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;
    $("#recordTimer").textContent = `${clock(elapsed)} / ${clock(MAX_CLIP_MS)}`;
  }

  async function finishRecording(recording) {
    clearTimeout(recording.limit);
    clearInterval(recording.tick);
    clearInterval(recording.sampler);
    // If the meter never ran, the level is unknown: do not reject the clip for it.
    if (!recording.meter || recording.meter.state !== "running") recording.peak = Math.max(recording.peak, 1);
    recording.stream.getTracks().forEach((track) => track.stop());
    recording.meter?.close?.().catch?.(() => {});
    state.voice.recording = null;
    $("#recordButton").classList.remove("is-recording");
    $("#recordLabel").textContent = "Record";
    $("#recordLevel").value = 0;
    renderRecordTimer();
    if (recording.discard) return;
    const durationMs = Date.now() - recording.startedAt;
    // Near-silent clips are dropped here: speech models invent text for silence.
    if (durationMs < MIN_CLIP_MS || recording.peak < SILENCE_LEVEL) {
      setVoiceStatus("Nothing heard. Check the microphone and try again.", true);
      return;
    }
    const blob = new Blob(recording.chunks, { type: recording.recorder.mimeType || recording.chunks[0]?.type || "audio/webm" });
    const clip = { id: `clip-${Date.now()}`, blob, durationMs, status: "pending", error: null };
    state.voice.clips.push(clip);
    renderClips();
    await transcribeClip(clip);
  }

  async function transcribeClip(clip) {
    clip.status = "working";
    clip.error = null;
    renderClips();
    setVoiceStatus("Transcribing…");
    try {
      const audio = await blobDataUrl(clip.blob);
      const result = await api("/api/rx-capture/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audio, durationMs: clip.durationMs })
      });
      state.voice.segments = window.RxVoice.mergeIntoSegments(currentSegments(), result.pieces || []);
      state.voice.raw = [state.voice.raw, result.text].filter(Boolean).join("\n");
      state.voice.clipCount += 1;
      state.voice.clips = state.voice.clips.filter((item) => item !== clip);
      renderSegmentBoxes();
      renderClips();
      setVoiceStatus(result.text ? "Check every box against the prescription, correct any words, then submit for extraction." : "Nothing was transcribed from that recording. Try again.", !result.text);
    } catch (error) {
      clip.status = "failed";
      clip.error = error.message;
      renderClips();
      setVoiceStatus(`${error.message} Retry the recording below, or use ENTER RX MANUALLY (the customer stays selected).`, true);
    }
  }

  function renderClips() {
    const list = $("#clipList");
    list.replaceChildren(...state.voice.clips.map((clip) => {
      const item = document.createElement("li");
      item.className = `clip clip-${clip.status}`;
      const label = document.createElement("span");
      label.textContent = clip.status === "failed"
        ? `Recording (${Math.round(clip.durationMs / 1000)} s) not transcribed: ${clip.error}`
        : `Recording (${Math.round(clip.durationMs / 1000)} s) — transcribing…`;
      item.append(label);
      if (clip.status === "failed") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "inline-action";
        retry.textContent = "Retry transcription";
        retry.addEventListener("click", () => transcribeClip(clip));
        const drop = document.createElement("button");
        drop.type = "button";
        drop.className = "inline-action";
        drop.textContent = "Discard";
        drop.addEventListener("click", () => {
          state.voice.clips = state.voice.clips.filter((item) => item !== clip);
          renderClips();
        });
        item.append(retry, drop);
      }
      return item;
    }));
    list.hidden = state.voice.clips.length === 0;
  }

  // One box per section. Edits never re-split: once touched, the label is the
  // employee's call. New clips are split and appended to the matching boxes.
  function renderSegmentBoxes() {
    const container = $("#segmentBoxes");
    const segments = state.voice.segments || {};
    container.replaceChildren(...window.RxVoice.SEGMENTS.map(({ key, label }) => {
      const wrap = document.createElement("label");
      wrap.className = `segment-box segment-${key}`;
      wrap.dataset.segment = key;
      const title = document.createElement("span");
      title.className = "segment-label";
      title.textContent = label;
      const box = document.createElement("textarea");
      box.rows = 1;
      box.dataset.segmentInput = key;
      box.value = segments[key] || "";
      box.setAttribute("autocomplete", "off");
      box.setAttribute("spellcheck", "false");
      const hint = document.createElement("small");
      hint.className = "segment-hint";
      wrap.append(title, box, hint);
      box.addEventListener("input", () => {
        state.voice.segments = { ...currentSegments(), [key]: box.value };
        autoGrow(box);
        renderSegmentHints();
      });
      return wrap;
    }));
    container.querySelectorAll("textarea").forEach(autoGrow);
    renderSegmentHints();
  }

  function renderSegmentHints() {
    const segments = currentSegments();
    document.querySelectorAll("[data-segment]").forEach((wrap) => {
      const key = wrap.dataset.segment;
      const words = window.RxVoice.correctionWords(segments[key]);
      const hint = wrap.querySelector(".segment-hint");
      hint.textContent = words.length ? `Contains a correction (${words.map((word) => `"${word}"`).join(", ")}). Leave only the final value.` : "";
      wrap.classList.toggle("has-correction", words.length > 0);
      wrap.classList.toggle("is-empty", !segments[key]);
    });
    const unassigned = String(segments.unassigned || "").split("\n").filter((line) => line.trim()).length;
    const note = $("#unassignedNote");
    note.hidden = unassigned === 0;
    note.textContent = `${unassigned} unassigned phrase${unassigned === 1 ? "" : "s"}. They are still read at extraction; move any value into the right box if it belongs to an eye.`;
  }

  function currentSegments() {
    const segments = { ...(state.voice.segments || {}) };
    document.querySelectorAll("[data-segment-input]").forEach((box) => { segments[box.dataset.segmentInput] = box.value; });
    return segments;
  }

  function autoGrow(box) {
    box.style.height = "auto";
    box.style.height = `${Math.max(box.scrollHeight, 44)}px`;
  }

  function setVoiceStatus(message, isError = false) {
    const status = $("#voiceStatus");
    status.textContent = message;
    status.classList.toggle("error", isError);
  }

  async function submitDictation() {
    if (!state.selectedCustomer) return showNotice("Select the ERP customer before submitting the prescription.", true);
    if (state.voice.recording) return showNotice("Stop the recording before submitting.", true);
    if (state.voice.clips.length) return showNotice("A recording has not been transcribed yet. Retry or discard it first.", true);
    const segments = currentSegments();
    if (!Object.values(segments).some((text) => String(text || "").trim())) return showNotice("Record or type the prescription first.", true);
    const button = $("#submitCaptureButton");
    button.disabled = true;
    button.textContent = "SUBMITTING…";
    try {
      const payload = await api("/api/rx-capture/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customer: state.selectedCustomer, transcript: { segments, raw: state.voice.raw, clipCount: state.voice.clipCount } })
      });
      resetCapture();
      await showOrder(payload.order);
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = "SUBMIT FOR EXTRACTION";
    }
  }

  function warnUnsavedDictation(event) {
    if (!$("#captureScreen").classList.contains("active")) return;
    if (!state.voice.recording && !state.voice.clips.length) return;
    event.preventDefault();
    event.returnValue = "";
  }

  function voiceFlagText(flag) {
    return flag.evidence ? `${flag.reason}: "${flag.evidence}"` : flag.reason;
  }

  function blobDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("The recording could not be read."));
      reader.readAsDataURL(blob);
    });
  }

  // Before typing, the customer box offers this employee's frequent customers.
  async function showFrequentCustomers() {
    if ($("#customerSearch").value.trim().length >= 2 || state.selectedCustomer) return;
    try {
      state.frequentCustomers ||= (await api("/api/rx-capture/customers/frequent")).customers || [];
      if (document.activeElement === $("#customerSearch") && $("#customerSearch").value.trim().length < 2) renderCustomerResults(state.frequentCustomers);
    } catch {
      renderCustomerResults([]);
    }
  }

  init();
})();
