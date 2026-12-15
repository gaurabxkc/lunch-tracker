/**
 * Lunch Tracker — Google Apps Script Web App Backend
 * Bound to: "Lunch Tracker Data" spreadsheet
 *
 * Setup:
 * 1. Open "Lunch Tracker Data" -> Extensions -> Apps Script
 * 2. Paste this file into Code.gs and save
 * 3. Go to Project Settings (gear icon) -> Script Properties -> Add property:
 *      Key:   ADMIN_PIN
 *      Value: <your numeric PIN>
 * 4. Click Deploy -> New deployment -> Web app
 *      Execute as: Me
 *      Who has access: Anyone
 * 5. Copy the Web App URL into config.js in the PWA repo.
 */

const SHEET_LOGS = "Logs";
const SHEET_FDATA = "FData";
const TIMEZONE = "Asia/Kathmandu";

// Column mapping in Logs (1-based)
// A: Date, B: Day, C: Me, D: Kaushal, E: Himans, F: Biraj, G: Tirtha, H: Prince, I: Remarks
const FRIEND_COLS = [
  { key: "kau_shal", label: "Kaushal", col: 4 },
  { key: "himans",   username: "_himans", label: "Himans", col: 5 },
  { key: "b_raj",    label: "Biraj",   col: 6 },
  { key: "tirtha",   username: "_tirtha_", label: "Tirtha", col: 7 },
  { key: "prince",   label: "Prince",  col: 8 },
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

  // Columns B..E: username, full_name, nbalance, withdrawn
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

function formatCellDate(val) {
  if (!val) return "";
  if (Object.prototype.toString.call(val) === "[object Date]" && !isNaN(val)) {
    return Utilities.formatDate(val, TIMEZONE, "dd MMM yyyy");
  }
  return String(val).trim();
}

function getRecentLogs(ss, limit) {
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
    const remarks = String(row[8] || "").trim();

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
  return items;
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || "state";
    if (action === "ping") {
      return jsonResponse({ ok: true, time: new Date().toISOString() });
    }
    const limit = Math.min(
      Math.max(Number((e && e.parameter && e.parameter.limit) || 50), 1),
      150
    );
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    return jsonResponse({
      ok: true,
      balances: getBalances(ss),
      logs: getRecentLogs(ss, limit),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) || "{}";
    const body = JSON.parse(raw);

    const expectedPin = getAdminPin();
    if (!expectedPin) {
      return jsonResponse({
        ok: false,
        error: "ADMIN_PIN is not configured in Apps Script Properties.",
      });
    }
    if (String(body.pin || "").trim() !== String(expectedPin).trim()) {
      return jsonResponse({ ok: false, error: "Invalid Admin PIN" });
    }

    const action = body.action;
    if (action === "verify_pin") {
      return jsonResponse({ ok: true });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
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

      return jsonResponse({
        ok: true,
        rowIndex: nextRow,
        balances: getBalances(ss),
        logs: getRecentLogs(ss, 50),
        updatedAt: new Date().toISOString(),
      });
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

      return jsonResponse({
        ok: true,
        deletedRow: targetRow,
        balances: getBalances(ss),
        logs: getRecentLogs(ss, 50),
        updatedAt: new Date().toISOString(),
      });
    }

    return jsonResponse({ ok: false, error: "Unknown action: " + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}
