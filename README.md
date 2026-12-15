# Lunch Tracker PWA 🍱

A fast, mobile-first Progressive Web App (PWA) for logging daily lunch & group expenses directly into **Google Sheets** via a **Google Apps Script Web App**.

## Features
- **Instant Mobile UI:** Opens from your phone's home screen with zero cold-start delay.
- **3 Logging Modes (Admin PIN unlocked once per device):**
  - **Custom:** Enter individual amounts per friend (`+50` / `+100` quick buttons) + remarks presets (`khaja`, `chiya`, `momo`, etc.).
  - **Split:** Equal split by total bill or per-person amount, with **"Who Paid?"** automatic offset calculation.
  - **Payment:** 1-tap settlement recording (`Full` balance or custom amount).
- **Read-Only Friend View:** Friends open the same URL to check live balances and tap their name to see their personal expense history—no login needed.
- **Google Sheets as Source of Truth:** Appends rows directly to `Logs` with auto Nepal date/day, keeping all `FData` formulas intact.

## Setup

### 1. Deploy Google Apps Script Backend
1. Open your **Lunch Tracker Data** Google Sheet → **Extensions → Apps Script**.
2. Paste the contents of [`apps-script/Code.gs`](apps-script/Code.gs) into `Code.gs` and save.
3. Open **Project Settings (⚙)** → **Script Properties** → **Add script property**:
   - Property: `ADMIN_PIN`
   - Value: your numeric PIN
4. Click **Deploy → New deployment → Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
5. Authorize and copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).

### 2. Connect the PWA
Paste the Web App URL into `API_URL` in [`config.js`](config.js) and push to GitHub (or paste it in the app's **⚙ Settings** modal).

## Running Tests
```bash
node --test tests/split.test.mjs
```
