/**
 * Lunch Tracker — Google Apps Script Web App Backend (v2: Per-User Auth)
 * Bound to: "Lunch Tracker Data" spreadsheet
 *
 * Auth:
 * - Admin: username "gxkc" + ADMIN_PIN stored in Script Properties
 * - Friends: username (or first name, case-insensitive) + 4-digit pin in Sheet1!E
 *   Friends ONLY receive their own balance and their own filtered log amounts.
 */

const SHEET_LOGS = "Logs";
const SHEET_FDATA = "FData";
const SHEET_USERS = "Sheet1";
const ADMIN_USERNAME = "gxkc";
const TIMEZONE = "Asia/Kathmandu";

const FRIEND_COLS = [
  { key: "kau_shal", username: "kau_shal", label: "Kaushal", col: 4 },
  { key: "himans",   username: "_himans",  label: "Himans",  col: 5 },
  { key: "b_raj",    username: "b_raj",    label: "Biraj",   col: 6 },
  { key: "tirtha",   username: "_tirtha_", label: "Tirtha",  col: 7 },
  { key: "prince",   username: "prince",   label: "Prince",  col: 8 },
];

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getAdminPin() {
  return PropertiesService.getScriptProperties().getProperty("ADMIN_PIN");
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
      balance: Number(nbalance) || 0,
      withdrawn: Number(withdrawn) || 0,
    });
  }
  return result;
}

function getUserCredentials(ss) {
  const sheet = ss.getSheetByName(SHEET_USERS);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  // Columns A..E: full_name, username, balance, deposited, pin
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

  // Admin check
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

  // Friend check (matches Sheet1 username OR first name label, case-insensitive)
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

  const maxScan = Math.min(lastRow - 1, 250);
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
      // Friend view: return ONLY rows involving this friend, with ONLY their amount
      const fc = FRIEND_COLS.find((f) => f.key === onlyFriendKey);
      if (!fc) continue;
      const val = Number(row[fc.col - 1]) || 0;
      if (val === 0) continue;
      items.push({
        rowIndex,
        date: dateStr,
        day: dayStr,
        amount: val,
        remarks,
      });
    } else {
      // Admin view: full row
      const meVal = Number(row[2]) || 0;
      const amounts = {};
      let hasAnyAmount = meVal !== 0;
      for (let f = 0; f < FRIEND_COLS.length; f++) {
        const fc = FRIEND_COLS[f];
        const v = Number(row[fc.col - 1]) || 0;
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

// Public GET intentionally exposes NO user balances or logs
function doGet() {
  return jsonResponse({
    ok: true,
    status: "auth_required",
    message: "Sign in with username and PIN via POST.",
  });
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) || "{}";
    const body = JSON.parse(raw);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const auth = authenticate(ss, body.username, body.pin);
    if (!auth.ok) {
      return jsonResponse({ ok: false, error: auth.error });
    }

    const action = body.action || "state";
    const limit = Math.min(Math.max(Number(body.limit || 60), 1), 150);

    if (action === "login" || action === "state") {
      return jsonResponse(buildStatePayload(ss, auth, limit));
    }

    // Write operations are strictly Admin-only
    if (auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Admin access required" });
    }

    const logsSheet = ss.getSheetByName(SHEET_LOGS);
    if (!logsSheet) {
      return jsonResponse({ ok: false, error: "Logs sheet not found" });
    }

    if (action === "add_entry") {
      const now = new Date();
      const dateStr = Utilities.formatDate(now, TIMEZONE, "dd MMMM yyyy");
      const dayStr = Utilities.formatDate(now, TIMEZONE, "EEEE");

      const meNum = Number(body.me) || 0;
      const amounts = body.amounts || {};
      const remarks = String(body.remarks || "").trim();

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
        const val = Number(amounts[fc.key]) || 0;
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
  }
}
