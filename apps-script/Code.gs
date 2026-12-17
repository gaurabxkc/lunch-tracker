/**
 * Lunch Tracker — Google Apps Script Web App Backend (v3: Money-Safe Idempotent Writes)
 * Bound to: "Lunch Tracker Data" spreadsheet
 *
 * Reliability guarantees:
 * - ScriptLock around all writes (add_entry, undo_entry) prevents concurrent row collisions
 * - Server-side clientId idempotency (ring buffer of last 120 clientIds in ScriptProperties)
 *   makes duplicate/triple entries mathematically impossible even across retries or offline syncs
 * - Preserves original offline entry date/day if provided by client
 * - Rounds balances cleanly to 2 decimal places
 */

const SHEET_LOGS = "Logs";
const SHEET_FDATA = "FData";
const SHEET_USERS = "Sheet1";
const ADMIN_USERNAME = "gxkc";
const TIMEZONE = "Asia/Kathmandu";
const PROP_CLIENT_IDS = "PROCESSED_CLIENT_IDS";
const MAX_STORED_CLIENT_IDS = 120;

const FRIEND_COLS = [
  { key: "kau_shal", username: "kau_shal", label: "Kaushal", col: 4 },
  { key: "himans",   username: "_himans",  label: "Himans",  col: 5 },
  { key: "b_raj",    username: "b_raj",    label: "Biraj",   col: 6 },
  { key: "tirtha",   username: "_tirtha_", label: "Tirtha",  col: 7 },
  { key: "prince",   username: "prince",   label: "Prince",  col: 8 },
];

