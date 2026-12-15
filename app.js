(function () {
  const { calcEqualSplit, calcPayment, parseQuickEntry, formatRs } = window.LunchCalc;
  const CFG = window.LUNCH_CONFIG;

  const LS_API_URL = "lunch_api_url";
  const LS_PIN = "lunch_admin_pin";
  const LS_CACHE = "lunch_state_cache";
  const LS_THEME = "lunch_theme";
  const LS_FONT = "lunch_font";

  const state = {
    apiUrl: localStorage.getItem(LS_API_URL) || CFG.API_URL || "",
    pin: localStorage.getItem(LS_PIN) || "",
    balances: [],
    logs: [],
    hasLoaded: false,
    updatedAt: null,
    activeTab: "balances",
    addMode: "custom",
    splitInputMode: "total",
    splitWholeRupees: true,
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

  function haptic(ms = 10) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms);
    } catch (_) {}
  }

  function showToast(msg, type = "ok") {
    const el = $("toast");
    el.textContent = msg;
    el.className = `toast ${type}`;
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2500);
  }

  function friendIndex(key) {
    const idx = CFG.FRIENDS.findIndex((x) => x.key === key);
    return idx >= 0 ? idx % 5 : 0;
  }

  function friendLabel(key) {
    const f = CFG.FRIENDS.find((x) => x.key === key);
    return f ? f.label : key;
  }

  function setSyncUI(statusText, mode = "ok") {
    $("sync-status").textContent = statusText;
    $("sync-dot").className = "sync-dot" + (mode === "syncing" ? " syncing" : mode === "error" ? " error" : "");
  }

  // ==================== THEME ====================
  function applyTheme(theme) {
    const isDark = theme === "dark";
    if (isDark) {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    const meta = $("meta-theme-color");
    if (meta) meta.setAttribute("content", isDark ? "#0E0F0C" : "#F2F5F7");
  }

  function toggleTheme() {
    haptic(8);
    const currentDark = document.documentElement.getAttribute("data-theme") === "dark";
    const next = currentDark ? "light" : "dark";
    localStorage.setItem(LS_THEME, next);
    applyTheme(next);
  }

  // ==================== SKELETONS ====================
  function renderSkeletons() {
    $("total-owed").innerHTML = `<span class="skel-box" style="display:inline-block;width:150px;height:40px;"></span>`;
    const list = $("balances-list");
    list.innerHTML = Array.from({ length: 5 })
      .map(
        () => `
      <div class="skel-row">
        <div style="display:flex;align-items:center;gap:12px;">
          <div class="skel-box" style="width:40px;height:40px;border-radius:50%;"></div>
          <div>
            <div class="skel-box" style="width:84px;height:14px;margin-bottom:6px;"></div>
            <div class="skel-box" style="width:120px;height:11px;"></div>
          </div>
        </div>
        <div class="skel-box" style="width:64px;height:16px;"></div>
      </div>`
      )
      .join("");
  }

  // ==================== API ====================
  async function apiGet() {
    if (!state.apiUrl) {
      setSyncUI("Set API URL in Settings", "error");
      return;
    }
    setSyncUI("Syncing...", "syncing");
    if (!state.hasLoaded) renderSkeletons();
    try {
      const res = await fetch(`${state.apiUrl}?action=state&limit=60`, { method: "GET" });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Sync failed");
      applyState(data);
      localStorage.setItem(LS_CACHE, JSON.stringify(data));
    } catch (err) {
      setSyncUI("Offline", "error");
      showToast(err.message || "Sync failed", "err");
    }
  }

  async function apiPost(payload) {
    if (!state.apiUrl) throw new Error("Apps Script URL is not configured");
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
    state.hasLoaded = true;
    state.updatedAt = data.updatedAt || new Date().toISOString();

    const t = new Date(state.updatedAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    setSyncUI(`Updated ${t}`, "ok");

    renderBalances();
    renderDynamicPresets();
    renderHistory();
    updatePaymentHint();
  }

  // ==================== DYNAMIC REMARK PRESETS ====================
  function renderDynamicPresets() {
    const counts = new Map();
    state.logs.forEach((l) => {
      const r = String(l.remarks || "").trim().toLowerCase();
      if (!r || r.includes("payment") || r.length > 22) return;
      counts.set(r, (counts.get(r) || 0) + 1);
    });
    const learned = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([word]) => word);

    const merged = Array.from(new Set([...learned, ...CFG.REMARK_PRESETS])).slice(0, 8);
    const presetWrap = $("remark-presets");
    presetWrap.innerHTML = "";
    merged.forEach((word) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "preset-pill";
      pill.textContent = word;
      pill.addEventListener("click", () => {
        haptic(8);
        $("entry-remarks").value = word;
        updatePreview();
      });
      presetWrap.appendChild(pill);
    });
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
    $("friends-count").textContent = `${items.length} people`;

    list.innerHTML = "";
    items.forEach((item) => {
      const bal = Number(item.balance) || 0;
      const cls = bal > 0 ? "pos" : bal < 0 ? "neg" : "zero";
      const idx = friendIndex(item.key);
      const row = document.createElement("div");
      row.className = "balance-row";
      row.innerHTML = `
        <div class="friend-meta">
          <div class="avatar av-${idx}">${(item.label || "?")[0].toUpperCase()}</div>
          <div>
            <div class="friend-name">${escapeHtml(item.label)}</div>
            <div class="friend-sub">${escapeHtml(item.fullName || "")}</div>
          </div>
        </div>
        <div class="balance-right">
          <div class="balance-val ${cls}">${formatRs(bal)}</div>
          <svg class="chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6"/>
          </svg>
        </div>
      `;
      row.addEventListener("click", () => {
        haptic(8);
        state.historyFilter = item.key;
        renderHistoryFilterChips();
        renderHistory();
        switchTab("history");
      });
      list.appendChild(row);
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
        haptic(8);
        state.historyFilter = opt.key;
        renderHistoryFilterChips();
        renderHistory();
      });
      wrap.appendChild(btn);
    });
  }

  function renderFriendBanner(filteredLogs) {
    const banner = $("friend-banner");
    if (state.historyFilter === "all") {
      banner.classList.add("hidden");
      return;
    }
    const key = state.historyFilter;
    const item = state.balances.find((b) => b.key === key) || {
      key,
      label: friendLabel(key),
      balance: 0,
    };
    const bal = Number(item.balance) || 0;
    const idx = friendIndex(key);

    $("fb-avatar").className = `avatar av-${idx}`;
    $("fb-avatar").textContent = (item.label || "?")[0].toUpperCase();
    $("fb-name").textContent = item.label;
    const balEl = $("fb-bal");
    balEl.textContent = formatRs(bal);
    balEl.className = `fb-balance${bal < 0 ? " neg" : ""}`;

    // Store filtered logs for Copy button
    banner._copyData = { item, bal, logs: filteredLogs.slice(0, 5) };
    banner.classList.remove("hidden");
  }

  function formatGroupDate(dateStr) {
    if (!dateStr) return "Earlier";
    const today = new Date();
    const fmt = (d) =>
      d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    const yest = new Date(today);
    yest.setDate(today.getDate() - 1);
    if (dateStr === fmt(today)) return "Today";
    if (dateStr === fmt(yest)) return "Yesterday";
    return dateStr;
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

    renderFriendBanner(filtered);

    const undoBanner = $("undo-banner");
    if (state.pin && state.lastAddedRow && state.logs[0] && state.logs[0].rowIndex === state.lastAddedRow) {
      undoBanner.classList.remove("hidden");
      $("undo-text").textContent = `Saved: ${state.logs[0].remarks || "Expense"}`;
    } else {
      undoBanner.classList.add("hidden");
    }

    if (!filtered.length) {
      list.innerHTML = `<div class="card padded muted" style="text-align:center;padding:28px;">No entries found</div>`;
      return;
    }

    // Group entries by date
    const groups = [];
    const groupMap = new Map();
    filtered.forEach((log) => {
      const label = formatGroupDate(log.date);
      if (!groupMap.has(label)) {
        const g = { label, items: [], total: 0 };
        groupMap.set(label, g);
        groups.push(g);
      }
      const g = groupMap.get(label);
      g.items.push(log);

      if (state.historyFilter !== "all") {
        g.total += Number(log.amounts && log.amounts[state.historyFilter]) || 0;
      } else {
        const rowSum = Object.values(log.amounts || {}).reduce(
          (s, v) => s + (Number(v) || 0),
          0
        );
        g.total += rowSum;
      }
    });

    list.innerHTML = "";
    groups.forEach((group) => {
      const header = document.createElement("div");
      header.className = "date-group-header";
      const totalStr =
        group.total !== 0
          ? `${group.total > 0 ? "+" : ""}${formatRs(group.total)}`
          : "";
      header.innerHTML = `
        <span class="date-group-label">${escapeHtml(group.label)}</span>
        <span class="date-group-total">${totalStr}</span>
      `;
      list.appendChild(header);

      group.items.forEach((log) => {
        const card = document.createElement("div");
        card.className = "log-card";

        const tags = [];
        if (log.me && state.historyFilter === "all") {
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
          </div>
          <div class="log-tags">${tags.join("")}</div>
        `;
        list.appendChild(card);
      });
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

  // ==================== ADD FORM ====================
  function setAddMode(mode) {
    state.addMode = mode;
    document.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === mode);
    });
    document.querySelectorAll(".mode-panel").forEach((p) => p.classList.remove("active"));
    $(`mode-${mode}`).classList.add("active");
    $("btn-submit").textContent = mode === "payment" ? "Record Payment" : "Save Expense";
    updatePaymentHint();
    updatePreview();
  }

  function selectPaymentFriend(key) {
    state.paymentFriend = key;
    const payChips = $("payment-chips");
    payChips.querySelectorAll(".chip").forEach((c) => {
      c.classList.toggle("active", c.dataset.friend === key);
    });
    updatePaymentHint();
  }

  function applyQuickType() {
    const input = $("quick-type-input");
    const parsed = parseQuickEntry(input.value, CFG.FRIENDS);
    if (!parsed) {
      showToast('Try "momo 560 all" or "k 55 h 65 khaja"', "err");
      return;
    }
    haptic(12);
    clearForm();

    if (parsed.mode === "payment") {
      setAddMode("payment");
      selectPaymentFriend(parsed.friendKey);
      $("payment-amount").value = parsed.amount;
      if (parsed.remarks) $("entry-remarks").value = parsed.remarks;
    } else if (parsed.mode === "split") {
      setAddMode("split");
      state.splitInputMode = parsed.inputMode;
      document.querySelectorAll(".mini-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.splitType === parsed.inputMode);
      });
      $("split-amount").value = parsed.amount;
      state.splitIncludeMe = parsed.includeMe;
      state.splitSelected = new Set(parsed.participants);
      state.splitPaidBy = parsed.paidBy;
      syncSplitChipUI();
      if (parsed.remarks) $("entry-remarks").value = parsed.remarks;
    } else {
      setAddMode("custom");
      Object.entries(parsed.amounts || {}).forEach(([k, v]) => {
        const el = $(`amt-${k}`);
        if (el) el.value = v;
      });
      if (parsed.me) $("custom-me").value = parsed.me;
      if (parsed.remarks) $("entry-remarks").value = parsed.remarks;
    }

    input.value = "";
    updatePaymentHint();
    updatePreview();
    showToast("Filled — review & tap Save");
  }

  function syncSplitChipUI() {
    const splitChips = $("split-chips");
    splitChips.querySelectorAll(".chip").forEach((c) => {
      const k = c.dataset.participant;
      if (k === "me") c.classList.toggle("active", state.splitIncludeMe);
      else c.classList.toggle("active", state.splitSelected.has(k));
    });
    const payerChips = $("payer-chips");
    payerChips.querySelectorAll(".chip").forEach((c) => {
      c.classList.toggle("active", c.dataset.payer === state.splitPaidBy);
    });
  }

  function handleRepeatLast() {
    const lastExpense = state.logs.find((l) => {
      const vals = Object.values(l.amounts || {});
      return vals.some((v) => Number(v) > 0);
    });
    if (!lastExpense) {
      showToast("No recent expense to repeat", "err");
      return;
    }
    haptic(10);
    clearForm();
    CFG.FRIENDS.forEach((f) => {
      const v = Number(lastExpense.amounts && lastExpense.amounts[f.key]) || 0;
      if (v !== 0) $(`amt-${f.key}`).value = v;
    });
    if (lastExpense.me) $("custom-me").value = lastExpense.me;
    if (lastExpense.remarks) $("entry-remarks").value = lastExpense.remarks;
    updatePreview();
    showToast(`Repeated: ${lastExpense.remarks || "last entry"}`);
  }

  function initAddForm() {
    const customWrap = $("custom-inputs");
    customWrap.innerHTML = "";
    CFG.FRIENDS.forEach((f, idx) => {
      const row = document.createElement("div");
      row.className = "friend-input-row";
      row.innerHTML = `
        <div class="friend-label-col">
          <span class="mini-av av-${idx % 5}">${f.label[0]}</span>
          <label for="amt-${f.key}">${f.label}</label>
        </div>
        <div class="amt-wrap">
          <input id="amt-${f.key}" data-friend="${f.key}" type="number" inputmode="decimal" step="any" placeholder="0" class="amt-input" />
          <button type="button" class="quick-add" data-add="20" data-target="amt-${f.key}">+20</button>
          <button type="button" class="quick-add" data-add="50" data-target="amt-${f.key}">+50</button>
        </div>
      `;
      customWrap.appendChild(row);
    });

    customWrap.addEventListener("click", (e) => {
      const btn = e.target.closest(".quick-add");
      if (!btn) return;
      haptic(8);
      const input = $(btn.dataset.target);
      const cur = Number(input.value) || 0;
      input.value = cur + Number(btn.dataset.add);
      updatePreview();
    });

    customWrap.addEventListener("input", updatePreview);
    $("custom-me").addEventListener("input", updatePreview);

    $("btn-repeat-last").addEventListener("click", handleRepeatLast);
    $("btn-clear-custom").addEventListener("click", () => {
      haptic(8);
      clearForm();
    });

    $("btn-quick-fill").addEventListener("click", applyQuickType);
    $("quick-type-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyQuickType();
      }
    });

    // Split chips
    const splitChips = $("split-chips");
    splitChips.innerHTML = "";
    const meChip = document.createElement("button");
    meChip.type = "button";
    meChip.className = "chip";
    meChip.dataset.participant = "me";
    meChip.textContent = "Me";
    meChip.addEventListener("click", () => {
      haptic(8);
      state.splitIncludeMe = !state.splitIncludeMe;
      meChip.classList.toggle("active", state.splitIncludeMe);
      updatePreview();
    });
    splitChips.appendChild(meChip);

    CFG.FRIENDS.forEach((f) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip active";
      chip.dataset.participant = f.key;
      chip.textContent = f.label;
      chip.addEventListener("click", () => {
        haptic(8);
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
      chip.dataset.payer = p.key;
      chip.textContent = p.label;
      chip.addEventListener("click", () => {
        haptic(8);
        state.splitPaidBy = p.key;
        payerChips.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        updatePreview();
      });
      payerChips.appendChild(chip);
    });

    // Payment chips
    const payChips = $("payment-chips");
    payChips.innerHTML = "";
    CFG.FRIENDS.forEach((f, idx) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `chip ${idx === 0 ? "active" : ""}`;
      chip.dataset.friend = f.key;
      chip.textContent = f.label;
      chip.addEventListener("click", () => {
        haptic(8);
        selectPaymentFriend(f.key);
        updatePreview();
      });
      payChips.appendChild(chip);
    });

    renderDynamicPresets();

    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic(8);
        setAddMode(btn.dataset.mode);
      });
    });

    document.querySelectorAll(".mini-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic(8);
        state.splitInputMode = btn.dataset.splitType;
        document.querySelectorAll(".mini-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        updatePreview();
      });
    });

    $("btn-whole-rupees").addEventListener("click", () => {
      haptic(8);
      state.splitWholeRupees = !state.splitWholeRupees;
      $("btn-whole-rupees").classList.toggle("active", state.splitWholeRupees);
      updatePreview();
    });

    $("split-amount").addEventListener("input", updatePreview);
    $("payment-amount").addEventListener("input", () => {
      updatePaymentHint();
      updatePreview();
    });
    $("entry-remarks").addEventListener("input", updatePreview);

    $("btn-full-balance").addEventListener("click", () => {
      haptic(10);
      const item = state.balances.find((b) => b.key === state.paymentFriend);
      if (item && item.balance > 0) {
        $("payment-amount").value = item.balance;
        updatePaymentHint();
        updatePreview();
      } else {
        showToast("Balance is already settled", "err");
      }
    });

    $("btn-submit").addEventListener("click", handleSubmit);
  }

  function updatePaymentHint() {
    const item = state.balances.find((b) => b.key === state.paymentFriend);
    const cur = item ? Number(item.balance) || 0 : 0;
    const payAmt = Math.abs(Number($("payment-amount").value) || 0);
    const label = friendLabel(state.paymentFriend);
    if (payAmt > 0) {
      const next = Math.round((cur - payAmt) * 100) / 100;
      $("payment-current-bal").textContent = `${label}: ${formatRs(cur)} → ${formatRs(next)}`;
    } else {
      $("payment-current-bal").textContent = `${label}'s balance: ${formatRs(cur)}`;
    }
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
        wholeRupees: state.splitWholeRupees,
      });
      return { me: calc.me, amounts: calc.amounts, remarks, share: calc.share };
    }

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

    // Update Custom mode live total
    let customSum = Number($("custom-me").value) || 0;
    CFG.FRIENDS.forEach((f) => {
      customSum += Number($(`amt-${f.key}`).value) || 0;
    });
    $("custom-total").textContent = `Total: ${formatRs(customSum)}`;

    const parts = [];
    if (p.me) parts.push(`Me ${p.me}`);
    Object.entries(p.amounts || {}).forEach(([k, v]) => {
      parts.push(`${friendLabel(k)} ${v > 0 ? "+" : ""}${v}`);
    });

    if (!parts.length) {
      preview.classList.add("hidden");
      return;
    }
    const note = p.remarks ? ` · ${p.remarks}` : "";
    preview.textContent = `${parts.join(" · ")}${note}`;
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
    updatePaymentHint();
    updatePreview();
  }

  async function handleSubmit() {
    if (state.submitting) return;
    const payload = buildPayloadFromForm();
    const hasValues = payload.me !== 0 || Object.keys(payload.amounts || {}).length > 0;
    if (!hasValues) {
      showToast("Enter at least one amount", "err");
      return;
    }

    haptic(14);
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
      haptic([12, 30, 12]);
      showToast("Saved to Google Sheets");
      switchTab("balances");
    } catch (err) {
      showToast(err.message || "Failed to save", "err");
    } finally {
      state.submitting = false;
      btn.disabled = false;
      btn.textContent = state.addMode === "payment" ? "Record Payment" : "Save Expense";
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
      errEl.textContent = "Please enter your PIN";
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
      haptic(15);
      showToast("Admin unlocked");
    } catch (err) {
      errEl.textContent = err.message || "Incorrect PIN";
      errEl.classList.remove("hidden");
    } finally {
      $("btn-unlock").disabled = false;
      $("btn-unlock").textContent = "Unlock";
    }
  }

  async function handleUndo() {
    if (!state.lastAddedRow || !state.pin) return;
    haptic(12);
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
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
      if (!localStorage.getItem(LS_THEME)) {
        applyTheme(e.matches ? "dark" : "light");
      }
    });

    try {
      const cached = JSON.parse(localStorage.getItem(LS_CACHE) || "null");
      if (cached && cached.balances) applyState(cached);
    } catch (_) {}

    initAddForm();
    renderHistoryFilterChips();
    updateAdminUI();

    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic(6);
        switchTab(btn.dataset.tab);
      });
    });

    $("btn-hero-add").addEventListener("click", () => {
      haptic(8);
      setAddMode("custom");
      switchTab("add");
    });
    $("btn-hero-pay").addEventListener("click", () => {
      haptic(8);
      setAddMode("payment");
      switchTab("add");
    });

    // Friend banner Copy & Settle actions
    $("btn-fb-copy").addEventListener("click", async () => {
      const data = $("friend-banner")._copyData;
      if (!data) return;
      haptic(10);
      const lines = [
        `${data.item.label} — Lunch Balance: ${formatRs(data.bal)}`,
      ];
      if (data.logs.length) {
        lines.push("Recent:");
        data.logs.forEach((l) => {
          const v = Number(l.amounts && l.amounts[data.item.key]) || 0;
          const sign = v > 0 ? "+" : "";
          lines.push(`• ${l.remarks || "Expense"}: ${sign}${v}`);
        });
      }
      const text = lines.join("\n");
      try {
        await navigator.clipboard.writeText(text);
        showToast("Summary copied");
      } catch (_) {
        showToast("Copy unavailable", "err");
      }
    });

    $("btn-fb-settle").addEventListener("click", () => {
      const data = $("friend-banner")._copyData;
      if (!data) return;
      haptic(10);
      setAddMode("payment");
      selectPaymentFriend(data.item.key);
      if (data.bal > 0) $("payment-amount").value = data.bal;
      updatePaymentHint();
      updatePreview();
      switchTab("add");
    });

    $("btn-theme").addEventListener("click", toggleTheme);
    $("btn-refresh").addEventListener("click", () => {
      haptic(8);
      apiGet();
    });
    $("btn-unlock").addEventListener("click", handleUnlock);
    $("pin-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") handleUnlock();
    });
    $("btn-undo").addEventListener("click", handleUndo);

    $("history-search").addEventListener("input", (e) => {
      state.historyQuery = e.target.value;
      renderHistory();
    });

    // Settings modal + Font Family picker
    const applyFont = (font) => {
      document.documentElement.setAttribute("data-font", font);
      localStorage.setItem(LS_FONT, font);
      document.querySelectorAll(".font-opt").forEach((b) => {
        b.classList.toggle("active", b.dataset.font === font);
      });
    };
    const initialFont = localStorage.getItem(LS_FONT) || "inter";
    document.querySelectorAll(".font-opt").forEach((b) => {
      b.classList.toggle("active", b.dataset.font === initialFont);
      b.addEventListener("click", () => {
        haptic(8);
        applyFont(b.dataset.font);
        showToast(`Font: ${b.textContent}`);
      });
    });

    $("btn-settings").addEventListener("click", () => {
      haptic(8);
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
      showToast("URL saved");
      apiGet();
    });

    $("btn-lock-admin").addEventListener("click", () => {
      state.pin = "";
      localStorage.removeItem(LS_PIN);
      updateAdminUI();
      closeSettings();
      showToast("Locked to read-only");
    });

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    apiGet();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
