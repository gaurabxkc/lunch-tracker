(function () {
  const { calcEqualSplit, calcPayment, parseQuickEntry, formatRs, round2 } = window.LunchCalc;
  const CFG = window.LUNCH_CONFIG;
  const DB = window.LunchDB;

  const LS_API_URL = "lunch_api_url";
  const LS_AUTH = "lunch_auth_v2";
  const LS_CACHE = "lunch_state_cache_v2";
  const LS_QUEUE_LEGACY = "lunch_offline_queue_v1";
  const LS_THEME = "lunch_theme";
  const LS_PALETTE = "lunch_palette";
  const LS_FONT = "lunch_font";
  const SYNC_TAG = "sync-lunch-queue";
  const LOCK_NAME = "lunch_outbox_sync";

  async function withSyncLock(fn) {
    if (navigator.locks && navigator.locks.request) {
      return navigator.locks.request(LOCK_NAME, fn);
    }
    return fn();
  }

  async function registerBackgroundSync() {
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.ready;
        if (reg && "sync" in reg) {
          await reg.sync.register(SYNC_TAG);
        }
      }
    } catch (_) {}
  }

  async function syncAuthToIDB() {
    if (!DB) return;
    try {
      if (state.auth && state.apiUrl) {
        await DB.saveMeta({
          apiUrl: state.apiUrl,
          username: state.auth.username,
          pin: state.auth.pin,
          role: state.auth.role,
        });
      }
    } catch (_) {}
  }

  async function migrateLegacyQueue() {
    try {
      const legacy = JSON.parse(localStorage.getItem(LS_QUEUE_LEGACY) || "[]");
      if (Array.isArray(legacy) && legacy.length && DB) {
        for (const item of legacy) {
          await DB.enqueue({ ...item, createdAt: item.createdAt || Date.now() });
        }
        localStorage.removeItem(LS_QUEUE_LEGACY);
      }
    } catch (_) {}
  }

  function loadAuth() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_AUTH) || "null");
      if (a && a.username && a.pin && a.role) return a;
    } catch (_) {}
    return null;
  }

  const state = {
    apiUrl: localStorage.getItem(LS_API_URL) || CFG.API_URL || "",
    auth: loadAuth(), // { username, pin, role }
    user: null,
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
    userSearchQuery: "",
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

  function friendAvatarHtml(key, label) {
    const f = CFG.FRIENDS.find((x) => x.key === key);
    if (f && f.avatar) {
      return `<img src="${f.avatar}" alt="${escapeHtml(label || f.label)}" class="avatar-img" loading="eager" />`;
    }
    return escapeHtml((label || "?")[0].toUpperCase());
  }

  function setSyncUI(statusText, mode = "ok") {
    $("sync-status").textContent = statusText;
    const cls =
      mode === "syncing"
        ? " syncing"
        : mode === "error"
          ? " error"
          : mode === "pending"
            ? " pending"
            : "";
    $("sync-dot").className = "sync-dot" + cls;
  }

  function persistLocalCache() {
    if (!state.auth) return;
    localStorage.setItem(
      LS_CACHE,
      JSON.stringify({
        username: state.auth.username,
        data: {
          ok: true,
          role: state.auth.role,
          user: state.user,
          balances: state.balances,
          logs: state.logs,
          updatedAt: state.updatedAt || new Date().toISOString(),
        },
      })
    );
  }

  async function updateOfflineStatus() {
    const q = DB ? await DB.getOutbox() : [];
    if (q.length > 0) {
      setSyncUI(
        navigator.onLine ? `${q.length} pending sync` : `Offline · ${q.length} pending`,
        "pending"
      );
      return true;
    }
    if (!navigator.onLine) {
      setSyncUI("Offline · viewing cached", "pending");
      return true;
    }
    return false;
  }

  async function flushOfflineQueue() {
    if (!state.auth || state.auth.role !== "admin" || !navigator.onLine || !DB) return false;
    return withSyncLock(async () => {
      const queue = await DB.getOutbox();
      if (!queue.length) return false;

      setSyncUI(`Syncing ${queue.length} pending...`, "syncing");
      let syncedCount = 0;
      let lastServerRes = null;

      try {
        for (const item of queue) {
          const res = await apiPost({
            action: "add_entry",
            clientId: item.clientId,
            username: state.auth.username,
            pin: state.auth.pin,
            me: item.me || 0,
            amounts: item.amounts || {},
            remarks: item.remarks || "",
            date: item.sheetDate || "",
            day: item.day || "",
            limit: 50,
          });
          await DB.remove(item.clientId);
          syncedCount++;
          lastServerRes = res;
        }
        if (lastServerRes) {
          state.lastAddedRow = lastServerRes.rowIndex;
          await applyState(lastServerRes);
          persistLocalCache();
        }
        if (syncedCount > 0) {
          showToast(syncedCount === 1 ? "Synced to Google Sheets ✓" : `Synced ${syncedCount} entries ✓`);
        }
        return true;
      } catch (err) {
        if (String(err.message || "").toLowerCase().includes("invalid")) {
          showToast("Session expired — please sign in", "err");
          handleLogout();
          return false;
        }
        await registerBackgroundSync();
        await updateOfflineStatus();
        return false;
      }
    });
  }

  function formatHeroAmountHtml(value, showPlus = false) {
    let n = Number(value) || 0;
    if (Math.abs(n) < 0.005) n = 0;
    const sign = n < 0 ? "-" : showPlus && n > 0 ? "+" : "";
    const abs = Math.abs(n);
    const whole = Math.floor(abs);
    const cents = Math.round((abs - whole) * 100);
    const wholeStr = whole.toLocaleString("en-IN");
    const decStr = cents > 0 ? `.${String(cents).padStart(2, "0")}` : ".00";
    return `${sign}रु ${wholeStr}<span class="amt-dec">${decStr}</span>`;
  }

  function animateHeroAmount(el, targetValue, showPlus = false) {
    if (!el) return;
    const prev = Number(el.dataset.val);
    const target = Number(targetValue) || 0;
    el.dataset.val = String(target);
    if (!Number.isFinite(prev) || Math.abs(prev - target) < 0.01 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.innerHTML = formatHeroAmountHtml(target, showPlus);
      return;
    }
    const start = performance.now();
    const duration = 480;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      // easeOutExpo
      const eased = t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
      const cur = prev + (target - prev) * eased;
      el.innerHTML = formatHeroAmountHtml(cur, showPlus);
      if (t < 1) requestAnimationFrame(tick);
      else el.innerHTML = formatHeroAmountHtml(target, showPlus);
    };
    requestAnimationFrame(tick);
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
    if (meta) meta.setAttribute("content", "#101214");
  }

  function toggleTheme() {
    haptic(8);
    const currentDark = document.documentElement.getAttribute("data-theme") === "dark";
    const next = currentDark ? "light" : "dark";
    localStorage.setItem(LS_THEME, next);
    applyTheme(next);
  }

  // ==================== API ====================
  async function apiPost(payload) {
    if (!state.apiUrl) throw new Error("Apps Script URL is not configured");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let res;
    try {
      res = await fetch(state.apiUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        signal: controller.signal,
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error("Request timed out");
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  async function syncState() {
    if (!state.auth) return;
    if (!navigator.onLine) {
      await updateOfflineStatus();
      return;
    }
    const pending = DB ? await DB.getOutbox() : [];
    if (pending.length > 0) {
      const flushed = await flushOfflineQueue();
      if (flushed) return;
    }
    setSyncUI("Syncing...", "syncing");
    if (!state.hasLoaded) renderSkeletons();
    try {
      const data = await apiPost({
        action: "state",
        username: state.auth.username,
        pin: state.auth.pin,
        limit: 50,
      });
      applyState(data);
      localStorage.setItem(LS_CACHE, JSON.stringify({ username: state.auth.username, data }));
    } catch (err) {
      if (String(err.message || "").toLowerCase().includes("invalid")) {
        handleLogout();
        showToast("Session expired — please sign in", "err");
        return;
      }
      if (!(await updateOfflineStatus())) {
        setSyncUI("Offline · cached", "pending");
      }
    }
  }

  async function applyState(data) {
    state.user = data.user || null;
    let balances = (data.balances || []).map((b) => ({
      ...b,
      balance: round2(b.balance),
    }));
    let logs = (data.logs || []).slice();

    // Overlay any still-pending offline entries from IndexedDB so they never vanish on refresh
    if (data.role === "admin" && DB) {
      try {
        const pending = await DB.getOutbox();
        if (pending.length) {
          const existingIds = new Set(logs.map((l) => l.clientId).filter(Boolean));
          for (const item of pending) {
            if (existingIds.has(item.clientId)) continue;
            balances = balances.map((b) => {
              const delta = Number(item.amounts && item.amounts[b.key]) || 0;
              return delta !== 0 ? { ...b, balance: round2(b.balance + delta) } : b;
            });
            logs.unshift({
              rowIndex: item.clientId,
              clientId: item.clientId,
              pending: true,
              date: item.date || "",
              day: item.day || "",
              me: item.me || 0,
              amounts: item.amounts || {},
              remarks: item.remarks || "",
            });
          }
        }
      } catch (_) {}
    }

    state.balances = balances;
    state.logs = logs;
    state.hasLoaded = true;
    state.updatedAt = data.updatedAt || new Date().toISOString();

    if (!(await updateOfflineStatus())) {
      const t = new Date(state.updatedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
      setSyncUI(`Updated ${t}`, "ok");
    }

    if (data.role === "admin") {
      renderBalances();
      renderDynamicPresets();
      renderHistory();
      updatePaymentHint();
    } else {
      renderUserView();
    }
  }

  // ==================== AUTH & SHELL ====================
  function updateShellForAuth() {
    const loggedIn = Boolean(state.auth);
    $("auth-screen").classList.toggle("hidden", loggedIn);
    $("app-shell").classList.toggle("hidden", !loggedIn);

    if (!loggedIn) return;

    const isAdmin = state.auth.role === "admin";
    $("admin-view").classList.toggle("hidden", !isAdmin);
    $("admin-tabbar").classList.toggle("hidden", !isAdmin);
    $("user-view").classList.toggle("hidden", isAdmin);
    $("admin-endpoint-section").classList.toggle("hidden", !isAdmin);

    $("topbar-title").textContent = isAdmin ? "Lunch Tracker" : "My Lunch";
    const topAv = $("topbar-avatar");
    if (isAdmin && CFG.ME_AVATAR) {
      topAv.innerHTML = `<img src="${CFG.ME_AVATAR}" alt="Me" class="avatar-img" />`;
      topAv.classList.remove("hidden");
    } else {
      topAv.classList.add("hidden");
    }
    $("signed-in-as").textContent = isAdmin
      ? `Signed in as Admin (${state.auth.username})`
      : `Signed in as ${state.auth.username}`;
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    const username = $("login-username").value.trim();
    const pin = $("login-pin").value.trim();
    const errEl = $("login-error");
    errEl.classList.add("hidden");

    if (!username || !pin) {
      errEl.textContent = "Enter both username and 4-digit PIN";
      errEl.classList.remove("hidden");
      return;
    }

    const btn = $("btn-login");
    btn.disabled = true;
    btn.textContent = "Signing in...";

    try {
      const data = await apiPost({ action: "login", username, pin, limit: 80 });
      state.auth = { username, pin, role: data.role };
      localStorage.setItem(LS_AUTH, JSON.stringify(state.auth));
      localStorage.setItem(LS_CACHE, JSON.stringify({ username, data }));
      await syncAuthToIDB();
      $("login-username").value = "";
      $("login-pin").value = "";
      updateShellForAuth();
      applyState(data);
      haptic(15);
      showToast(`Welcome, ${data.user && data.user.label ? data.user.label : username}`);
    } catch (err) {
      errEl.textContent = err.message || "Invalid username or PIN";
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Sign in";
    }
  }

  function handleLogout() {
    haptic(10);
    state.auth = null;
    state.user = null;
    state.balances = [];
    state.logs = [];
    state.hasLoaded = false;
    state.lastAddedRow = null;
    localStorage.removeItem(LS_AUTH);
    localStorage.removeItem(LS_CACHE);
    localStorage.removeItem(LS_QUEUE_LEGACY);
    if (DB) {
      DB.clearMeta().catch(() => {});
      DB.clearOutbox().catch(() => {});
    }
    // Clear legacy keys too
    localStorage.removeItem("lunch_admin_pin");
    localStorage.removeItem("lunch_state_cache");
    $("settings-modal").classList.add("hidden");
    updateShellForAuth();
  }

  // ==================== SKELETONS ====================
  function renderSkeletons() {
    if (state.auth && state.auth.role === "admin") {
      $("total-owed").innerHTML = `<span class="skel-box" style="display:inline-block;width:150px;height:40px;"></span>`;
      $("balances-list").innerHTML = Array.from({ length: 5 })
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
    } else {
      $("user-balance").innerHTML = `<span class="skel-box" style="display:inline-block;width:140px;height:40px;"></span>`;
      $("user-history-list").innerHTML = Array.from({ length: 4 })
        .map(
          () => `
        <div class="user-log-card">
          <div class="skel-box" style="width:140px;height:15px;"></div>
          <div class="skel-box" style="width:54px;height:15px;"></div>
        </div>`
        )
        .join("");
    }
  }

  // ==================== FRIEND PERSONAL VIEW ====================
  function renderUserView() {
    const u = state.user || { key: state.auth.username, label: state.auth.username, fullName: "", balance: 0 };
    // Flip sign for friend's perspective:
    // Sheet +1011 (owes admin) -> Friend sees -रु 1,011 (red)
    // Sheet -50 (admin owes friend) -> Friend sees +रु 50 (green)
    const rawBal = Number(u.balance) || 0;
    const myBal = rawBal === 0 ? 0 : -rawBal;
    const idx = friendIndex(u.key);
    $("user-avatar").className = `avatar av-${idx}`;
    $("user-avatar").innerHTML = friendAvatarHtml(u.key, u.label);
    $("user-greeting").textContent = `Hi ${u.label}, your balance`;
    const balEl = $("user-balance");
    animateHeroAmount(balEl, myBal, true);
    balEl.style.color = myBal < 0 ? "#FF8080" : myBal > 0 ? "var(--accent)" : "#FFFFFF";
    $("user-fullname").textContent = u.fullName || "";

    const q = state.userSearchQuery.trim().toLowerCase();
    const filtered = state.logs.filter((log) => {
      if (!q) return true;
      return `${log.remarks || ""} ${log.date || ""}`.toLowerCase().includes(q);
    });

    $("user-log-count").textContent = `${filtered.length} entries`;
    const list = $("user-history-list");

    if (!filtered.length) {
      list.innerHTML = `<div class="card padded muted" style="text-align:center;padding:28px;">No entries found</div>`;
      return;
    }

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
      g.total += -(Number(log.amount) || 0);
    });

    list.innerHTML = "";
    groups.forEach((group) => {
      const header = document.createElement("div");
      header.className = "date-group-header";
      const totalStr =
        group.total !== 0 ? `${group.total > 0 ? "+" : ""}${formatRs(group.total)}` : "";
      header.innerHTML = `
        <span class="date-group-label">${escapeHtml(group.label)}</span>
        <span class="date-group-total">${totalStr}</span>
      `;
      list.appendChild(header);

      group.items.forEach((log) => {
        const rawV = Number(log.amount) || 0;
        const v = rawV === 0 ? 0 : -rawV; // Flipped for friend's perspective
        const cls = v > 0 ? "pos" : "neg";
        const sign = v > 0 ? "+" : "";
        const dateMeta = log.date
          ? `${log.date}${log.day ? ` · ${log.day.slice(0, 3)}` : ""}`
          : "Date not recorded";
        const card = document.createElement("div");
        card.className = "user-log-card";
        card.innerHTML = `
          <div>
            <div class="log-remark">${escapeHtml((log.remarks || (v > 0 ? "PAYMENT" : "EXPENSE")).toUpperCase())}</div>
            <div class="log-subdate">${escapeHtml(dateMeta)}</div>
          </div>
          <div class="user-log-amount ${cls}">${sign}${formatRs(v)}</div>
        `;
        list.appendChild(card);
      });
    });
  }

  // ==================== DYNAMIC REMARK PRESETS (ADMIN) ====================
  function renderDynamicPresets() {
    const counts = new Map();
    state.logs.forEach((l) => {
      const r = String(l.remarks || "").trim().toUpperCase();
      if (!r || r.includes("PAYMENT") || r.length > 22) return;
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

  // ==================== ADMIN RENDERERS ====================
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

    const total = round2(items.reduce((s, x) => s + (Number(x.balance) || 0), 0));
    animateHeroAmount($("total-owed"), total, false);
    $("friends-count").textContent = `${items.length} accounts`;

    // Glass Activity Strip: recent expense volume + overlapping friend avatar cluster
    const recentSpend = round2(
      state.logs.slice(0, 15).reduce((sum, l) => {
        const posRow = Object.values(l.amounts || {}).reduce(
          (s, v) => s + (Number(v) > 0 ? Number(v) : 0),
          0
        );
        return sum + posRow + (Number(l.me) > 0 ? Number(l.me) : 0);
      }, 0)
    );
    const stripVal = $("strip-recent-val");
    if (stripVal) {
      stripVal.textContent = recentSpend > 0 ? formatRs(recentSpend) : `${items.length} active`;
    }
    const cluster = $("strip-avatars");
    if (cluster) {
      cluster.innerHTML = "";
      items.forEach((item) => {
        const av = document.createElement("div");
        av.className = "cluster-av";
        av.title = `${item.label}: ${formatRs(item.balance)}`;
        av.innerHTML = friendAvatarHtml(item.key, item.label);
        av.addEventListener("click", () => {
          haptic(8);
          state.historyFilter = item.key;
          renderHistoryFilterChips();
          renderHistory();
          switchTab("history");
        });
        cluster.appendChild(av);
      });
    }

    list.innerHTML = "";
    items.forEach((item) => {
      const bal = Number(item.balance) || 0;
      const cls = bal > 0 ? "pos" : bal < 0 ? "neg" : "zero";
      const idx = friendIndex(item.key);
      const row = document.createElement("div");
      row.className = "balance-row";
      row.innerHTML = `
        <div class="friend-meta">
          <div class="avatar-wrap">
            <div class="avatar av-${idx}">${friendAvatarHtml(item.key, item.label)}</div>
            <span class="status-dot ${cls}"></span>
          </div>
          <div>
            <div class="friend-name">${escapeHtml(item.label)}</div>
            <div class="friend-sub">${escapeHtml(item.fullName || "")}</div>
          </div>
        </div>
        <div class="balance-right">
          <div class="balance-val ${cls}">${formatRs(bal)}</div>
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
    $("fb-avatar").innerHTML = friendAvatarHtml(key, item.label);
    $("fb-name").textContent = item.label;
    const balEl = $("fb-bal");
    balEl.textContent = formatRs(bal);
    balEl.className = `fb-balance${bal < 0 ? " neg" : ""}`;

    banner._copyData = { item, bal, logs: filteredLogs.slice(0, 5) };
    banner.classList.remove("hidden");
  }

  function formatGroupDate(dateStr) {
    if (!dateStr) return "Earlier";
    const today = new Date();
    const fmtShort = (d) =>
      d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    const fmtLong = (d) =>
      d.toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" });
    const yest = new Date(today);
    yest.setDate(today.getDate() - 1);
    if (dateStr === fmtShort(today) || dateStr === fmtLong(today)) return "Today";
    if (dateStr === fmtShort(yest) || dateStr === fmtLong(yest)) return "Yesterday";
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
    if (state.lastAddedRow && state.logs[0] && state.logs[0].rowIndex === state.lastAddedRow) {
      undoBanner.classList.remove("hidden");
      $("undo-text").textContent = `Saved: ${state.logs[0].remarks || "Expense"}`;
    } else {
      undoBanner.classList.add("hidden");
    }

    if (!filtered.length) {
      list.innerHTML = `<div class="card padded muted" style="text-align:center;padding:28px;">No entries found</div>`;
      return;
    }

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

        const dateLabel = log.date
          ? `${log.date}${log.day ? ` · ${log.day.slice(0, 3)}` : ""}`
          : "";
        const pendingHtml = log.pending ? `<span class="pending-badge">Pending</span>` : "";
        card.innerHTML = `
          <div class="log-head">
            <span class="log-remark">${escapeHtml((log.remarks || "EXPENSE").toUpperCase())}${pendingHtml}</span>
            ${dateLabel ? `<span class="log-date">${escapeHtml(dateLabel)}</span>` : ""}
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

  // ==================== ADMIN ADD FORM ====================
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
          <span class="mini-av av-${idx % 5}">${friendAvatarHtml(f.key, f.label)}</span>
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
    const remarks = $("entry-remarks").value.trim().toUpperCase();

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
    if (state.submitting || !state.auth) return;
    const payload = buildPayloadFromForm();
    const hasValues = payload.me !== 0 || Object.keys(payload.amounts || {}).length > 0;
    if (!hasValues) {
      showToast("Enter at least one amount", "err");
      return;
    }

    haptic(14);
    state.submitting = true;
    const submitBtn = $("btn-submit");
    if (submitBtn) submitBtn.disabled = true;

    try {
      const now = new Date();
      const rand = Math.random().toString(36).slice(2, 8);
      const clientId = `offline_${Date.now()}_${rand}`;
      const optimisticDate = now.toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
      const sheetDate = now.toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "long",
        year: "numeric",
      });
      const optimisticDay = now.toLocaleDateString("en-US", { weekday: "long" });

      const entryObj = {
        rowIndex: clientId,
        clientId,
        pending: true,
        date: optimisticDate,
        day: optimisticDay,
        me: round2(payload.me || 0),
        amounts: payload.amounts || {},
        remarks: payload.remarks || "",
      };

      // Single write-ahead path: persist to IndexedDB first, then flush via locked queue
      const queueRecord = {
        clientId,
        me: entryObj.me,
        amounts: entryObj.amounts,
        remarks: entryObj.remarks,
        date: optimisticDate,
        sheetDate,
        day: optimisticDay,
        createdAt: Date.now(),
      };
      if (DB) {
        await DB.enqueue(queueRecord);
      }

      // Immediate 0ms optimistic UI update
      state.balances = state.balances.map((b) => {
        const delta = Number(entryObj.amounts[b.key]) || 0;
        return delta !== 0 ? { ...b, balance: round2(Number(b.balance) + delta) } : b;
      });
      state.logs = [entryObj, ...state.logs];
      state.lastAddedRow = clientId;
      renderBalances();
      renderHistory();
      updatePaymentHint();
      persistLocalCache();
      clearForm();
      switchTab("balances");

      if (!navigator.onLine) {
        await registerBackgroundSync();
        await updateOfflineStatus();
        showToast("Saved offline · auto-syncs in background");
      } else {
        setSyncUI("Saving...", "syncing");
        showToast("Saving...");
        // Flush through the single cross-context locked queue (prevents duplicate sends!)
        flushOfflineQueue();
      }
    } finally {
      setTimeout(() => {
        state.submitting = false;
        if (submitBtn) submitBtn.disabled = false;
      }, 450);
    }
  }

  async function handleUndo() {
    if (!state.lastAddedRow || !state.auth) return;
    haptic(12);
    const targetRow = state.lastAddedRow;
    const prevBalances = state.balances.map((b) => ({ ...b }));
    const prevLogs = state.logs.slice();

    // If undoing a locally queued offline entry, remove from IndexedDB outbox
    if (String(targetRow).startsWith("offline_")) {
      if (DB) await DB.remove(targetRow).catch(() => {});
      const removed = state.logs.find((l) => l.rowIndex === targetRow);
      if (removed) {
        state.balances = state.balances.map((b) => {
          const delta = Number(removed.amounts && removed.amounts[b.key]) || 0;
          return delta !== 0 ? { ...b, balance: Math.round((Number(b.balance) - delta) * 100) / 100 } : b;
        });
        state.logs = state.logs.filter((l) => l.rowIndex !== targetRow);
      }
      state.lastAddedRow = null;
      renderBalances();
      renderHistory();
      persistLocalCache();
      if (!(await updateOfflineStatus())) setSyncUI("Synced", "ok");
      showToast("Offline entry removed");
      return;
    }

    // Optimistic undo for synced server row
    const removed = state.logs[0];
    if (removed && removed.rowIndex === targetRow) {
      state.balances = state.balances.map((b) => {
        const delta = Number(removed.amounts && removed.amounts[b.key]) || 0;
        return delta !== 0 ? { ...b, balance: Math.round((Number(b.balance) - delta) * 100) / 100 } : b;
      });
      state.logs = state.logs.slice(1);
    }
    state.lastAddedRow = null;
    renderBalances();
    renderHistory();
    setSyncUI("Undoing...", "syncing");
    showToast("Entry undone");

    try {
      const res = await apiPost({
        action: "undo_entry",
        username: state.auth.username,
        pin: state.auth.pin,
        rowIndex: targetRow,
        limit: 50,
      });
      applyState(res);
      persistLocalCache();
    } catch (err) {
      state.balances = prevBalances;
      state.logs = prevLogs;
      state.lastAddedRow = targetRow;
      renderBalances();
      renderHistory();
      setSyncUI("Undo failed", "error");
      showToast(err.message || "Could not undo", "err");
    }
  }

  // ==================== NAVIGATION ====================
  const TAB_INDEX = { balances: 0, add: 1, history: 2 };
  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    $(`tab-${tab}`).classList.add("active");
    document.querySelectorAll(".cap-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tab);
    });
    const idx = TAB_INDEX[tab] ?? 0;
    const dock = $("admin-tabbar");
    const glider = $("cap-glider");
    if (dock) dock.setAttribute("data-active", String(idx));
    if (glider) glider.style.transform = `translateX(${idx * 70}px)`;
  }

  function init() {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
      if (!localStorage.getItem(LS_THEME)) {
        applyTheme(e.matches ? "dark" : "light");
      }
    });

    initAddForm();
    renderHistoryFilterChips();
    updateShellForAuth();

    $("login-form").addEventListener("submit", handleLoginSubmit);
    $("btn-logout").addEventListener("click", handleLogout);

    $("user-search").addEventListener("input", (e) => {
      state.userSearchQuery = e.target.value;
      renderUserView();
    });

    document.querySelectorAll(".cap-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic(6);
        switchTab(btn.dataset.tab);
      });
    });

    // Playful interactive card-edge fan on tap
    document.querySelectorAll(".card-edge-stack").forEach((stack) => {
      stack.addEventListener("click", () => {
        haptic(8);
        stack.classList.toggle("fanned");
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

    $("btn-fb-copy").addEventListener("click", async () => {
      const data = $("friend-banner")._copyData;
      if (!data) return;
      haptic(10);
      const lines = [`${data.item.label} — Lunch Balance: ${formatRs(data.bal)}`];
      if (data.logs.length) {
        lines.push("Recent:");
        data.logs.forEach((l) => {
          const v = Number(l.amounts && l.amounts[data.item.key]) || 0;
          const sign = v > 0 ? "+" : "";
          lines.push(`• ${l.remarks || "Expense"}: ${sign}${v}`);
        });
      }
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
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
      syncState();
    });
    $("btn-undo").addEventListener("click", handleUndo);

    $("history-search").addEventListener("input", (e) => {
      state.historyQuery = e.target.value;
      renderHistory();
    });

    let extraFontsLoaded = false;
    const loadExtraFonts = () => {
      if (extraFontsLoaded) return;
      extraFontsLoaded = true;
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href =
        "https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap";
      document.head.appendChild(link);
    };

    const applyPalette = (palette) => {
      if (palette === "wise") {
        document.documentElement.removeAttribute("data-palette");
      } else {
        document.documentElement.setAttribute("data-palette", palette);
      }
      localStorage.setItem(LS_PALETTE, palette);
      document.querySelectorAll(".palette-opt").forEach((b) => {
        b.classList.toggle("active", b.dataset.palette === palette);
      });
    };
    const initialPalette = localStorage.getItem(LS_PALETTE) || "wise";
    document.querySelectorAll(".palette-opt").forEach((b) => {
      b.classList.toggle("active", b.dataset.palette === initialPalette);
      b.addEventListener("click", () => {
        haptic(8);
        applyPalette(b.dataset.palette);
        showToast(`Palette: ${b.textContent.trim()}`);
      });
    });

    const applyFont = (font) => {
      if (font !== "inter") loadExtraFonts();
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
      loadExtraFonts();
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
      syncAuthToIDB();
      closeSettings();
      showToast("URL saved");
      syncState();
    });

    // Update App icon + Confirmation Modal (never touches IndexedDB or login)
    const closeUpdate = () => $("update-modal").classList.add("hidden");
    $("btn-update-app").addEventListener("click", () => {
      haptic(8);
      closeSettings();
      $("update-modal").classList.remove("hidden");
    });
    $("btn-close-update").addEventListener("click", closeUpdate);
    $("btn-cancel-update").addEventListener("click", closeUpdate);
    $("update-modal").querySelector(".modal-backdrop").addEventListener("click", closeUpdate);

    $("btn-confirm-update").addEventListener("click", async () => {
      haptic(12);
      const btn = $("btn-confirm-update");
      btn.disabled = true;
      btn.textContent = "Updating...";
      try {
        // Safely flush any pending offline entries before reloading if online
        if (navigator.onLine) {
          await flushOfflineQueue();
        }
        // Clear ONLY static asset caches (IndexedDB outbox & localStorage login stay untouched!)
        if ("caches" in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if ("serviceWorker" in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.update().catch(() => {})));
        }
        window.location.reload();
      } catch (_) {
        window.location.reload();
      }
    });

    // Request persistent non-volatile storage from browser
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
      navigator.serviceWorker.addEventListener("message", (event) => {
        if (event.data && event.data.type === "BG_SYNC_DONE") {
          if (event.data.data) {
            applyState(event.data.data);
            persistLocalCache();
          }
          showToast(`Background synced ${event.data.syncedCount} ${event.data.syncedCount === 1 ? "entry" : "entries"} ✓`);
        }
      });
    }

    window.addEventListener("online", () => {
      flushOfflineQueue().then((flushed) => {
        if (!flushed) syncState();
      });
    });
    window.addEventListener("offline", () => {
      updateOfflineStatus();
    });

    if (state.auth) {
      try {
        const cached = JSON.parse(localStorage.getItem(LS_CACHE) || "null");
        if (cached && cached.username === state.auth.username && cached.data) {
          applyState(cached.data);
        }
      } catch (_) {}
      migrateLegacyQueue()
        .then(() => syncAuthToIDB())
        .then(() => updateOfflineStatus())
        .then(() => syncState());
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