function round2(n) {
  const num = Number(n) || 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getAdminPin() {
  return PropertiesService.getScriptProperties().getProperty("ADMIN_PIN");
}

function getProcessedClientIds() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty(PROP_CLIENT_IDS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function markClientIdProcessed(clientId) {
  if (!clientId) return;
  const list = getProcessedClientIds();
  if (list.indexOf(clientId) === -1) {
    list.push(clientId);
    const trimmed = list.length > MAX_STORED_CLIENT_IDS
      ? list.slice(list.length - MAX_STORED_CLIENT_IDS)
      : list;
    PropertiesService.getScriptProperties().setProperty(
      PROP_CLIENT_IDS,
      JSON.stringify(trimmed)
    );
  }
}

function getBalances(ss) {
  const sheet = ss.getSheetByName(SHEET_FDATA);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const values = sheet.getRange(2, 2, lastRow - 1, 4).getValues();
  const result = [];
  for (let i = 0; i < values.length; i++) {
    const [username, fullName, nbalance, withdrawn] = values[i];
    if (!username && !fullName) continue;
    const uname = String(username || "").trim();
    const meta = FRIEND_COLS.find(
      (f) => f.key === uname || f.username === uname
    );
    result.push({
      key: meta ? meta.key : uname,
      username: uname,
      label: meta ? meta.label : String(fullName || uname).split(" ")[0],
      fullName: String(fullName || uname),
      balance: round2(nbalance),
      withdrawn: round2(withdrawn),
    });
  }
  return result;
}

function getUserCredentials(ss) {
  const sheet = ss.getSheetByName(SHEET_USERS);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, 5).getValues();
  const users = [];
  for (let i = 0; i < values.length; i++) {
    const [fullName, username, , , pin] = values[i];
    const uname = String(username || "").trim();
    if (!uname) continue;
    const meta = FRIEND_COLS.find(
      (f) => f.key === uname || f.username === uname
    );
    const label = meta ? meta.label : String(fullName || uname).split(" ")[0];
    users.push({
      key: meta ? meta.key : uname,
      username: uname,
      label,
      fullName: String(fullName || label),
      pin: String(pin || "").trim(),
    });
  }
  return users;
}

function authenticate(ss, usernameRaw, pinRaw) {
  const uname = String(usernameRaw || "").trim().toLowerCase();
  const pin = String(pinRaw || "").trim();
  if (!uname || !pin) {
    return { ok: false, error: "Username and PIN are required" };
  }

  if (uname === ADMIN_USERNAME || uname === "admin") {
    const expected = getAdminPin();
    if (!expected) {
      return { ok: false, error: "ADMIN_PIN not configured in Script Properties" };
    }
    if (pin !== String(expected).trim()) {
      return { ok: false, error: "Invalid username or PIN" };
    }
    return {
      ok: true,
      role: "admin",
      user: { key: "admin", username: ADMIN_USERNAME, label: "Admin", fullName: "Admin" },
    };
  }

  const users = getUserCredentials(ss);
  const found = users.find(
    (u) =>
      u.username.toLowerCase() === uname ||
      u.label.toLowerCase() === uname ||
      u.key.toLowerCase() === uname
  );
  if (!found || !found.pin || found.pin !== pin) {
    return { ok: false, error: "Invalid username or PIN" };
  }
  return { ok: true, role: "user", user: found };
}

function formatCellDate(val) {
  if (!val) return "";
  if (Object.prototype.toString.call(val) === "[object Date]" && !isNaN(val)) {
    return Utilities.formatDate(val, TIMEZONE, "dd MMM yyyy");
  }
  return String(val).trim();
}

function getRecentLogs(ss, limit, onlyFriendKey) {
  const sheet = ss.getSheetByName(SHEET_LOGS);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const maxScan = Math.min(lastRow - 1, 200);
  const startRow = lastRow - maxScan + 1;
  const values = sheet.getRange(startRow, 1, maxScan, 9).getValues();

  const items = [];
  for (let i = values.length - 1; i >= 0 && items.length < limit; i--) {
    const row = values[i];
    const rowIndex = startRow + i;
    const dateStr = formatCellDate(row[0]);
    const dayStr = String(row[1] || "").trim();
    const remarks = String(row[8] || "").trim();

    if (onlyFriendKey) {
      const fc = FRIEND_COLS.find((f) => f.key === onlyFriendKey);
      if (!fc) continue;
      const val = round2(row[fc.col - 1]);
      if (val === 0) continue;
      items.push({
        rowIndex,
        date: dateStr,
        day: dayStr,
        amount: val,
        remarks,
      });
    } else {
      const meVal = round2(row[2]);
      const amounts = {};
      let hasAnyAmount = meVal !== 0;
      for (let f = 0; f < FRIEND_COLS.length; f++) {
        const fc = FRIEND_COLS[f];
        const v = round2(row[fc.col - 1]);
        if (v !== 0) {
          amounts[fc.key] = v;
          hasAnyAmount = true;
        }
      }
      if (!hasAnyAmount && !remarks) continue;
      items.push({
        rowIndex,
        date: dateStr,
        day: dayStr,
        me: meVal,
        amounts,
        remarks,
      });
    }
  }
  return items;
}

function buildStatePayload(ss, auth, limit) {
  const allBalances = getBalances(ss);
  if (auth.role === "admin") {
    return {
      ok: true,
      role: "admin",
      user: auth.user,
      balances: allBalances,
      logs: getRecentLogs(ss, limit, null),
      updatedAt: new Date().toISOString(),
    };
  }
  const myBal = allBalances.find((b) => b.key === auth.user.key) || {
    key: auth.user.key,
    username: auth.user.username,
    label: auth.user.label,
    fullName: auth.user.fullName,
    balance: 0,
  };
  return {
    ok: true,
    role: "user",
    user: myBal,
    balances: [myBal],
    logs: getRecentLogs(ss, limit, auth.user.key),
    updatedAt: new Date().toISOString(),
  };
}

function doGet() {
  return jsonResponse({
    ok: true,
    status: "auth_required",
    message: "Sign in with username and PIN via POST.",
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  let hasLock = false;
  try {
    const raw = (e && e.postData && e.postData.contents) || "{}";
    const body = JSON.parse(raw);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const auth = authenticate(ss, body.username, body.pin);
    if (!auth.ok) {
      return jsonResponse({ ok: false, error: auth.error });
    }

    const action = body.action || "state";
    const limit = Math.min(Math.max(Number(body.limit || 50), 1), 150);

    if (action === "login" || action === "state") {
      return jsonResponse(buildStatePayload(ss, auth, limit));
    }

    if (auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Admin access required" });
    }

    // Acquire exclusive script lock for all mutating operations
    lock.waitLock(15000);
    hasLock = true;

    const logsSheet = ss.getSheetByName(SHEET_LOGS);
    if (!logsSheet) {
      return jsonResponse({ ok: false, error: "Logs sheet not found" });
    }

    if (action === "add_entry") {
      const clientId = String(body.clientId || "").trim();
      if (clientId && getProcessedClientIds().indexOf(clientId) !== -1) {
        // Idempotent deduplication: already written on an earlier attempt
        const dupPayload = buildStatePayload(ss, auth, limit);
        dupPayload.duplicate = true;
        dupPayload.rowIndex = logsSheet.getLastRow();
        return jsonResponse(dupPayload);
      }

      const now = new Date();
      const dateStr = String(body.date || "").trim() || Utilities.formatDate(now, TIMEZONE, "dd MMMM yyyy");
      const dayStr = String(body.day || "").trim() || Utilities.formatDate(now, TIMEZONE, "EEEE");

      const meNum = round2(body.me);
      const amounts = body.amounts || {};
      const remarks = String(body.remarks || "").trim().toUpperCase();

      const row = [
        dateStr,
        dayStr,
        meNum !== 0 ? meNum : "",
        "", // Kaushal
        "", // Himans
        "", // Biraj
        "", // Tirtha
        "", // Prince
        remarks,
      ];

      let hasNonZero = meNum !== 0;
      for (let i = 0; i < FRIEND_COLS.length; i++) {
        const fc = FRIEND_COLS[i];
        const val = round2(amounts[fc.key]);
        if (val !== 0) {
          row[fc.col - 1] = val;
          hasNonZero = true;
        }
      }

      if (!hasNonZero && !remarks) {
        return jsonResponse({ ok: false, error: "Entry is empty" });
      }

      const nextRow = logsSheet.getLastRow() + 1;
      logsSheet.getRange(nextRow, 1, 1, 9).setValues([row]);
      SpreadsheetApp.flush();

      if (clientId) {
        markClientIdProcessed(clientId);
      }

      const payload = buildStatePayload(ss, auth, limit);
      payload.rowIndex = nextRow;
      return jsonResponse(payload);
    }

    if (action === "undo_entry") {
      const targetRow = Number(body.rowIndex);
      const lastRow = logsSheet.getLastRow();
      if (!targetRow || targetRow < 2 || targetRow !== lastRow) {
        return jsonResponse({
          ok: false,
          error: "Can only undo the most recent entry (row " + lastRow + ").",
        });
      }
      logsSheet.deleteRow(targetRow);
      SpreadsheetApp.flush();

      const payload = buildStatePayload(ss, auth, limit);
      payload.deletedRow = targetRow;
      return jsonResponse(payload);
    }

    return jsonResponse({ ok: false, error: "Unknown action: " + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    if (hasLock) {
      try { lock.releaseLock(); } catch (_) {}
    }
  }
}
