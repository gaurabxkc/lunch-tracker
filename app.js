(function () {
  const { calcEqualSplit, calcPayment, formatRs } = window.LunchCalc;
  const CFG = window.LUNCH_CONFIG;

  const LS_API_URL = "lunch_api_url";
  const LS_PIN = "lunch_admin_pin";
  const LS_CACHE = "lunch_state_cache";

  const state = {
    apiUrl: localStorage.getItem(LS_API_URL) || CFG.API_URL || "",
    pin: localStorage.getItem(LS_PIN) || "",
    balances: [],
    logs: [],
    updatedAt: null,
    activeTab: "balances",
    addMode: "custom", // custom | split | payment
    splitInputMode: "total", // total | perPerson
    splitSelected: new Set(CFG.FRIENDS.map((f) => f.key)),
    splitIncludeMe: false,
    splitPaidBy: "me",
    paymentFriend: CFG.FRIENDS[0].key,
    historyFilter: "all",
    historyQuery: "",
    lastAddedRow: null,
    submitting: false,
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg, type = "ok") {
    const el = $("toast");
    el.textContent = msg;
    el.className = `toast ${type}`;
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  function friendLabel(key) {
    const f = CFG.FRIENDS.find((x) => x.key === key);
    return f ? f.label : key;
  }

  // ==================== API ====================
  async function apiGet() {
    if (!state.apiUrl) {
      $("sync-status").textContent = "Set Apps Script URL in ⚙ Settings";
      return;
    }
    $("sync-status").textContent = "Syncing...";
    try {
      const res = await fetch(`${state.apiUrl}?action=state&limit=60`, {
        method: "GET",
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to load");
      applyState(data);
      localStorage.setItem(LS_CACHE, JSON.stringify(data));
    } catch (err) {
      $("sync-status").textContent = "Offline / sync error";
      showToast(err.message || "Sync failed", "err");
    }
  }

  async function apiPost(payload) {
    if (!state.apiUrl) {
      throw new Error("Apps Script URL is not configured");
    }
    // text/plain avoids CORS preflight on Google Apps Script Web Apps
    const res = await fetch(state.apiUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function applyState(data) {
    state.balances = data.balances || [];
    state.logs = data.logs || [];
    state.updatedAt = data.updatedAt || new Date().toISOString();

    const t = new Date(state.updatedAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    $("sync-status").textContent = `Synced ${t}`;

    renderBalances();
    renderHistory();
    updatePaymentHint();
  }

  // ==================== RENDERERS ====================
  function renderBalances() {
    const list = $("balances-list");
    const items = state.balances.length
      ? state.balances
      : CFG.FRIENDS.map((f) => ({
          key: f.key,
          label: f.label,
          fullName: f.fullName,
          balance: 0,
        }));

    const total = items.reduce((s, x) => s + (Number(x.balance) || 0), 0);
    $("total-owed").textContent = formatRs(total);

    list.innerHTML = "";
    items.forEach((item) => {
      const bal = Number(item.balance) || 0;
      const cls = bal > 0 ? "pos" : bal < 0 ? "neg" : "zero";
      const card = document.createElement("div");
      card.className = "balance-card";
      card.innerHTML = `
        <div class="friend-meta">
          <div class="avatar">${(item.label || "?")[0].toUpperCase()}</div>
          <div>
            <div class="friend-name">${item.label}</div>
            <div class="friend-sub">${item.fullName || ""}</div>
          </div>
        </div>
        <div class="balance-val ${cls}">${formatRs(bal)}</div>
      `;
      card.addEventListener("click", () => {
        state.historyFilter = item.key;
        renderHistoryFilterChips();
        renderHistory();
        switchTab("history");
      });
      list.appendChild(card);
    });
  }

  function renderHistoryFilterChips() {
    const wrap = $("history-filter-chips");
    wrap.innerHTML = "";
    const options = [{ key: "all", label: "All" }, ...CFG.FRIENDS];
    options.forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `preset-pill ${state.historyFilter === opt.key ? "active" : ""}`;
      btn.textContent = opt.label;
      btn.addEventListener("click", () => {
        state.historyFilter = opt.key;
        renderHistoryFilterChips();
        renderHistory();
      });
      wrap.appendChild(btn);
    });
  }

  function renderHistory() {
    const list = $("history-list");
    const q = state.historyQuery.trim().toLowerCase();

    const filtered = state.logs.filter((log) => {
      if (state.historyFilter !== "all") {
        const val = Number(log.amounts && log.amounts[state.historyFilter]) || 0;
        if (val === 0) return false;
      }
      if (q) {
        const hay = `${log.remarks || ""} ${log.date || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Undo banner
    const undoBanner = $("undo-banner");
    if (state.pin && state.lastAddedRow && state.logs[0] && state.logs[0].rowIndex === state.lastAddedRow) {
      undoBanner.classList.remove("hidden");
      $("undo-text").textContent = `Saved: ${state.logs[0].remarks || "Entry"} (row ${state.lastAddedRow})`;
    } else {
      undoBanner.classList.add("hidden");
    }

    if (!filtered.length) {
      list.innerHTML = `<div class="card muted" style="text-align:center;">No entries found</div>`;
      return;
    }

    list.innerHTML = "";
    filtered.forEach((log) => {
      const card = document.createElement("div");
      card.className = "log-card";

      const tags = [];
      if (log.me) {
        tags.push(`<span class="log-tag me">Me ${formatRs(log.me)}</span>`);
      }
      CFG.FRIENDS.forEach((f) => {
        const v = Number(log.amounts && log.amounts[f.key]) || 0;
        if (v !== 0) {
          const cls = v > 0 ? "pos" : "neg";
          const sign = v > 0 ? "+" : "";
          tags.push(`<span class="log-tag ${cls}">${f.label} ${sign}${v}</span>`);
        }
      });

      card.innerHTML = `
        <div class="log-head">
          <span class="log-remark">${escapeHtml(log.remarks || "Expense")}</span>
          <span class="log-date">${escapeHtml(log.date || `Row ${log.rowIndex}`)}</span>
        </div>
        <div class="log-tags">${tags.join("")}</div>
      `;
      list.appendChild(card);
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]));
  }

  // ==================== ADD FORM SETUP ====================
  function initAddForm() {
    // Custom inputs
    const customWrap = $("custom-inputs");
    customWrap.innerHTML = "";
    CFG.FRIENDS.forEach((f) => {
      const row = document.createElement("div");
      row.className = "friend-input-row";
      row.innerHTML = `
        <label for="amt-${f.key}">${f.label}</label>
        <div class="amt-wrap">
          <input id="amt-${f.key}" data-friend="${f.key}" type="number" inputmode="decimal" step="any" placeholder="0" class="amt-input" />
          <button type="button" class="quick-add" data-add="50" data-target="amt-${f.key}">+50</button>
          <button type="button" class="quick-add" data-add="100" data-target="amt-${f.key}">+100</button>
        </div>
      `;
      customWrap.appendChild(row);
    });

    customWrap.addEventListener("click", (e) => {
      const btn = e.target.closest(".quick-add");
      if (!btn) return;
      const input = $(btn.dataset.target);
      const cur = Number(input.value) || 0;
      input.value = cur + Number(btn.dataset.add);
      updatePreview();
    });

    customWrap.addEventListener("input", updatePreview);
    $("custom-me").addEventListener("input", updatePreview);

    // Split participant chips
    const splitChips = $("split-chips");
    splitChips.innerHTML = "";
    const meChip = document.createElement("button");
    meChip.type = "button";
    meChip.className = "chip";
    meChip.textContent = "Me";
    meChip.addEventListener("click", () => {
      state.splitIncludeMe = !state.splitIncludeMe;
      meChip.classList.toggle("active", state.splitIncludeMe);
      updatePreview();
    });
    splitChips.appendChild(meChip);

    CFG.FRIENDS.forEach((f) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip active";
      chip.textContent = f.label;
      chip.addEventListener("click", () => {
        if (state.splitSelected.has(f.key)) {
          state.splitSelected.delete(f.key);
          chip.classList.remove("active");
        } else {
          state.splitSelected.add(f.key);
          chip.classList.add("active");
        }
        updatePreview();
      });
      splitChips.appendChild(chip);
    });

    // Payer chips
    const payerChips = $("payer-chips");
    payerChips.innerHTML = "";
    [{ key: "me", label: "Me" }, ...CFG.FRIENDS].forEach((p) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `chip ${p.key === "me" ? "active" : ""}`;
      chip.textContent = p.label;
      chip.dataset.payer = p.key;
      chip.addEventListener("click", () => {
        state.splitPaidBy = p.key;
        payerChips.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        updatePreview();
      });
      payerChips.appendChild(chip);
    });

    // Payment friend chips
    const payChips = $("payment-chips");
    payChips.innerHTML = "";
    CFG.FRIENDS.forEach((f, idx) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `chip ${idx === 0 ? "active" : ""}`;
      chip.textContent = f.label;
      chip.addEventListener("click", () => {
        state.paymentFriend = f.key;
        payChips.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        updatePaymentHint();
        updatePreview();
      });
      payChips.appendChild(chip);
    });

    // Remark presets
    const presetWrap = $("remark-presets");
    presetWrap.innerHTML = "";
    CFG.REMARK_PRESETS.forEach((word) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "preset-pill";
      pill.textContent = word;
      pill.addEventListener("click", () => {
        $("entry-remarks").value = word;
        updatePreview();
      });
      presetWrap.appendChild(pill);
    });

    // Mode tabs
    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.addMode = btn.dataset.mode;
        document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        document.querySelectorAll(".mode-panel").forEach((p) => p.classList.remove("active"));
        $(`mode-${state.addMode}`).classList.add("active");
        updatePreview();
      });
    });

    // Split input type toggle
    document.querySelectorAll(".mini-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.splitInputMode = btn.dataset.splitType;
        document.querySelectorAll(".mini-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        $("split-amount").placeholder =
          state.splitInputMode === "total" ? "e.g. 560" : "e.g. 140";
        updatePreview();
      });
    });

    $("split-amount").addEventListener("input", updatePreview);
    $("payment-amount").addEventListener("input", updatePreview);
    $("entry-remarks").addEventListener("input", updatePreview);

    $("btn-full-balance").addEventListener("click", () => {
      const item = state.balances.find((b) => b.key === state.paymentFriend);
      if (item && item.balance > 0) {
        $("payment-amount").value = item.balance;
        updatePreview();
      } else {
        showToast("Balance is already 0 or negative", "err");
      }
    });

    $("btn-submit").addEventListener("click", handleSubmit);
  }

  function updatePaymentHint() {
    const item = state.balances.find((b) => b.key === state.paymentFriend);
    const bal = item ? Number(item.balance) || 0 : 0;
    $("payment-current-bal").textContent = `${friendLabel(state.paymentFriend)}'s current balance: ${formatRs(bal)}`;
  }

  function buildPayloadFromForm() {
    const remarks = $("entry-remarks").value.trim();

    if (state.addMode === "custom") {
      const amounts = {};
      CFG.FRIENDS.forEach((f) => {
        const val = Number($(`amt-${f.key}`).value) || 0;
        if (val !== 0) amounts[f.key] = val;
      });
      const me = Number($("custom-me").value) || 0;
      return { me, amounts, remarks };
    }

    if (state.addMode === "split") {
      const num = Number($("split-amount").value) || 0;
      const calc = calcEqualSplit({
        total: num,
        perPerson: num,
        inputMode: state.splitInputMode,
        participants: Array.from(state.splitSelected),
        includeMe: state.splitIncludeMe,
        paidBy: state.splitPaidBy,
      });
      return { me: calc.me, amounts: calc.amounts, remarks, share: calc.share };
    }

    // payment
    const amt = Number($("payment-amount").value) || 0;
    return calcPayment({
      friendKey: state.paymentFriend,
      friendLabel: friendLabel(state.paymentFriend),
      amount: amt,
      remarks,
    });
  }

  function updatePreview() {
    const preview = $("entry-preview");
    const p = buildPayloadFromForm();
    const parts = [];
    if (p.me) parts.push(`Me: ${p.me}`);
    Object.entries(p.amounts || {}).forEach(([k, v]) => {
      parts.push(`${friendLabel(k)}: ${v > 0 ? "+" : ""}${v}`);
    });

    if (!parts.length) {
      preview.classList.add("hidden");
      return;
    }
    const label = p.remarks ? ` (${p.remarks})` : "";
    preview.textContent = `Will log: ${parts.join(" · ")}${label}`;
    preview.classList.remove("hidden");
  }

  function clearForm() {
    CFG.FRIENDS.forEach((f) => {
      $(`amt-${f.key}`).value = "";
    });
    $("custom-me").value = "";
    $("split-amount").value = "";
    $("payment-amount").value = "";
    $("entry-remarks").value = "";
    updatePreview();
  }

  async function handleSubmit() {
    if (state.submitting) return;
    const payload = buildPayloadFromForm();
    const hasValues =
      payload.me !== 0 || Object.keys(payload.amounts || {}).length > 0;
    if (!hasValues) {
      showToast("Enter at least one amount", "err");
      return;
    }

    state.submitting = true;
    const btn = $("btn-submit");
    btn.disabled = true;
    btn.textContent = "Saving...";

    try {
      const res = await apiPost({
        action: "add_entry",
        pin: state.pin,
        me: payload.me,
        amounts: payload.amounts,
        remarks: payload.remarks,
      });
      state.lastAddedRow = res.rowIndex;
      applyState(res);
      localStorage.setItem(LS_CACHE, JSON.stringify(res));
      clearForm();
      showToast("Saved to Google Sheets ✓");
      switchTab("balances");
    } catch (err) {
      showToast(err.message || "Failed to save", "err");
    } finally {
      state.submitting = false;
      btn.disabled = false;
      btn.textContent = "Save to Google Sheets";
    }
  }

  // ==================== ADMIN UNLOCK / SETTINGS ====================
  function updateAdminUI() {
    const unlocked = Boolean(state.pin);
    $("admin-lock").classList.toggle("hidden", unlocked);
    $("admin-form").classList.toggle("hidden", !unlocked);
    $("admin-status-text").textContent = unlocked
      ? "Admin unlocked on this device"
      : "Read-only mode";
    $("btn-lock-admin").classList.toggle("hidden", !unlocked);
  }

  async function handleUnlock() {
    const pin = $("pin-input").value.trim();
    const errEl = $("pin-error");
    errEl.classList.add("hidden");
    if (!pin) {
      errEl.textContent = "Enter your PIN";
      errEl.classList.remove("hidden");
      return;
    }
    $("btn-unlock").disabled = true;
    $("btn-unlock").textContent = "Checking...";
    try {
      await apiPost({ action: "verify_pin", pin });
      state.pin = pin;
      localStorage.setItem(LS_PIN, pin);
      $("pin-input").value = "";
      updateAdminUI();
      showToast("Admin unlocked ✓");
    } catch (err) {
      errEl.textContent = err.message || "Incorrect PIN";
      errEl.classList.remove("hidden");
    } finally {
      $("btn-unlock").disabled = false;
      $("btn-unlock").textContent = "Unlock Logging";
    }
  }

  async function handleUndo() {
    if (!state.lastAddedRow || !state.pin) return;
    $("btn-undo").disabled = true;
    try {
      const res = await apiPost({
        action: "undo_entry",
        pin: state.pin,
        rowIndex: state.lastAddedRow,
      });
      state.lastAddedRow = null;
      applyState(res);
      localStorage.setItem(LS_CACHE, JSON.stringify(res));
      showToast("Entry undone");
    } catch (err) {
      showToast(err.message || "Could not undo", "err");
    } finally {
      $("btn-undo").disabled = false;
    }
  }

  // ==================== NAVIGATION ====================
  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $(`tab-${tab}`).classList.add("active");
    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tab);
    });
  }

  function init() {
    // Load cached state for instant startup
    try {
      const cached = JSON.parse(localStorage.getItem(LS_CACHE) || "null");
      if (cached && cached.balances) applyState(cached);
    } catch (_) {}

    initAddForm();
    renderHistoryFilterChips();
    updateAdminUI();

    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $("btn-refresh").addEventListener("click", apiGet);
    $("btn-unlock").addEventListener("click", handleUnlock);
    $("pin-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") handleUnlock();
    });
    $("btn-undo").addEventListener("click", handleUndo);

    $("history-search").addEventListener("input", (e) => {
      state.historyQuery = e.target.value;
      renderHistory();
    });

    // Settings modal
    $("btn-settings").addEventListener("click", () => {
      $("api-url-input").value = state.apiUrl;
      $("settings-modal").classList.remove("hidden");
    });
    const closeSettings = () => $("settings-modal").classList.add("hidden");
    $("btn-close-settings").addEventListener("click", closeSettings);
    $("settings-modal").querySelector(".modal-backdrop").addEventListener("click", closeSettings);

    $("btn-save-url").addEventListener("click", () => {
      const url = $("api-url-input").value.trim();
      state.apiUrl = url;
      localStorage.setItem(LS_API_URL, url);
      closeSettings();
      showToast("API URL saved");
      apiGet();
    });

    $("btn-lock-admin").addEventListener("click", () => {
      state.pin = "";
      localStorage.removeItem(LS_PIN);
      updateAdminUI();
      closeSettings();
      showToast("Locked to read-only mode");
    });

    // Register Service Worker for PWA install
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    apiGet();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
