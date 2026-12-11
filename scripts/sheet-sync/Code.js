/**
 * MoneyFlow V2 - Supabase to Google Sheets Sync
  * Version: 38 (v38: respect data_start_row from profile, delete VIB template prefill draft rows, preserve bank header format)
 * Last Updated: 2026-12-10 | v38: generic FULL_SYNC now respects data_start_row from profile, only clears from data_start_row downward preserving header rows above; template prefill/orphan rows cross-checked against synced items before deletion so real rows shift up correctly. VPB excluded (preserve-in-place).
 * Features: INSERT/UPDATE/DELETE/FULL_SYNC/FULL_SYNC_YEAR, auto-sort (slot-aware), bank info, QR image, toast
 * LAYOUT: A-K (data + Recon K, always visible), L (thin 15px gap), M-O (summary — fixed), P/Q (hidden helpers)
 * A: ID (Hidden) | B: Type | C: Date (dd-MM) | D: Shop (ARRAYFORMULA from P/Src) | E: Notes
 * F: Amount | G: % Back | H: đ Back | I: Σ Back | J: Final | K: Recon (VISIBLE) | L: gap(15) |
 * M: No. | N: Summary | O: Value | P: Src (Hidden) | Q: SortKey (Hidden)
 */

// ---------------------------------------------------------------------------
// Column layout (v19) — single source of truth
// ---------------------------------------------------------------------------
var COL_SRC = 16;      // P: Src (hidden) — feeds D: Shop ARRAYFORMULA
var COL_SORTKEY = 17;  // Q: SortKey (hidden) — [SMART SORT] numeric slot
var DATA_MAIN_COLS = 11; // A..K
var COL_GAP = 12;      // L: thin gap (15px)
var COL_SUMMARY = 13;  // M: summary block start (M:O)
var FLOW_LOGS_TAB = "Flow Logs"; // diagnostic trail (written by appendFlowLog)

// ---------------------------------------------------------------------------
// Config — app base URL (public, non-secret). Override per-sheet via Script
// Property `APP_URL` if you run against a different deployment.
// ---------------------------------------------------------------------------

var DEFAULT_APP_URL = 'https://rei-flow.vercel.app';

// ---------------------------------------------------------------------------
// Stub — prevents "Script function not found" error from stale triggers
// ---------------------------------------------------------------------------

function handleSpreadsheetChange(e) {
  // no-op: existing trigger references this; safe to ignore
}

// ---------------------------------------------------------------------------
// UI Menu — runs when spreadsheet opens
// ---------------------------------------------------------------------------

function onOpen() {
  // Hide Default tab if it exists
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var defaultSheet = ss.getSheetByName('Default');
  if (defaultSheet && ss.getSheets().length > 1) {
    defaultSheet.hideSheet();
  }

  var ui = SpreadsheetApp.getUi();
  // v23+: "Pull Reconcile to DB" removed — recon reconcile is now part of the
  // app's single 2-way Sync button (pull-first convergence, M3-S21).
  ui.createMenu('Flow')
    .addItem('Push Manual Rows to DB', 'pushManualToDB')
    .addItem('Format & Sort', 'formatAndSortSheet')
    .addToUi();
}

/**
 * Flow Logs — lightweight diagnostic trail written to a "Flow Logs" tab.
 * Loaded by doGet?action=fetch_logs (last 50 entries, newest first) so an
 * operator/agent can read flow failures remotely without screen sharing.
 * Row: [ISO timestamp, action, status, detail (truncated 400 chars, single line)]
 */
function appendFlowLog(action, status, detail) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var logSheet = ss.getSheetByName(FLOW_LOGS_TAB);
    var logTabs = ss.getSheets().map(function (s) { return s.getName(); });
    if (!logSheet) {
      logSheet = ss.insertSheet(FLOW_LOGS_TAB, logTabs.length);
      logSheet.getRange("A1:D1").setValues([["Time", "Action", "Status", "Detail"]]).setFontWeight("bold");
      logSheet.setFrozenRows(1);
      logSheet.setColumnWidth(1, 160);
      logSheet.setColumnWidth(2, 110);
      logSheet.setColumnWidth(3, 70);
      logSheet.setColumnWidth(4, 640);
    }
    var oneline = String(detail === null || detail === undefined ? "" : detail)
      .replace(/[\r\n]+/g, " ").trim();
    logSheet.appendRow([new Date(), action, status, oneline.slice(0, 400)]);
  } catch (logErr) {
    // never let logging break the flow itself
    try { SpreadsheetApp.getActive().toast('Log write failed: ' + logErr.message, 'Flow', 4); } catch (e2) {}
  }
}

/** Read last N log rows, newest first (for doGet?action=fetch_logs). */
function fetchFlowLogs(limit) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var logSheet = ss.getSheetByName(FLOW_LOGS_TAB);
  if (!logSheet) return [];
  var last = logSheet.getLastRow();
  if (last < 2) return [];
  var take = Math.min(limit, last - 1);
  var rows = logSheet.getRange(last - take + 1, 1, take, 4).getValues();
  var out = [];
  for (var i = rows.length - 1; i >= 0; i--) {
    out.push({ t: rows[i][0], action: rows[i][1], status: rows[i][2], msg: rows[i][3] });
  }
  return out;
}

function formatAndSortSheet() {
  try {
    var sheet = SpreadsheetApp.getActiveSheet();

    // Ensure current layout (migrate + headers + widths + summary + hidden cols)
    ensureSetup(sheet);

  // STEP 1: Clean blank/duplicate rows (data block only, preserve N:P + manual rows w/o ID)
  var lastDataRow = getLastDetailRow(sheet);
  var cleaned = 0;

  if (lastDataRow >= 2) {
    var readCount = lastDataRow - 1;
    var rows = readDataRows(sheet, readCount);
    var kept = [];
    var seenIds = {};

    for (var i = 0; i < rows.length; i++) {
      var id = rows[i].main[0];
      var notes = rows[i].main[4];  // E: Notes
      var amount = rows[i].main[5]; // F: Amount

      if (!id || id === '') { kept.push(rows[i]); continue; } // manual row → keep

      // Blank DB row: ID exists but Notes AND Amount empty
      if ((!notes || notes === '') && (!amount || amount === 0)) { cleaned++; continue; }

      // Duplicate IDs (keep first)
      if (seenIds[id]) { cleaned++; continue; }
      seenIds[id] = true;
      kept.push(rows[i]);
    }

    // Rewrite the data block from the kept rows
    sheet.getRange(2, 1, readCount, DATA_MAIN_COLS).clearContent();
    sheet.getRange(2, COL_SRC, readCount, 2).clearContent();
    if (kept.length > 0) writeDataRows(sheet, kept);

    lastDataRow = getLastDetailRow(sheet);
  }

  if (lastDataRow < 2) {
    SpreadsheetApp.getActive().toast('No data rows to format.', 'Flow', 5);
    return;
  }

  // STEP 2: Keep helper cols hidden, K/L/M visible
  try { sheet.hideColumns(1); } catch (e) {}
  try { sheet.hideColumns(COL_SRC); } catch (e) {}
  try { sheet.hideColumns(COL_SORTKEY); } catch (e) {}
  try { sheet.showColumns(11, 3); } catch (e) {}

  // STEP 3: Sort by Date (C) then [SMART SORT] SortKey (Q), then re-apply array formulas
  sortDataRows(sheet);
  applyArrayFormulas(sheet);

  // STEP 4: Borders + font for detail block A:K
  lastDataRow = getLastDetailRow(sheet);
  for (var r = 2; r <= lastDataRow; r++) {
    sheet.getRange(r, 1, 1, DATA_MAIN_COLS)
      .setBorder(true, true, true, true, true, true, '#000000', SpreadsheetApp.BorderStyle.SOLID)
      .setFontSize(12);
  }

  // STEP 5: Auto-resize columns E (Notes) and G (% Back)
  sheet.autoResizeColumn(5);
  sheet.autoResizeColumn(7);

  // Apply formatting to summary table (borders M2:O7, numbers O2:O5)
  applyAllFormatting(sheet);

  var msg = 'Formatted & sorted by date.';
  if (cleaned > 0) msg += ' Cleaned ' + cleaned + ' blank rows.';
  SpreadsheetApp.getActive().toast(msg, 'Flow', 5);
  } catch (e) {
    SpreadsheetApp.getActive().toast('Format failed: ' + e.message, 'Flow', 10);
  }
}

function pushManualToDB() {
  var sheet = SpreadsheetApp.getActiveSheet();
  var tabName = sheet.getName();

  // Extract cycle from tab name
  var cycleMatch = tabName.match(/(\d{4}-\d{2})/);
  if (!cycleMatch) {
    SpreadsheetApp.getActive().toast('Error: Tab name must contain YYYY-MM format', 'Flow', 5);
    return;
  }
  var cycle = cycleMatch[1];

  // Use getLastDetailRow (B..K) so manual rows without an ID at the bottom are read
  var lastDataRow = getLastDetailRow(sheet);
  if (lastDataRow < 2) {
    SpreadsheetApp.getActive().toast('No data rows found.', 'Flow', 5);
    return;
  }

  var data = sheet.getRange(2, 1, lastDataRow - 1, DATA_MAIN_COLS).getValues();
  var manualRows = [];
  var totalIn = 0;
  var totalOut = 0;
  var inCount = 0;
  var outCount = 0;

  for (var i = 0; i < data.length; i++) {
    var id = data[i][0];
    var type = data[i][1];
    var amount = data[i][5];

    // Only rows with empty ID AND has a Type value (In/Out)
    if ((!id || id === '') && (type === 'In' || type === 'Out')) {
      manualRows.push({ row: i + 2, type: type, amount: amount });
      if (type === 'In') {
        totalIn += amount;
        inCount++;
      } else {
        totalOut += amount;
        outCount++;
      }
    }
  }

  if (manualRows.length === 0) {
    SpreadsheetApp.getActive().toast('No manual rows found.', 'Flow', 5);
    return;
  }

  // Format + mark rows as synced
  for (var j = 0; j < manualRows.length; j++) {
    var r = manualRows[j].row;
    var rowRange = sheet.getRange(r, 1, 1, 11);

    rowRange.setBorder(true, true, true, true, true, true, '#000000', SpreadsheetApp.BorderStyle.SOLID);
    rowRange.setFontSize(12);

    sheet.getRange(r, 1).setValue('synced-lump-sum');
  }

  // Build summary notes
  var summaryParts = [];
  if (totalIn > 0) summaryParts.push(inCount + ' In: ' + totalIn.toLocaleString());
  if (totalOut > 0) summaryParts.push(outCount + ' Out: ' + totalOut.toLocaleString());
  var summaryNotes = 'Lump sum ' + cycle + ' [' + summaryParts.join(', ') + '] - manual';

  // Call lump-sum API
  var apiUrl = 'https://your-app.vercel.app/api/transactions/lump-sum';

  if (totalIn > 0) {
    try {
      UrlFetchApp.fetch(apiUrl, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ cycle: cycle, amount: totalIn, type: 'income', notes: summaryNotes })
      });
    } catch (e) {
      SpreadsheetApp.getActive().toast('API Error (In): ' + e.message, 'Flow', 5);
      return;
    }
  }

  if (totalOut > 0) {
    try {
      UrlFetchApp.fetch(apiUrl, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ cycle: cycle, amount: totalOut, type: 'expense', notes: summaryNotes })
      });
    } catch (e) {
      SpreadsheetApp.getActive().toast('API Error (Out): ' + e.message, 'Flow', 5);
      return;
    }
  }

  SpreadsheetApp.getActive().toast(
    'Done! ' + manualRows.length + ' rows | In: ' + totalIn.toLocaleString() + ' | Out: ' + totalOut.toLocaleString() + ' | ' + cycle,
    'Flow', 5
  );
}

/**
 * Full sync YEAR mode: all transactions of the year go into a single sheet.
 * Creates or reuses sheet named by the year (e.g. "2026").
 */
function fullSyncYear(record) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var year = record.year || new Date().getFullYear().toString();
  var sheet = ss.getSheetByName(year);
  if (!sheet) {
    sheet = ss.insertSheet(year);
  }
  ensureSetup(sheet);
  if (record.records && record.records.length > 0) {
    syncSheetData(sheet, record.records);
  }
  applyBankInfoDisplay(sheet, record);
}
function syncSheetData(sheet, records) {
  var uniqueRecords = dedupeSyncRecords(records || []);

  // 1. Save summary table (M:O)
  var summaryData = sheet.getRange("M1:O5").getValues();

  // 2. Sort by date + slot (NOT services-first — date priority)
  var sorted = uniqueRecords.slice().sort(function(a, b) {
    var aDate = (a.occurred_at || "").split("T")[0];
    var bDate = (b.occurred_at || "").split("T")[0];
    if (aDate !== bDate) return aDate < bDate ? -1 : 1;

    // [SMART SORT] Then by slot number parsed from notes (handles Đơn/Don + missing diacritics + Avakid->last)
    var aSlot = parseSortKey(a.notes);
    var bSlot = parseSortKey(b.notes);
    return aSlot - bSlot;
  });

  // 3. Build rows: A..K (11 cols) + hidden Src/SortKey pair (v17 layout)
  var rows = sorted.map(function(r) {
    var type = "Out";
    if (r.type === "income" || r.type === "repayment" || r.type === "transfer_in" || r.type === "cashback") {
      type = "In";
    }
    return {
      main: [
        r.id,                            // A: ID
        type,                            // B: Type
        formatDate(r.occurred_at),       // C: Date (DD-MM)
        "",                              // D: Shop (ARRAYFORMULA)
        r.notes || "",                   // E: Notes
        r.amount || 0,                   // F: Amount
        r.cashback_share_percent || "",  // G: % Back (blank if 0)
        r.cashback_share_fixed || "",    // H: đ Back (blank if 0)
        "",                              // I: Σ Back (ARRAYFORMULA)
        "",                              // J: Final Price (ARRAYFORMULA)
        r.recon || ""                   // K: Recon (2-way: written from DB)
      ],
      src: r.shop_source || "",          // P: Src
      sortKey: parseSortKey(r.notes)     // Q: [SMART SORT] SortKey
    };
  });

  // 4. Resize sheet to fit data + margin, clear and write sorted rows
  var minRows = Math.max(rows.length + 5, 100); // keep at least 100 rows
  var totalRows = sheet.getMaxRows();
  if (totalRows > minRows) {
    sheet.deleteRows(minRows + 1, totalRows - minRows);
  }
  clearWritableDataRows(sheet, 2, minRows, true);
  sheet.getRange(2, COL_SRC, minRows, 2).clearContent().clearFormat();
  if (rows.length > 0) {
    writeDataRows(sheet, rows);
  }

  // 5. Restore summary table (M:O)
  sheet.getRange("M1:O5").setValues(summaryData);

  // 6. Apply formatting (borders only, no background color)
  var numRows = rows.length;
  for (var i = 0; i < numRows; i++) {
    var row = i + 2;
    var rowRange = sheet.getRange(row, 1, 1, 11);
    rowRange.setBorder(true, true, true, true, true, true, '#000000', SpreadsheetApp.BorderStyle.SOLID);
    rowRange.setFontSize(12);
  }

  // 7. Auto-resize E (Notes) and G (% Back)
  sheet.autoResizeColumn(5);
  sheet.autoResizeColumn(7);

  // 8. Hide A (ID), P (Src) and Q (SortKey); keep K/L visible
  try { sheet.hideColumns(1); } catch (e) {}
  try { sheet.hideColumns(COL_SRC); } catch (e) {}
  try { sheet.hideColumns(COL_SORTKEY); } catch (e) {}
  try { sheet.showColumns(11, 3); } catch (e) {}

  // 9. Restore summary formulas
  sheet.getRange("O2").setFormula('=SUMIFS(F:F;B:B;"In") * -1');
  sheet.getRange("O3").setFormula('=SUMIFS(F:F;B:B;"Out")');
  sheet.getRange("O4").setFormula("=SUM(I:I)");
  sheet.getRange("O5").setFormula("=SUM(J:J)");

  // 9b. Restore only missing, outdated, or broken array formulas.
  applyArrayFormulas(sheet);

  // 10. Apply alignment
  sheet.getRange("B2:B1000").setHorizontalAlignment("center");
  sheet.getRange("C2:C1000").setHorizontalAlignment("center");
  sheet.getRange("D2:D1000").setHorizontalAlignment("center");

  // 11. Apply conditional formatting for "In" rows
  var rules = sheet.getConditionalFormatRules();
  var newRules = rules.filter(function(rule) {
    var ranges = rule.getRanges();
    return !ranges.some(function(range) {
      return range.getColumn() === 2;
    });
  });
  var inRule = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$B2="In"')
    .setBackground('#dcfce7')
    .setRanges([sheet.getRange('A2:K1000')])
    .build();
  newRules.push(inRule);
  sheet.setConditionalFormatRules(newRules);

  // 12. Toast
  SpreadsheetApp.getActive().toast('Full sync: ' + rows.length + ' rows written.', 'Flow', 5);
  return rows.length;
}

function dedupeSyncRecords(records) {
  var uniqueRecords = [];
  var indexesById = Object.create(null);
  records.forEach(function(record) {
    if (!record || record.id === undefined || record.id === null || record.id === "") {
      throw new Error("FULL_SYNC record is missing txn_id");
    }
    var id = String(record.id);
    if (Object.prototype.hasOwnProperty.call(indexesById, id)) {
      uniqueRecords[indexesById[id]] = record;
    } else {
      indexesById[id] = uniqueRecords.length;
      uniqueRecords.push(record);
    }
  });
  return uniqueRecords;
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return ContentService.createTextOutput(JSON.stringify({ error: "Server busy" })).setMimeType(ContentService.MimeType.JSON);
  }

  return handleSheetRequest(e);
}

/**
 * GET entrypoint: health check + cycle stats + recon fetch (Sprint A1)
 * Usage: GET /exec?person_id=<UUID>&cycle_tag=YYYY-MM
  *   - without params          → { status: 'ok', version: 22 }
  *   - with cycle_tag          → { status: 'ok', cycle_tag, row_count }
  *   - action=fetch_recon&cycle_tag=YYYY-MM → { status:'ok', cycle_tag, rows:[{id,recon}] }
  *   - action=fetch_logs       → { status:'ok', logs:[...] } (50 newest)
  *   - action=debug_rows&cycle_tag=YYYY-MM → { status:'ok', cycle_tag, rows:[...10 first rows: id/date/shop/notes/recon/src/sortkey] }
 */
function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : null;
    var cycle = (e && e.parameter && e.parameter.cycle_tag) ? e.parameter.cycle_tag : null;

    if (action === "fetch_recon") {
      if (!cycle) {
        return ContentService.createTextOutput(
          JSON.stringify({ error: "cycle_tag required" })
        ).setMimeType(ContentService.MimeType.JSON);
      }
      var ssRecon = SpreadsheetApp.getActiveSpreadsheet();
      var reconSheet = ssRecon.getSheetByName(cycle);
      var reconRows = [];
      if (reconSheet) {
        // Ensure the sheet is on the new layout (migrates legacy K=Src → K=Recon)
        // and D/Shop formulas point at the shifted Src column before reading Recon.
        ensureSetup(reconSheet);
        applyArrayFormulas(reconSheet);
        var last = getLastDataRow(reconSheet);
        if (last >= 2) {
          var vals = reconSheet.getRange(2, 1, last - 1, 11).getValues(); // A..K
          for (var i2 = 0; i2 < vals.length; i2++) {
            var rid = vals[i2][0];
            if (!rid) continue;
            var rrec = vals[i2][10]; // K: Recon
            reconRows.push({ id: String(rid), recon: rrec === null || rrec === undefined ? "" : String(rrec) });
          }
        }
      }
      return ContentService.createTextOutput(
        JSON.stringify({ status: "ok", cycle_tag: cycle, rows: reconRows })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "fetch_logs") {
      return ContentService.createTextOutput(
        JSON.stringify({ status: "ok", logs: fetchFlowLogs(50) })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === "debug_rows") {
      // v22 diagnostic (read-only): first 10 rows — A/C/D(calc)/E/K/P/Q
      if (!cycle) {
        return ContentService.createTextOutput(
          JSON.stringify({ error: "cycle_tag required" })
        ).setMimeType(ContentService.MimeType.JSON);
      }
      var ssDbg = SpreadsheetApp.getActiveSpreadsheet();
      var dbgSheet = ssDbg.getSheetByName(cycle);
      var dbgRows = [];
      if (dbgSheet) {
        ensureSetup(dbgSheet);
        applyArrayFormulas(dbgSheet);
        SpreadsheetApp.flush();
        var lastDbg = getLastDataRow(dbgSheet);
        if (lastDbg >= 2) {
          var nDbg = Math.min(lastDbg - 1, 10);
          var aDbg = dbgSheet.getRange(2, 1, nDbg, 1).getValues();
          var cDbg = dbgSheet.getRange(2, 3, nDbg, 1).getValues();
          var dDbg = dbgSheet.getRange(2, 4, nDbg, 1).getValues();
          var eDbg = dbgSheet.getRange(2, 5, nDbg, 1).getValues();
          var kDbg = dbgSheet.getRange(2, 11, nDbg, 1).getValues();
          var pDbg = dbgSheet.getRange(2, COL_SRC, nDbg, 1).getValues();
          var qDbg = dbgSheet.getRange(2, COL_SORTKEY, nDbg, 1).getValues();
          for (var di = 0; di < nDbg; di++) {
            dbgRows.push({
              row: di + 2,
              id: String(aDbg[di][0] || ""),
              date: String(cDbg[di][0] == null ? "" : cDbg[di][0]).slice(0, 10),
              shop: String(dDbg[di][0] == null ? "" : dDbg[di][0]),
              notes: String(eDbg[di][0] == null ? "" : eDbg[di][0]).slice(0, 40),
              recon: String(kDbg[di][0] == null ? "" : kDbg[di][0]),
              src: String(pDbg[di][0] == null ? "" : pDbg[di][0]),
              sortkey: String(qDbg[di][0] == null ? "" : qDbg[di][0])
            });
          }
        }
      }
      return ContentService.createTextOutput(
        JSON.stringify({ status: "ok", cycle_tag: cycle, rows: dbgRows })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (!cycle) {
      return ContentService.createTextOutput(
        JSON.stringify({ status: 'ok', version: 38, service: 'money-gemini-sheet-sync', features: ['FULL_SYNC', 'FULL_SYNC_YEAR', 'BATCH_SYNC', 'BATCH_PRUNE'] })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(cycle);
    if (!sheet) {
      return ContentService.createTextOutput(
        JSON.stringify({ status: 'ok', cycle_tag: cycle, row_count: 0, tab_exists: false })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    var rowCount = sheet.getLastRow();
    return ContentService.createTextOutput(
      JSON.stringify({
        status: 'ok',
        cycle_tag: cycle,
        tab_exists: true,
        row_count: rowCount,
        data_rows: Math.max(0, rowCount - 1)
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * Sprint 7C: Batch Excel / Auto-Pay Projection Sync (read-only view of Turso card_autopay_items).
 * Tab name defaults to Batch_YYYY-MM (or explicit target_sheet_tab e.g. MBB_2026-12 / VIB_2026-12).
 */
function handleBatchSync(ss, record) {
  var cycleMonth = String((record && (record.cycle_month || record.cycle_tag)) || "Unknown").trim();
  var tabName = String((record && (record.target_sheet_tab || record.target_tab)) || ("Batch_" + cycleMonth)).trim();
  var items = (record && Array.isArray(record.records)) ? record.records : [];
  var profile = record && record.export_profile;
  var profileColumns = [];
  if (profile && profile.columns_json) {
    try {
      var parsedColumns = Array.isArray(profile.columns_json)
        ? profile.columns_json
        : JSON.parse(String(profile.columns_json));
      if (Array.isArray(parsedColumns)) profileColumns = parsedColumns;
    } catch (_) {
      throw new Error("Invalid batch export profile columns_json");
    }
  }
  if (profile && profileColumns.length === 0) throw new Error("BATCH_SHEET_INVALID_PROFILE");
  if (profileColumns.length > 0) {
    return handleBankTemplateBatchSync(ss, record, items, profile, profileColumns);
  }
  if (record.replace_scope && (record.replace_scope.cycle_id || record.replace_scope.cluster_key)) {
    throw new Error("BATCH_SHEET_GENERIC_SCOPE_UNSUPPORTED");
  }
  items = items.filter(function (item) {
    var amount = Number(item.amount);
    if (!isFinite(amount)) throw new Error("BATCH_SHEET_INVALID_AMOUNT");
    return Math.round(amount) > 0 && String(item.item_status || item.status || "").toLowerCase() !== "skipped";
  });

  var sheet = ss.getSheetByName(tabName);
  if (!sheet) sheet = ss.insertSheet(tabName);

  var genericHeaders = [
    "STT",
    "Cụm thẻ",
    "Bank nguồn",
    "Thẻ / TK nhận",
    "STK nhận",
    "Ngân hàng",
    "Số tiền",
    "Nội dung CK",
    "Trạng thái",
    "UUID giao dịch"
  ];
  var headers = profileColumns.length > 0
    ? profileColumns.map(function (column) { return column.header || column.field; })
    : genericHeaders;
  var numCols = headers.length;
// Respect data_start_row from profile (VIB=5, MBB=2, VPB=2)
// so the sync only touches the data area and preserves the header/format above it.
var dataStartRow = profile && profile.data_start_row ? Number(profile.data_start_row) : 2;
var maxRows = Math.max(items.length + 5, 30);

// Only clear from data_start_row downward; preserve header and rows above
if (dataStartRow > 1) {
  sheet.getRange(dataStartRow, 1, sheet.getMaxRows() - dataStartRow + 1, numCols).clearContents();
  sheet.getRange(dataStartRow, 1, sheet.getMaxRows() - dataStartRow + 1, numCols).clearFormats();
} else {
  sheet.clearContents();
  sheet.clearFormats();
}

  // Header row
  sheet.getRange(1, 1, 1, numCols)
    .setValues([headers])
    .setFontWeight("bold")
    .setFontSize(11)
    .setBackground("#1e293b")
    .setFontColor("#ffffff")
    .setHorizontalAlignment("center");
  sheet.setFrozenRows(1);

  var totalAmount = 0;
  var rows = items.map(function (item, idx) {
    var amt = Math.round(Number(item.amount || 0));
    totalAmount += amt;
    var values = {
      index: idx + 1,
      receiver_name: item.receiver_name || "",
      bank_number: item.account_number ? "'" + String(item.account_number) : "",
      mapped_bank_name: item.mapped_bank_name || item.mbb_bank_name || item.vib_bank_name || item.bank_name || "",
      amount: amt,
      note: item.memo || ""
    };
    if (profileColumns.length > 0) {
      return profileColumns.map(function (column) { return values[column.field] || ""; });
    }

    return [
      idx + 1,
      item.cluster_name || "",
      item.source_bank_name || "",
      item.card_name || "",
      item.account_number ? "'" + String(item.account_number) : "",
      item.bank_name || "",
      amt,
      item.memo || "",
      String(item.status || "PENDING").toUpperCase(),
      item.txn_uuid || ""
    ];
  });

  if (rows.length > 0) {
    sheet.getRange(dataStartRow, 1, rows.length, numCols).setValues(rows).setFontSize(11);
    sheet.getRange(dataStartRow, 1, rows.length, numCols)
      .setBorder(true, true, true, true, true, true, "#cbd5e1", SpreadsheetApp.BorderStyle.SOLID);
    sheet.getRange(dataStartRow, 1, rows.length, 1).setHorizontalAlignment("center");
    var bankAmountCol = profileColumns.findIndex(function (column) { return column.field === "amount"; }) + 1;
    if (!bankAmountCol) bankAmountCol = 7;
    sheet.getRange(dataStartRow, bankAmountCol, rows.length, 1).setNumberFormat("#,##0").setHorizontalAlignment("right");
    if (profileColumns.length === 0) {
      sheet.getRange(dataStartRow, 9, rows.length, 1).setHorizontalAlignment("center").setFontWeight("bold");
    }
  }

  // Summary total row
  var summaryRow = dataStartRow + rows.length;
  var amountCol = profileColumns.findIndex(function (column) { return column.field === "amount"; }) + 1;
  if (!amountCol) amountCol = 7;
  var amountLetter = String.fromCharCode(64 + amountCol);
  var sumFormula = rows.length > 0 ? ("=SUM(" + amountLetter + (dataStartRow + 1) + ":" + amountLetter + (dataStartRow + rows.length) + ")") : "=0";
  var summaryValues = Array(numCols).fill("");
  summaryValues[0] = "";
  summaryValues[1] = "TỔNG CỘNG (" + cycleMonth + ")";
  summaryValues[Math.min(3, numCols - 1)] = rows.length + " lệnh";
  summaryValues[amountCol - 1] = sumFormula;
  sheet.getRange(summaryRow, 1, 1, numCols)
    .setValues([summaryValues])
    .setFontWeight("bold")
    .setFontSize(11)
    .setBackground("#f1f5f9")
    .setBorder(true, true, true, true, false, false, "#334155", SpreadsheetApp.BorderStyle.SOLID);
  sheet.getRange(summaryRow, amountCol).setNumberFormat("#,##0").setHorizontalAlignment("right");

  if (profileColumns.length === 0) {
    var dataRange = sheet.getRange(dataStartRow, 1, Math.max(rows.length, 1), numCols);
    var cfRules = [
      SpreadsheetApp.newConditionalFormatRule()
        .whenFormulaSatisfied('=$I' + dataStartRow + '="PAID"').setBackground("#dcfce7").setRanges([dataRange]).build(),
      SpreadsheetApp.newConditionalFormatRule()
        .whenFormulaSatisfied('=$I' + dataStartRow + '="FUNDED"').setBackground("#dbeafe").setRanges([dataRange]).build(),
      SpreadsheetApp.newConditionalFormatRule()
        .whenFormulaSatisfied('=$I' + dataStartRow + '="PENDING"').setBackground("#fef9c3").setRanges([dataRange]).build(),
      SpreadsheetApp.newConditionalFormatRule()
        .whenFormulaSatisfied('=$I' + dataStartRow + '="SKIPPED"').setBackground("#f3f4f6").setRanges([dataRange]).build()
    ];
    sheet.setConditionalFormatRules(cfRules);
  }

  var widths = profileColumns.length > 0
    ? profileColumns.map(function (column) { return column.field === "note" ? 260 : (column.field === "amount" ? 130 : 170); })
    : [48, 170, 120, 170, 150, 140, 130, 240, 95, 260];
  for (var c = 0; c < widths.length; c++) {
    sheet.setColumnWidth(c + 1, widths[c]);
  }

  return ContentService.createTextOutput(JSON.stringify({
    success: true,
    status: "ok",
    action: "batch_sync",
    tab: tabName,
    cycle_month: cycleMonth,
    count: rows.length,
    total_amount: totalAmount
  })).setMimeType(ContentService.MimeType.JSON);
}

function handleBankTemplateBatchSync(ss, record, items, profile, columns) {
  var sheetName = String(profile.sheet_name || "").trim();
  if (!sheetName) throw new Error("Missing batch template sheet_name");
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error("Batch template sheet not found: " + sheetName);
  var startRow = Number(profile.data_start_row || 0);
  if (!Number.isInteger(startRow) || startRow < 2 || startRow > sheet.getMaxRows()) throw new Error("Invalid batch template data_start_row");

  var sheetColumns = columns;
  if (profile && profile.sheet_columns_json) {
    var parsedSheetColumns = Array.isArray(profile.sheet_columns_json)
      ? profile.sheet_columns_json
      : JSON.parse(String(profile.sheet_columns_json));
    if (Array.isArray(parsedSheetColumns) && parsedSheetColumns.length) sheetColumns = parsedSheetColumns;
  }
  var usedColumns = Object.create(null);
  var usedFields = Object.create(null);
  var visibleWidth = sheetColumns.reduce(function (max, column, index) {
    if (!column || !column.field || (column.col && !/^[A-Za-z]+$/.test(String(column.col).trim()))) {
      throw new Error("BATCH_SHEET_INVALID_PROFILE");
    }
    var number = sheetColumnNumber(column, index + 1);
    if (usedColumns[number] || (column.field !== "spacer" && usedFields[column.field])) {
      throw new Error("BATCH_SHEET_INVALID_PROFILE");
    }
    usedColumns[number] = true;
    usedFields[column.field] = true;
    return Math.max(max, number);
  }, 1);
  var metaStartCol = visibleWidth + 2;
  if (profile && profile.sheet_name === "Danh sách chuyển tiền" && visibleWidth < 6) metaStartCol = 8; // VIB: keep F formula untouched when F is omitted from profile; metadata starts at H
  var metaFields = ["cycle_id", "cluster_key", "cycle_month", "card_account_id", "item_id", "row_key"];
  var rowCount = sheet.getMaxRows() - startRow + 1;
  var scanWidth = Math.max(sheet.getLastColumn(), metaStartCol + metaFields.length - 1);
  if (scanWidth > sheet.getMaxColumns()) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), scanWidth - sheet.getMaxColumns());
  }
  var scanRange = sheet.getRange(startRow, 1, rowCount, scanWidth);
  var displayValues = scanRange.getDisplayValues();
  var formulas = scanRange.getFormulas();
  var bankNumberCol = sheetFieldColumn(sheetColumns, "bank_number");
  var noteCol = sheetFieldColumn(sheetColumns, "note");
  var indexCol = sheetFieldColumn(sheetColumns, "index");
  var amountCol = sheetFieldColumn(sheetColumns, "amount");
  if (!bankNumberCol || !noteCol || !amountCol) throw new Error("Batch template lacks bank_number/note/amount columns");
  // Content columns decide whether a row is a real transfer. Template prefill
  // (STT/index, BANKID/spacer, mapped bank name) must not count as data:
  // vpbank.xlsx ships A2:A201 = 1..200 and BANKID 0, so counting them would
  // append the first real payment at row 202 instead of row 2.
  var dataColumns = ["bank_number", "receiver_name", "amount", "note"].map(function (field) {
    return sheetFieldColumn(sheetColumns, field);
  }).filter(function (column) { return column > 0; });
  if (!dataColumns.length) throw new Error("BATCH_SHEET_INVALID_PROFILE");
  var placeholderColumns = Object.create(null);
  sheetColumns.forEach(function (column, index) {
    if (column.field === "index" || column.field === "spacer"
        || column.field === "mapped_bank_name" || column.field === "bank_id") {
      placeholderColumns[sheetColumnNumber(column, index + 1)] = true;
    }
  });
  var rows = [];
  var keyedRowNumbers = Object.create(null);
  var placeholderRows = [];
  var ghostRows = [];
  var writtenRows = Object.create(null);
  var lastUsedRow = startRow - 1;
  var byKey = Object.create(null);
  var legacyRows = Object.create(null);
  var keyedLegacy = Object.create(null);
  var bankCode = String((record && (record.export_bank || (profile && profile.bank) || "")) || "").toUpperCase();
  var isVPB = bankCode === "VPB" || String(profile.sheet_name || "").trim() === "Batch";
  for (var r = 0; r < displayValues.length; r++) {
    var metadata = displayValues[r].slice(metaStartCol - 1, metaStartCol - 1 + metaFields.length);
    var hasData = dataColumns.some(function (column) { return String(displayValues[r][column - 1] || "").trim() !== ""; });
    if (!hasData) {
      var occupied = displayValues[r].some(function (value) { return String(value) !== ""; })
        || formulas[r].some(function (value) { return value !== ""; });
      var rowHasNonPlaceholderFormula = formulas[r].some(function (value, columnIndex) {
        if (value === "") return false;
        return !(isVPB && placeholderColumns[columnIndex + 1] === true);
      });
      var placeholderOnly = occupied && !rowHasNonPlaceholderFormula && displayValues[r].every(function (value, columnIndex) {
        if (String(value) === "") return true;
        var columnNumber = columnIndex + 1;
        if (columnNumber >= metaStartCol && columnNumber < metaStartCol + metaFields.length) return false;
        return placeholderColumns[columnNumber] === true;
      });
      var metaPresent = metadata.some(function (value) { return String(value) !== ""; });
      // v37: on prune (VIB/MBB only) any no-data row is an orphan/draft ghost —
      // leftover STT/bank-name or stale cycle:card metadata with no transfer.
      // Delete it so real rows shift up; never treat it as prefill (that's VPB).
      if (record.prune_only && !isVPB) {
        if (metaPresent || (occupied && placeholderOnly)) { ghostRows.push(startRow + r); continue; }
        if (!occupied && !rowHasNonPlaceholderFormula) continue;   // fully blank row: not a ghost
        lastUsedRow = startRow + r;                    // occupied real content, leave for now
        continue;
      }
      if (metaPresent) throw new Error("BATCH_SHEET_INVALID_METADATA at row " + (startRow + r));
      if (placeholderOnly) placeholderRows.push(startRow + r);
      else if (occupied) lastUsedRow = startRow + r;
      continue;
    }
    lastUsedRow = startRow + r;
    var legacyKey = bankBatchKey(displayValues[r][bankNumberCol - 1], displayValues[r][noteCol - 1]);
    var cycleId = String(metadata[0] || "").trim();
    var cardId = String(metadata[3] || "").trim();
    var storedKey = String(metadata[5] || "").trim();
    var legacyShiftedMeta = false;
    var metaValid = Boolean(cycleId && cardId && storedKey === cycleId + ":" + cardId);
    // Legacy VIB rows written before F was included in visibleWidth have valid 6-column
    // metadata starting at metaStartCol - 1 (G..L instead of H..M). Accept and normalize them.
    if (!metaValid && metaStartCol - 1 > visibleWidth) {
      var shiftedMeta = displayValues[r].slice(metaStartCol - 2, metaStartCol - 2 + metaFields.length);
      var sCycleId = String(shiftedMeta[0] || "").trim();
      var sCardId = String(shiftedMeta[3] || "").trim();
      var sStoredKey = String(shiftedMeta[5] || "").trim();
      if (sCycleId && sCardId && sStoredKey === sCycleId + ":" + sCardId) {
        metadata = shiftedMeta;
        cycleId = sCycleId;
        cardId = sCardId;
        storedKey = sStoredKey;
        metaValid = true;
        legacyShiftedMeta = true;
      }
    }
    // Skip strict validation if ALL metadata fields are empty/whitespace-only
    // (template prefill rows from initial sheet creation)
    if ((cycleId || cardId || storedKey) && !metaValid) {
      throw new Error("BATCH_SHEET_INVALID_METADATA at row " + (startRow + r));
    }
    // Template prefill rows: has visible data (hasData=true) but no metadata
    // (storedKey, cycleId, cardId all empty). These are sample/template rows
    // left from initial sheet creation; delete for VIB/MBB so real rows shift up.
    if (hasData && !storedKey && !cycleId && !cardId && !isVPB) {
      ghostRows.push(startRow + r);
      continue;
    }
    var row = {
      row: startRow + r,
      key: storedKey,
      cycleId: cycleId,
      clusterKey: String(metadata[1] || "").trim(),
      cycleMonth: String(metadata[2] || "").trim(),
      cardId: cardId,
      itemId: String(metadata[4] || "").trim(),
      legacyShiftedMeta: legacyShiftedMeta,
      amount: String(displayValues[r][amountCol - 1] || "").trim(),
      signature: JSON.stringify([displayValues[r], formulas[r]])
    };
    rows.push(row);
    if (storedKey) {
      if (byKey[storedKey]) throw new Error("BATCH_SHEET_DUPLICATE_KEY at row " + row.row);
      byKey[storedKey] = row;
      keyedRowNumbers[row.row] = true;
      if (legacyKey) keyedLegacy[legacyKey] = true;
    } else if (legacyKey) {
      (legacyRows[legacyKey] = legacyRows[legacyKey] || []).push(row);
    }
  }
  var requestedKeys = Object.create(null);
  var seenKeys = Object.create(null);
  var legacyClaims = Object.create(null);
  var upserts = [];
  var removals = [];
  if (record.prune_only && (items.length || record.replace_scope)) {
    throw new Error("BATCH_SHEET_INVALID_PRUNE_SCOPE");
  }
  function prepare(item, remove) {
    var cycle = String(item.cycle_id || "").trim();
    var card = String(item.card_account_id || "").trim();
    var key = cycle && card ? cycle + ":" + card : "";
    if ((cycle || card || item.row_key) && (!key || (item.row_key && String(item.row_key) !== key))) {
      throw new Error("BATCH_SHEET_INVALID_KEY: missing cycle_id/card_account_id or mismatched row_key");
    }
    if (!remove && !key) throw new Error("BATCH_SHEET_INVALID_KEY: missing cycle_id/card_account_id");
    if (key && seenKeys[key]) throw new Error("BATCH_SHEET_DUPLICATE_REQUEST_KEY");
    if (key) seenKeys[key] = true;
    if (record.prune_only) {
      if (!remove || !key) throw new Error("BATCH_SHEET_INVALID_KEY: missing cycle_id/card_account_id");
      var keyedTarget = byKey[key];
      if (keyedTarget && ((item.cluster_key && String(item.cluster_key) !== keyedTarget.clusterKey)
          || (item.cycle_month && String(item.cycle_month) !== keyedTarget.cycleMonth))) {
        throw new Error("BATCH_SHEET_PRUNE_SCOPE_MISMATCH");
      }
      if (keyedTarget) {
        removals.push(keyedTarget.row);
        return;
      }
      var legacy = bankBatchKey(item.account_number, item.memo);
      var candidates = legacy ? (legacyRows[legacy] || []).filter(function (row) {
        return normalizeBatchAmount(row.amount) === normalizeBatchAmount(item.amount);
      }) : [];
      if (candidates.length > 1) throw new Error("BATCH_SHEET_LEGACY_CONFLICT");
      if (candidates.length === 1) removals.push(candidates[0].row);
      return;
    }
    var legacy = bankBatchKey(item.account_number, item.memo);
    var candidates = legacy ? (legacyRows[legacy] || []) : [];
    if (candidates.length > 1 || (candidates.length && (legacyClaims[legacy] || keyedLegacy[legacy]))) {
      throw new Error("BATCH_SHEET_LEGACY_CONFLICT");
    }
    if (candidates.length) legacyClaims[legacy] = true;
    var target = key && byKey[key];
    if (target && candidates.length) throw new Error("BATCH_SHEET_LEGACY_CONFLICT");
    target = target || candidates[0] || null;
    if (remove) {
      if (target) removals.push(target.row);
    } else {
      requestedKeys[key] = true;
      upserts.push({ item: item, key: key, target: target });
    }
  }
  items.forEach(function (item) {
    var amount = Number(item.amount);
    if (!isFinite(amount)) throw new Error("BATCH_SHEET_INVALID_AMOUNT");
    var skipped = String(item.item_status || item.status || "").toLowerCase() === "skipped";
    prepare(item, amount <= 0 || Math.round(amount) <= 0 || skipped);
  });
  (record.remove_records || []).forEach(function (item) { prepare(item, true); });
  rows.forEach(function (row) {
    var scope = record.replace_scope;
    if (!scope || !row.key || !row.cycleMonth || !scope.cycle_month) return;
    if (String(scope.cycle_month) !== row.cycleMonth) return;
    if (scope.cycle_id && String(scope.cycle_id) !== row.cycleId) return;
    if (scope.cluster_key && String(scope.cluster_key) !== row.clusterKey) return;
    if (!requestedKeys[row.key]) removals.push(row.row);
  });
  var removeRows = removals.filter(function (row, index) { return removals.indexOf(row) === index; })
    .sort(function (a, b) { return b - a; });
  if (record.prune_only && !isVPB) {
    // v37: include orphan/draft ghost rows (no data, leftover metadata/placeholders)
    // in the prune removal set so the preview shows them and confirm deletes them
    // with a real row shift. VPB keeps preserve-in-place (template prefills).
    ghostRows.forEach(function (rowNumber) {
      if (removeRows.indexOf(rowNumber) < 0) removeRows.push(rowNumber);
    });
    removeRows = removeRows.filter(function (row, index) { return removeRows.indexOf(row) === index; })
      .sort(function (a, b) { return b - a; });
  }
  if (record.prune_only) {
    var before = rows.filter(function (row) { return removeRows.indexOf(row.row) >= 0; });
    ghostRows.forEach(function (rowNumber) {
      if (removeRows.indexOf(rowNumber) >= 0 && before.every(function (row) { return row.row !== rowNumber; })) {
        before.push({ row: rowNumber, key: "", ghost: true, amount: "", cycleId: "", clusterKey: "", cycleMonth: "", signature: "" });
      }
    });
    before.sort(function (a, b) { return b.row - a.row; });
    before.forEach(function (row) {
      if (row.ghost) return;   // v37: orphan ghost — entire row is deleted, managed content only
      var index = row.row - startRow;
      for (var column = 1; column <= scanWidth; column++) {
        var metadataColumn = column >= metaStartCol && column < metaStartCol + metaFields.length;
        var preservedTemplateFormula = isVPB && placeholderColumns[column] && formulas[index][column - 1];
        if ((formulas[index][column - 1] && !preservedTemplateFormula) || (!usedColumns[column] && !metadataColumn && String(displayValues[index][column - 1]) !== "")) {
          throw new Error("BATCH_SHEET_PRUNE_UNMANAGED_CONTENT");
        }
      }
    });
    if (record.preview_only) {
      return ContentService.createTextOutput(JSON.stringify({
        success: true, status: "preview", action: "batch_prune", tab: sheetName,
        before: before, after_preview: { removed_count: before.length, remaining_count: rows.length - before.filter(function (row) { return !row.ghost; }).length }
      })).setMimeType(ContentService.MimeType.JSON);
    }
    if (!Array.isArray(record.expected_before) || JSON.stringify(record.expected_before) !== JSON.stringify(before)) {
      throw new Error("BATCH_SHEET_STALE_PREVIEW");
    }
    // v35: also verify the Worker's signed `before_hash` (canonical-JSON
    // SHA-256) when present. This binds the delete to the exact preview the
    // reviewer approved, independent of JSON key ordering during transport.
    if (record.expected_before_hash && String(record.expected_before_hash) !== batchBeforeHash(before)) {
      throw new Error("BATCH_SHEET_STALE_PREVIEW");
    }
    if (!before.length) {
      return ContentService.createTextOutput(JSON.stringify({
        success: true, status: "ok", action: "batch_sync", tab: sheetName,
        count: 0, removed: 0, remaining_count: rows.length, appended: 0, updated: 0, shifted: 0
      })).setMimeType(ContentService.MimeType.JSON);
    }
  }
  var appendCount = upserts.filter(function (entry) { return !entry.target; }).length;
  var extraRows = Math.max(0, lastUsedRow + appendCount - sheet.getMaxRows());
  if (extraRows) sheet.insertRowsAfter(sheet.getMaxRows(), extraRows);
  var shifted = 0;
  // v37: preserve-in-place ONLY for VPB, whose template ships prefilled
  // BANKID=0/spacer rows (A2:A201 index + BANKID 0) that must stay so the next
  // append lands on the same row. VIB/MBB/any other bank must DELETE the pruned
  // row so no stale STT/bank-name/gap is left and real rows shift up.
  // Deriving this from `placeholderRows.length` was the v35 bug: a partially
  // cleared VIB row (index@A + mapped_bank_name@F — both placeholder columns)
  // was misclassified as a template prefill, so the prune cleared B:E in place
  // and left the row + bank name behind instead of deleting it (fixed v36).
  // v37 additionally deletes no-data orphan rows (ghosts) on prune so leftover
  // STT/bank-name + stale metadata rows disappear and real rows shift up.
  // Delete pruned rows for ALL banks (MBB, VIB, VPB) so surviving rows shift up
  // cleanly with no blank gap. On VPB, Google Sheets automatically shifts
  // row-relative VLOOKUP formulas in the BANKID column when deleting a row.
  var preserveTemplateRows = false;
  // v37: identify template prefill/orphan rows — rows with data in data columns
  // (bank_number, receiver_name, amount, note) but no storedKey (no DB row_key
  // in metadata H-N). These are leftover from the bank template's sample rows
  // (Nguyễn Văn A/B, "314 - NH Quốc tế VIB", "203 - Vietcombank") and must be
  // deleted so real rows shift up. VPB is excluded (preserve-in-place for
  // template prefill rows).
  if (!isVPB && !record.prune_only) {
    // Build set of receiver_names from items being synced, so we can distinguish
    // template prefill rows from real transactions. Real synced rows would have
    // their receiver_name in this set; template samples would not.
    var syncedReceivers = {};
    if (items && items.length > 0) {
      items.forEach(function (item) {
        var rname = String(item.receiver_name || "").trim();
        if (rname) syncedReceivers[rname] = true;
      });
    }
    for (var r = 0; r < displayValues.length; r++) {
      var rowNum = startRow + r;
      if (removeRows.indexOf(rowNum) >= 0) continue; // already marked
      if (keyedRowNumbers[rowNum]) continue; // valid keyed transaction (including legacy-shifted metadata)
      var hasData = dataColumns.some(function (column) {
        return String(displayValues[r][column - 1] || "").trim() !== "";
      });
      if (hasData) {
        // If the row's receiver_name matches a synced item, it's a real
        // transaction — keep it (don't mark for deletion).
        var rowReceiver = String(displayValues[r][dataColumns[1] - 1] || "").trim(); // receiver_name column
        if (syncedReceivers[rowReceiver]) continue; // real transaction — skip deletion
        // This is a template prefill orphan — mark for deletion
        // so it gets deleted and real rows shift up.
        if (removeRows.indexOf(rowNum) < 0) removeRows.push(rowNum);
      }
    }
    removeRows = removeRows.filter(function (row, index) { return removeRows.indexOf(row) === index; })
      .sort(function (a, b) { return b - a; });
  }
  if (!preserveTemplateRows) {
    removeRows.forEach(function (rowNumber) {
      sheet.deleteRow(rowNumber);
      shifted += Math.max(0, lastUsedRow - rowNumber);
      lastUsedRow--;
    });
  }
  // Normalize any surviving row whose metadata was shifted 1 column left (G..L -> H..M)
  // so subsequent syncs/prunes see canonical metadata columns.
  rows.forEach(function (row) {
    if (!row.legacyShiftedMeta || removeRows.indexOf(row.row) >= 0) return;
    var shiftedRow = row.row - removeRows.filter(function (removed) { return removed < row.row; }).length;
    sheet.getRange(shiftedRow, metaStartCol - 1, 1, 1).setValue("");
    sheet.getRange(shiftedRow, metaStartCol, 1, metaFields.length).setValues([[
      row.cycleId || "",
      row.clusterKey || "",
      row.cycleMonth || "",
      row.cardId || "",
      row.itemId || "",
      row.key || ""
    ]]);
  });

  var totalAmount = 0;
  var appended = 0;
  var updated = 0;
  var indexRows = rows.filter(function (row) { return removeRows.indexOf(row.row) < 0; })
    .map(function (row) { return row.row - removeRows.filter(function (removed) { return removed < row.row; }).length; });
  upserts.forEach(function (entry) {
    var item = entry.item;
    var amount = Math.round(Number(item.amount));
    totalAmount += amount;
    var key = entry.key;
    var targetRow = entry.target && entry.target.row - removeRows.filter(function (row) { return row < entry.target.row; }).length;
    if (!targetRow) {
      targetRow = ++lastUsedRow;
      indexRows.push(targetRow);
      appended++;
    } else {
      updated++;
    }
    var values = {
      index: targetRow - startRow + 1,
      spacer: "",
      receiver_name: item.receiver_name || "",
      bank_number: item.account_number ? String(item.account_number) : "",
      mapped_bank_name: item.mapped_bank_name || "",
      bank_id: item.bank_id === 0 ? 0 : (item.bank_id || ""),
      amount: amount,
      note: item.memo || ""
    };
    var visibleRow = Array(visibleWidth).fill("");
    var existingRowFormulas = (targetRow >= startRow && targetRow - startRow < formulas.length) ? formulas[targetRow - startRow] : [];
    sheetColumns.forEach(function (column, index) {
      var colNum = sheetColumnNumber(column, index + 1);
      if (isVPB && column.field === "bank_id" && existingRowFormulas[colNum - 1]) {
        visibleRow[colNum - 1] = existingRowFormulas[colNum - 1];
      } else {
        visibleRow[colNum - 1] = values[column.field] || "";
      }
    });
    sheet.getRange(targetRow, bankNumberCol, 1, 1).setNumberFormat("@");
    sheet.getRange(targetRow, 1, 1, visibleWidth).setValues([visibleRow]);
    var metaRow = [item.cycle_id || "", item.cluster_key || "", item.cycle_month || record.cycle_month || "", item.card_account_id || "", item.item_id || "", key];
    sheet.getRange(targetRow, metaStartCol, 1, metaFields.length).setValues([metaRow]);
    writtenRows[targetRow] = true;
  });
  if (indexCol) {
    indexRows.forEach(function (rowToIndex) {
      sheet.getRange(rowToIndex, indexCol, 1, 1).setValue(rowToIndex - startRow + 1);
    });
  }
  // For bank sheets that pre-fill spacer/bank_id columns (e.g. VPB template rows
  // 2-201 ship with BANKID=0), do not delete the whole row on prune: keep the
  // placeholder/spacer cell so the next append lands at the same row instead of
  // sliding past prefilled rows. Clear real transfer fields + metadata only.
  if (record.prune_only && preserveTemplateRows && removeRows.length) {
    var pruneClearCols = sheetColumns.map(function (column, index) {
      return { n: sheetColumnNumber(column, index + 1), field: column.field };
    }).filter(function (c) { return c.field !== "index" && c.field !== "spacer" && c.field !== "bank_id"; })
      .map(function (c) { return c.n; });
    removeRows.slice().sort(function (a,b){return a-b;}).forEach(function (rowNumber) {
      pruneClearCols.forEach(function (colN) { sheet.getRange(rowNumber, colN, 1, 1).clearContent(); });
      sheet.getRange(rowNumber, metaStartCol, 1, metaFields.length).clearContent();
    });
  }
  var clearedPlaceholders = 0;
  if (!record.prune_only && upserts.length && placeholderRows.length) {
    var clearRows = placeholderRows.filter(function (rowNumber) {
      if (writtenRows[rowNumber]) return false;
      // Preserve VPB template rows that carry BANKID VLOOKUP formulas
      var idx = rowNumber - startRow;
      if (isVPB && idx >= 0 && idx < formulas.length && formulas[idx].some(function (f) { return f !== ""; })) return false;
      return true;
    });
    var runStart = 0;
    var runEnd = 0;
    var flushRun = function () {
      if (!runStart) return;
      sheet.getRange(runStart, 1, runEnd - runStart + 1, visibleWidth).clearContent();
      clearedPlaceholders += runEnd - runStart + 1;
      runStart = 0;
      runEnd = 0;
    };
    for (var q = 0; q < clearRows.length; q++) {
      if (!runStart) { runStart = clearRows[q]; runEnd = clearRows[q]; continue; }
      if (clearRows[q] === runEnd + 1) { runEnd = clearRows[q]; continue; }
      flushRun();
      runStart = clearRows[q];
      runEnd = clearRows[q];
    }
    flushRun();
  }
  sheet.hideColumns(metaStartCol, metaFields.length);
  return ContentService.createTextOutput(JSON.stringify({
    success: true,
    status: "ok",
    action: "batch_sync",
    tab: sheetName,
    cycle_month: String(record.cycle_month || record.cycle_tag || ""),
    count: upserts.length,
    removed: removeRows.length,
    remaining_count: record.prune_only ? rows.length - removeRows.length : undefined,
    appended: appended,
    updated: updated,
    shifted: shifted,
    placeholders_cleared: clearedPlaceholders,
    idempotency_key: record.idempotency_key || "",
    total_amount: totalAmount
  })).setMimeType(ContentService.MimeType.JSON);
}

function bankBatchKey(accountNumber, note) {
  var account = String(accountNumber || "").replace(/^'/, "").trim();
  var memo = String(note || "").trim();
  return account && memo ? account + "|" + memo : "";
}

/**
 * Canonical JSON + SHA-256 hex for prune confirmation (v35).
 * Must mirror the Worker exactly: `stableStringify` (sorted object keys,
 * array order preserved, `undefined` -> "null") from
 * `bridges/cloudflare-worker/src/core/canonical_json.mjs`, then SHA-256 hex
 * of the UTF-8 bytes. The Worker signs `before_hash` into the v2 review
 * token and sends it as `expected_before_hash`; GAS recomputes it from the
 * freshly-read `before` rows and refuses to delete on any mismatch
 * (`BATCH_SHEET_STALE_PREVIEW`), independent of the raw snapshot compare.
 */
function batchStableStringify(value) {
  if (Array.isArray(value)) {
    return "[" + value.map(batchStableStringify).join(",") + "]";
  }
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(function (key) {
      return JSON.stringify(key) + ":" + batchStableStringify(value[key]);
    }).join(",") + "}";
  }
  return JSON.stringify(value === undefined ? null : value);
}

function batchSha256Hex(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return bytes.map(function (b) {
    var hex = (b < 0 ? b + 256 : b).toString(16);
    return hex.length === 1 ? "0" + hex : hex;
  }).join("");
}

function batchBeforeHash(before) {
  return batchSha256Hex(batchStableStringify(before === undefined ? null : before));
}

function normalizeBatchAmount(value) {
  return String(value || "").replace(/[\s,.]/g, "").replace(/^'/, "").trim();
}

function sheetColumnNumber(column, fallback) {
  var letters = String(column.col || "").trim().toUpperCase();
  if (!letters) return fallback || 1;
  var number = 0;
  for (var i = 0; i < letters.length; i++) {
    number = number * 26 + (letters.charCodeAt(i) - 64);
  }
  return number;
}

function sheetFieldColumn(columns, field) {
  var column = columns.find(function (entry) { return entry.field === field; });
  return column ? sheetColumnNumber(column, columns.indexOf(column) + 1) : 0;
}

/**
 * Bulk Payment / Auto-Pay Batch Sheet Sync entry handler (domain: BATCH_SYNC).
 *
 * Domain split (v35): Person Debt Sheet Sync (FULL_SYNC/FULL_SYNC_YEAR/
 * INSERT/UPDATE/DELETE/settings) lives in `handleSheetRequest` below, while
 * every Bulk Payment flow (`BATCH_SYNC` on `eMB_BulkPayment`, incl. prune
 * preview/confirm) is routed here into `handleBatchSync`. The two domains
 * share ONLY low-level helpers (script lock, Flow Log append); their business
 * logic is fully separate so a change to one flow cannot break the other.
 * Read-only prune previews never write Flow Logs (see `readOnlyPreview`).
 */
function handleBatchSheetRequest(e) {
  var lock = LockService.getScriptLock();
  var readOnlyPreview = false;
  if (!lock.tryLock(30000)) {
    return ContentService.createTextOutput(JSON.stringify({ error: "Server busy" })).setMimeType(ContentService.MimeType.JSON);
  }
  try {
    var payload = JSON.parse(e.postData.contents);
    var record = payload.record;
    readOnlyPreview = record && record.prune_only === true && record.preview_only === true;
    var logRows = record && record.records ? record.records.length : 0;
    if (!readOnlyPreview) appendFlowLog('db_sync', 'ok', 'BATCH_SYNC sync rows=' + logRows);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    return handleBatchSync(ss, record || {});
  } catch (err) {
    if (!readOnlyPreview) appendFlowLog('db_sync', 'fail', String(err && err.message ? err.message : err).slice(0, 400));
    return ContentService.createTextOutput(JSON.stringify({ error: err.message })).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Person Debt Sheet Sync handler (domain: FULL_SYNC / FULL_SYNC_YEAR /
 * INSERT / UPDATE / DELETE / person settings). Bulk Payment actions
 * (`BATCH_SYNC`) are delegated to `handleBatchSheetRequest` above and never
 * reach the person-debt logic below.
 *
 * Shared handler for both GET/POST — Sprint 35.2 refactor
 * (doPost delegates here so GET can use health check while POST runs full sync)
 */
function handleSheetRequest(e) {
  var lock = LockService.getScriptLock();
  var readOnlyPreview = false;
  if (!lock.tryLock(30000)) {
    return ContentService.createTextOutput(JSON.stringify({ error: "Server busy" })).setMimeType(ContentService.MimeType.JSON);
  }
  try {
    var payload = JSON.parse(e.postData.contents);

    var action = payload.type;
    var record = payload.record;
    readOnlyPreview = action === "BATCH_SYNC" && record && record.prune_only === true && record.preview_only === true;

    if (action !== "FULL_SYNC" && action !== "FULL_SYNC_YEAR" && action !== "BATCH_SYNC" && (!record || !record.id)) {
      throw new Error("Invalid record data: " + JSON.stringify(payload));
    }

    // v25: log every app-driven sheet op (previously only menu actions were
    // visible, so app Sync attempts looked like "nothing happened").
    var logRows = record && record.records ? record.records.length : (record && record.id ? 1 : 0);
    if (!readOnlyPreview) appendFlowLog('db_sync', 'ok', String(action || '?') + ' sync rows=' + logRows);

    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // 0a. Sprint 7C: Batch Excel / Auto-Pay Projection Sync — Bulk Payment
    // domain. Routed to its own handler (v35 domain split); lock/log policy
    // for BATCH_SYNC lives in handleBatchSheetRequest, not here.
    if (action === "BATCH_SYNC") {
      return handleBatchSheetRequest(e);
    }

    // 0. Person settings update (FULL_SYNC without records) → apply bank/QR toggles to ALL cycle tabs + year tabs
    if (action === "FULL_SYNC" && !record.records && record.sheet_show_bank_account !== undefined) {
      var allSheets = ss.getSheets();
      for (var i = 0; i < allSheets.length; i++) {
        var s = allSheets[i];
        var name = s.getName();
        if (name.match(/\d{4}-\d{2}/) || name.match(/^\d{4}$/) || name === "Default") {
          applyBankInfoDisplay(s, record);
        }
      }
      return ContentService.createTextOutput(JSON.stringify({ success: true, action: "person_settings_updated" })).setMimeType(ContentService.MimeType.JSON);
    }

    // 1. TIM HOAC TAO TAB THEO target_sheet_tab / target_tab / cycle_tag (hỗ trợ sheet_mode === "year")
    var rawTab = record.target_sheet_tab || record.target_tab || record.cycle_tag || "Default";
    if (String(record.sheet_mode || "").toLowerCase() === "year") {
      var yearMatch = String(rawTab).match(/^(\d{4})(?:-\d{2})?$/);
      if (yearMatch) rawTab = yearMatch[1];
    }
    var tabName = rawTab;
    var sheet = ss.getSheetByName(tabName);

    if (!sheet) {
      sheet = ss.insertSheet(tabName);
    }

    // 2. LUON dam bao header + format (không skip)
    ensureSetup(sheet);

    // 2b. BANK INFO + QR IMAGE — respect display toggles (sheet_show_bank_account / sheet_show_qr_image)
    applyBankInfoDisplay(sheet, record);

    // 3. TIM ROW THEO ID
    var rowIndex = findRowById(sheet, record.id);

    // 4. DELETE — use sheet.deleteRow() to truly remove the row, save/restore summary M:O
    if (action === "DELETE" || record.status === "void") {
      if (rowIndex > -1) {
        // Save M1:N5 (labels) before delete — O2:O5 will be re-set as formulas
        var summaryLabels = sheet.getRange("M1:N5").getValues();
        var bankInfoM6 = sheet.getRange("M6").getFormula() || sheet.getRange("M6").getValue();
        var qrFormula = sheet.getRange("M7").getFormula();

        // True row deletion — no ghost rows, no ARRAYFORMULA artifacts
        sheet.deleteRow(rowIndex);

        // Restore labels (M1:N5 only, O2:O5 are formulas)
        sheet.getRange("M1:N5").setValues(summaryLabels);
        // Restore M6 bank info (deleteRow shifts cell up if deleted row ≤ 6)
        if (bankInfoM6) {
          sheet.getRange("M6").setFormula(bankInfoM6);
        }

        // Re-apply O2:O5 formulas (getValues returns computed values, not formula strings)
        sheet.getRange("O1").setValue("Value");
        sheet.getRange("O2").setFormula('=SUMIFS(F:F;B:B;"In") * -1');
        sheet.getRange("O3").setFormula('=SUMIFS(F:F;B:B;"Out")');
        sheet.getRange("O4").setFormula("=SUM(I:I)");
        sheet.getRange("O5").setFormula("=SUM(J:J)");

        // Re-assert M7:O18 merged cell + IMAGE formula (M7 shifted if deleted row ≤ 7)
        if (qrFormula && qrFormula.indexOf("IMAGE") !== -1) {
          try { sheet.getRange("M7:O18").merge(); } catch(e) {}
          sheet.getRange("M7:O18").setVerticalAlignment("middle");
          sheet.getRange("M7:O18").setHorizontalAlignment("center");
          sheet.getRange("M7").setFormula(qrFormula);
        }

        // Re-sort after delete — [SMART SORT] theo SortKey (Q)
        sortDataRows(sheet);
        // Re-apply array formulas
        applyArrayFormulas(sheet);
      }
      return ContentService.createTextOutput(JSON.stringify({ success: true, action: "deleted" })).setMimeType(ContentService.MimeType.JSON);
    }

    // 4b. FULL_SYNC — clear and rewrite all data
    if (action === "FULL_SYNC" && record.records) {
      var syncedCount = syncSheetData(sheet, record.records);
      applyBankInfoDisplay(sheet, record);
      applyAllFormatting(sheet);
      applyArrayFormulas(sheet);
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        action: "full_sync",
        target_tab: tabName,
        count: syncedCount,
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 4c. FULL_SYNC_YEAR — sync all year transactions into a single year-named sheet
    if (action === "FULL_SYNC_YEAR") {
      fullSyncYear(record);
      return ContentService.createTextOutput(JSON.stringify({ success: true, action: "full_sync_year", year: record.year, count: (record.records || []).length })).setMimeType(ContentService.MimeType.JSON);
    }

    // 5. MAP DATA
    var type = "Out";
    if (record.type === "income" || record.type === "repayment" || record.type === "transfer_in" || record.type === "cashback") {
      type = "In";
    }

    var mainRow = [
      record.id,                    // A: ID
      type,                         // B: Type
      formatDate(record.occurred_at),           // C: Date (DD-MM)
      "",                           // D: Shop (ARRAYFORMULA)
      record.notes || "",           // E: Notes
      record.amount || 0,           // F: Amount
      record.cashback_share_percent || "",       // G: % Back (blank if 0)
      record.cashback_share_fixed || "",         // H: đ Back (blank if 0)
      "",                           // I: Σ Back (ARRAYFORMULA)
      "",                           // J: Final Price (ARRAYFORMULA)
      record.recon || ""            // K: Recon (2-way: written from DB)
    ];
    var srcVal = record.shop_source || "";        // Q: Src
    var sortKeyVal = parseSortKey(record.notes);  // R: [SMART SORT] SortKey

    // 6. INSERT or UPDATE
    if (rowIndex > -1) {
      // 2-way: DB recon overwrites K. Older senders without a recon field
      // preserve the existing value (backward compatible).
      if (record.recon !== undefined) {
        mainRow[10] = record.recon || "";
      } else {
        var existingRecon = sheet.getRange(rowIndex, 11).getValue();
        mainRow[10] = existingRecon === null || existingRecon === undefined ? "" : existingRecon;
      }
      writeMainRows(sheet, rowIndex, [mainRow]);
      sheet.getRange(rowIndex, COL_SRC, 1, 2).setValues([[srcVal, sortKeyVal]]);
    } else {
      var nextRow = getNextDataRow(sheet);
      writeMainRows(sheet, nextRow, [mainRow]);
      sheet.getRange(nextRow, COL_SRC, 1, 2).setValues([[srcVal, sortKeyVal]]);
    }

    // 7. ALWAYS re-apply formatting + formulas on affected rows
    applyAllFormatting(sheet);
    applyArrayFormulas(sheet);

    // 7b. Re-hide A (ID), Q (Src), R (SortKey); keep K/L/M visible
    try { sheet.hideColumns(1); } catch (e) {}
    try { sheet.hideColumns(COL_SRC); } catch (e) {}
    try { sheet.hideColumns(COL_SORTKEY); } catch (e) {}
    try { sheet.showColumns(11, 3); } catch (e) {}

    // 8. Sort by date (column C) then by [SMART SORT] numeric slot key (R)
    sortDataRows(sheet);

    return ContentService.createTextOutput(JSON.stringify({ success: true })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    if (!readOnlyPreview) appendFlowLog('db_sync', 'fail', String(err && err.message ? err.message : err).slice(0, 400));
    return ContentService.createTextOutput(JSON.stringify({ error: err.message })).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Format date: "2026-08-01T..." → "2026-08-01" (ISO date string so Google Sheets parses it as a real Date object) */
function formatDate(isoStr) {
  if (!isoStr) return "";
  var parts = isoStr.split("T")[0].split("-");
  if (parts.length === 3) {
    return parts[2] + "-" + parts[1];
  }
  return isoStr.split("T")[0];
}

/**
 * [SMART SORT] Parse số thứ tự từ notes để sort theo số thay vì text.
 * Xử lý cả tiếng Việt có dấu (Đơn) và không dấu (Don), và các format:
 *   "Đơn 1 - shopee"  -> 1
 *   "Don 15 tiktok"   -> 15   (viết thiếu dấu vẫn bắt được)
 *   "Đơn Avakid"      -> Infinity (xuống cuối, không có số)
 * Dùng cho cả FULL_SYNC (sort JS) và INSERT/UPDATE/DELETE (sort theo cột ẩn M).
 */
function parseSortKey(notes) {
  if (!notes) return 999999;

  // Strategy 1: normalize chuẩn (bỏ dấu) -> "Đơn" == "Don"
  var normalized = notes
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  var m = normalized.match(/\bdon\s*(\d+)/);
  if (m && m[1]) {
    return parseInt(m[1], 10);
  }

  // Strategy 2: fallback cho trường hợp notes bị corrupt (mojibake: "Đơn" -> "?n")
  // Bắt số đứng sau một từ kết thúc bằng 'n' (don/?n/đon đều kết thúc 'n'),
  // bỏ qua từ không có số ngay sau (vd "Đơn Avakid" -> Infinity).
  var m2 = notes.match(/\b\w*n\b[^\d]*(\d+)/);
  if (m2 && m2[1]) {
    return parseInt(m2[1], 10);
  }

  // Không có số (vd: Avakid, Tiền điện, 17 PM...) -> luôn xuống cuối
  return 999999;
}

// ---------------------------------------------------------------------------
// Data-block helpers (v17) — data spans two ranges: A..K (11) + Q:R (Src/SortKey)
// so we read/write/sort them together in JS (Sheets .sort() can't span ranges).
// ---------------------------------------------------------------------------

/** Read data rows into { main:[A..K], src, sortKey } objects. */
function readDataRows(sheet, numRows) {
  if (numRows < 1) return [];
  var main = sheet.getRange(2, 1, numRows, DATA_MAIN_COLS).getValues();
  var extra = sheet.getRange(2, COL_SRC, numRows, 2).getValues(); // P, Q
  var rows = [];
  for (var i = 0; i < numRows; i++) {
    rows.push({ main: main[i], src: extra[i][0], sortKey: extra[i][1] });
  }
  return rows;
}

function clearWritableDataRows(sheet, startRow, numRows, clearFormats) {
  var ranges = [[1, 3], [5, 4], [11, 1]];
  for (var i = 0; i < ranges.length; i++) {
    var range = sheet.getRange(startRow, ranges[i][0], numRows, ranges[i][1]);
    range.clearContent();
    if (clearFormats) range.clearFormat();
  }
}

function writeMainRows(sheet, startRow, mainRows) {
  if (!mainRows || mainRows.length === 0) return;
  sheet.getRange(startRow, 1, mainRows.length, 3).setValues(mainRows.map(function(row) { return row.slice(0, 3); }));
  sheet.getRange(startRow, 5, mainRows.length, 4).setValues(mainRows.map(function(row) { return row.slice(4, 8); }));
  sheet.getRange(startRow, 11, mainRows.length, 1).setValues(mainRows.map(function(row) { return [row[10]]; }));
}

/** Write only data-owned columns; D, I, and J are reserved for array formulas. */
function writeDataRows(sheet, rows) {
  if (!rows || rows.length === 0) return;
  var main = rows.map(function (r) { return r.main; });
  var extra = rows.map(function (r) { return [r.src, r.sortKey]; });
  writeMainRows(sheet, 2, main);
  sheet.getRange(2, COL_SRC, rows.length, 2).setValues(extra);
}

/** Comparable value for the Date column (handles Date objects and "dd-MM" strings). */
function dateSortValue(v) {
  if (v instanceof Date) return (v.getMonth() + 1) * 100 + v.getDate();
  var s = String(v == null ? "" : v).trim();
  var m = s.match(/^(\d{1,2})-(\d{1,2})$/);
  if (m) return parseInt(m[2], 10) * 100 + parseInt(m[1], 10);
  return s ? 500000 : 9999999;
}

/** Manual sort of the whole data block by Date (C) then SortKey (Q), preserving both ranges. */
function sortDataRows(sheet) {
  var last = getLastDetailRow(sheet);
  if (last < 3) return;
  var rows = readDataRows(sheet, last - 1);
  rows.sort(function (a, b) {
    var da = dateSortValue(a.main[2]);
    var db = dateSortValue(b.main[2]);
    if (da !== db) return da < db ? -1 : 1;
    var ka = Number(a.sortKey);
    var kb = Number(b.sortKey);
    if (isNaN(ka)) ka = parseSortKey(a.main[4]);
    if (isNaN(kb)) kb = parseSortKey(b.main[4]);
    return ka - kb;
  });
  writeDataRows(sheet, rows);
}


function findRowById(sheet, id) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (ids[i][0] === id) return i + 2;
  }
  return -1;
}

function getNextDataRow(sheet) {
  var lastRow = getLastDetailRow(sheet);
  return lastRow < 2 ? 2 : lastRow + 1;
}

// ---------------------------------------------------------------------------
// Formatting — ALWAYS runs, never skips
// ---------------------------------------------------------------------------

/**
 * Find actual last data row by scanning column A (ignores formatting-only rows)
 */
function getLastDataRow(sheet) {
  var colA = sheet.getRange("A:A").getValues();
  for (var i = colA.length - 1; i >= 0; i--) {
    if (colA[i][0] !== "" && colA[i][0] !== null) return i + 1;
  }
  return 1;
}

/**
 * Last row that has any content in the detail block B..K.
 * Unlike getLastDataRow (column A only) this also catches manual rows that have
 * no ID yet — so we never clear/overwrite them.
 */
function getLastDetailRow(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 1;
  var vals = sheet.getRange(2, 2, lastRow - 1, DATA_MAIN_COLS - 1).getValues(); // B..K
  for (var r = vals.length - 1; r >= 0; r--) {
    for (var c = 0; c < vals[r].length; c++) {
      if (vals[r][c] !== "" && vals[r][c] !== null) return r + 2;
    }
  }
  return 1;
}

function applyAllFormatting(sheet) {
  var lastDataRow = getLastDetailRow(sheet);
  if (lastDataRow < 2) return;

  var numRows = lastDataRow - 1;

  // Apply borders only (no background color - use conditional formatting instead)
  for (var i = 0; i < numRows; i++) {
    var row = i + 2;
    var rowRange = sheet.getRange(row, 1, 1, 11);
    rowRange.setBorder(true, true, true, true, true, true, "#000000", SpreadsheetApp.BorderStyle.SOLID);
    rowRange.setFontSize(12);
  }

  // Summary borders (M2:O7) — all sides + inner lines, black
  sheet.getRange("M2:O7").setBorder(true, true, true, true, true, true, "#000000", SpreadsheetApp.BorderStyle.SOLID);
  sheet.getRange("M2:O7").setFontSize(12);
  sheet.getRange("O2:O5").setNumberFormat("#,##0");
  sheet.getRange("M5:O5").setBackground("#fce7f3").setFontWeight("bold");

  // Auto-resize column E (Notes) and G (% Back) to fit content
  sheet.getRange("E2:E1000").setWrap(false);
  sheet.autoResizeColumn(5);
  sheet.autoResizeColumn(7);

  // Apply date format dd-MM to column C
  sheet.getRange("C2:C1000").setNumberFormat("dd-MM");
}

// ---------------------------------------------------------------------------
// Setup — runs EVERY time to ensure headers + summary exist
// ---------------------------------------------------------------------------

function ensureSetup(sheet) {
  // Guarantee enough columns for the hidden Src/SortKey helpers (P/Q = 16/17).
  // Without this, writing P1:Q1 on a narrow sheet throws and aborts setup.
  if (sheet.getMaxColumns() < COL_SORTKEY) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), COL_SORTKEY - sheet.getMaxColumns());
  }

  // Migrate legacy layouts → v19 (Recon@K, gap L, summary M:O, Src@P hidden, SortKey@Q hidden)
  migrateLegacyLayout(sheet);

  // Kill any stray summary from old layouts BEFORE writing the P1:Q1 helper
  // headers, so the clear can't wipe them. Rows 1-5 only (summary);
  // bank/QR live at M6 / M7:O18 and are untouched.
  // v23 BUGFIX: clear ONLY M..O + the single P1 label cell. The previous
  // M1:P5 range wiped P2:P5 — the Src values of the top data rows (rows
  // sorted to the top, e.g. subscription txns) — on EVERY ensureSetup call
  // (fetch_recon, INSERT/UPDATE, debug), making col D/Shop vanish permanently.
  sheet.getRange("M1:O5").clearContent().clearFormat();
  sheet.getRange("P1").clearContent(); // stray "Value" label from legacy N:P summary

  // === HEADER ROW (always rewrite to pick up new layout) ===
  var headers = ["ID", "Type", "Date", "Shop", "Notes", "Amount", "% Back", "đ Back", "Σ Back", "Final Price", "Recon"];
  sheet.getRange("A1:C1").setValues([headers.slice(0, 3)]);
  sheet.getRange("E1:H1").setValues([headers.slice(4, 8)]);
  sheet.getRange("K1").setValue(headers[10]);
  sheet.getRange("L1").clearContent();                     // L: thin gap
  sheet.getRange("P1:Q1").setValues([["Src", "SortKey"]]); // hidden helper columns
  sheet.setFrozenRows(1);

  // Hide A (ID), P (Src) and Q (SortKey); keep K (Recon) + L (gap) visible
  try { sheet.hideColumns(1); } catch (e) {}
  try { sheet.hideColumns(COL_SRC); } catch (e) {}
  try { sheet.hideColumns(COL_SORTKEY); } catch (e) {}
  try { sheet.showColumns(11, 2); } catch (e) {} // K, L

  // Always re-apply header style (in case sheet was manually edited)
  sheet.getRange("A1:K1")
    .setFontWeight("bold")
    .setFontSize(12)
    .setBackground("#4f46e5")
    .setFontColor("#FFFFFF")
    .setBorder(true, true, true, true, true, true, "#000000", SpreadsheetApp.BorderStyle.SOLID_MEDIUM);

  // === CONDITIONAL FORMATTING — Type = "In" → green background for entire row ===
  var rules = sheet.getConditionalFormatRules();
  // Remove existing rules for column B to avoid duplicates
  var newRules = rules.filter(function(rule) {
    var ranges = rule.getRanges();
    return !ranges.some(function(range) {
      return range.getColumn() === 2;
    });
  });
  // Add new rule: if B column = "In", highlight entire row A2:K1000
  // Use custom formula to check column B value for each row
  var inRule = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$B2="In"')
    .setBackground('#dcfce7')
    .setRanges([sheet.getRange('A2:K1000')])
    .build();
  newRules.push(inRule);
  sheet.setConditionalFormatRules(newRules);

  // === COLUMN WIDTHS ===
  sheet.setColumnWidth(2, 50);   // B: Type
  sheet.setColumnWidth(3, 85);   // C: Date
  sheet.setColumnWidth(4, 80);   // D: Shop (compact)
  // E: Notes — auto-resize to fit content (see applyAllFormatting)
  sheet.setColumnWidth(6, 100);  // F: Amount
  sheet.setColumnWidth(7, 65);   // G: % Back
  sheet.setColumnWidth(8, 75);   // H: đ Back
  sheet.setColumnWidth(9, 85);   // I: Σ Back
  sheet.setColumnWidth(10, 100); // J: Final Price
  sheet.setColumnWidth(11, 150);      // K: Recon (visible)
  sheet.setColumnWidth(COL_GAP, 15);  // L: thin gap (15px, as before)
  sheet.setColumnWidth(COL_SRC, 100);     // P: Src (hidden)
  sheet.setColumnWidth(COL_SORTKEY, 60);  // Q: SortKey (hidden)

  // === ALIGNMENT ===
  // Center align for Type, Date, Shop columns
  sheet.getRange("B2:B1000").setHorizontalAlignment("center");
  sheet.getRange("C2:C1000").setHorizontalAlignment("center");
  sheet.getRange("D2:D1000").setHorizontalAlignment("center");
  // Right align for amount columns
  sheet.getRange("F2:F1000").setHorizontalAlignment("right");
  sheet.getRange("G2:G1000").setHorizontalAlignment("right");
  sheet.getRange("H2:H1000").setHorizontalAlignment("right");
  sheet.getRange("I2:I1000").setHorizontalAlignment("right");
  sheet.getRange("J2:J1000").setHorizontalAlignment("right");
  // Recon column — wrap long text
  sheet.getRange("K2:K1000").setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);

  // === NUMBER FORMATS ===
  sheet.getRange("C2:C1000").setNumberFormat("dd-MM");
  sheet.getRange("F2:F1000").setNumberFormat("#,##0");
  sheet.getRange("G2:G1000").setNumberFormat("#,##0.0##");
  sheet.getRange("H2:H1000").setNumberFormat("#,##0");
  sheet.getRange("I2:I1000").setNumberFormat("#,##0");
  sheet.getRange("J2:J1000").setNumberFormat("#,##0");

  // === DEFAULT FONT ===
  sheet.getRange("A1:Z1000").setFontSize(12);

  // === SUMMARY TABLE — M:O (stray old copies already cleared near the top) ===
  sheet.getRange("M1:O1").setValues([["No.", "Summary", "Value"]]);
  sheet.getRange("M2:N2").setValues([[1, "In (Gross)"]]);
  sheet.getRange("M3:N3").setValues([[2, "Out (Gross)"]]);
  sheet.getRange("M4:N4").setValues([[3, "Total Back"]]);
  sheet.getRange("M5:N5").setValues([[4, "Remains"]]);

  // Always re-apply summary formulas (they may break on manual edits)
  sheet.getRange("O2").setFormula('=SUMIFS(F:F;B:B;"In") * -1');
  sheet.getRange("O3").setFormula('=SUMIFS(F:F;B:B;"Out")');
  sheet.getRange("O4").setFormula("=SUM(I:I)");
  sheet.getRange("O5").setFormula("=SUM(J:J)");

  // Summary borders (M2:O7) & Number format (O2:O5)
  sheet.getRange("M2:O7").setBorder(true, true, true, true, true, true, "#000000", SpreadsheetApp.BorderStyle.SOLID);
  sheet.getRange("O2:O5").setNumberFormat("#,##0");
  sheet.getRange("M5:O5").setBackground("#fce7f3").setFontWeight("bold");

  // Summary header style — ALWAYS
  sheet.getRange("M1:O1")
    .setFontWeight("bold")
    .setFontSize(12)
    .setBackground("#4f46e5")
    .setFontColor("#FFFFFF")
    .setBorder(true, true, true, true, true, true, "#000000", SpreadsheetApp.BorderStyle.SOLID_MEDIUM);

  sheet.setColumnWidth(COL_SUMMARY, 50); // M: No.
  sheet.setColumnWidth(14, 100);          // N: Summary
  sheet.setColumnWidth(15, 100);          // O: Value

  // === BANK INFO (M6) + QR IMAGE (M7:O18) — written by doPost ===
  // Bank info is written by applyBankInfoDisplay when record has sheet_bank_info

  // Re-apply array formulas so D:Shop reads the (possibly migrated) Q:Src column
  applyArrayFormulas(sheet);
}

/**
 * Migrate older layouts to v19 (data A:K, gap L, summary M:O, Src P, SortKey Q).
 * Marker-independent: locates the "Src" header wherever it currently lives and
 * moves it (+ its SortKey neighbour) to the canonical P/Q.
 *   - v14:      Src@K(11), SortKey@L(12)
 *   - v15/v16:  Src@L(12), SortKey@M(13)
 *   - v17/v18:  Src@Q(17), SortKey@R(18) — also relocates bank/QR from N:P → M:O
 *   - v19:      already at P(16)/Q(17) → no-op
 */
function migrateLegacyLayout(sheet) {
  var hdrAt = function (col) {
    try { return String(sheet.getRange(1, col).getValue()).trim(); } catch (e) { return ""; }
  };

  if (hdrAt(COL_SRC) === "Src") return; // already canonical (v19)

  var srcCol = 0, sortCol = 0;
  if (hdrAt(11) === "Src") { srcCol = 11; sortCol = 12; }       // v14
  else if (hdrAt(12) === "Src") { srcCol = 12; sortCol = 13; }  // v15/v16
  else if (hdrAt(17) === "Src") { srcCol = 17; sortCol = 18; }  // v17/v18
  else return; // nothing to migrate

  var last = getLastDataRow(sheet);
  var n = last >= 2 ? last - 1 : 0;
  if (n > 0) {
    var srcVals = sheet.getRange(2, srcCol, n, 1).getValues();
    var sortVals = sheet.getRange(2, sortCol, n, 1).getValues();
    sheet.getRange(2, COL_SRC, n, 1).setValues(srcVals);      // P: Src
    sheet.getRange(2, COL_SORTKEY, n, 1).setValues(sortVals); // Q: SortKey
    sheet.getRange(2, srcCol, n, sortCol - srcCol + 1).clearContent(); // clear old helper cols
  }

  // v17/v18 kept bank info at N6 + QR at N7:P18. Canonical is now M6 / M7:O18.
  // MOVE them across (don't just delete) so the bank/QR display survives the
  // layout change even before the next DB sync re-applies it.
  if (srcCol === 17) {
    var bankF = "";
    try { bankF = sheet.getRange("N6").getFormula() || String(sheet.getRange("N6").getValue() || ""); } catch (e) {}
    var qrF = "";
    try { qrF = sheet.getRange("N7").getFormula() || ""; } catch (e) {}

    try { sheet.getRange("N7:P18").breakApart(); } catch (e) {}
    sheet.getRange("N6:P18").clearContent();
    try { sheet.getRange("N6:P18").clearFormat(); } catch (e) {}

    if (bankF) {
      var bankTarget = sheet.getRange("M6");
      if (bankF.charAt(0) === "=") bankTarget.setFormula(bankF); else bankTarget.setValue(bankF);
      try {
        bankTarget.setBackground("#FFF9C4")
          .setWrapStrategy(SpreadsheetApp.WrapStrategy.OVERFLOW)
          .setVerticalAlignment("top");
      } catch (e) {}
    }
    if (qrF && qrF.indexOf("IMAGE") !== -1) {
      sheet.getRange("M7").setFormula(qrF);
      try { sheet.getRange("M7:O18").merge(); } catch (e) {}
      sheet.getRange("M7:O18").setVerticalAlignment("middle");
      sheet.getRange("M7:O18").setHorizontalAlignment("center");
    }
  }
}


/**
 * Apply bank info display based on person's show_bank_account / show_qr_image toggles.
 * Clears cells when toggles are off.
 */
function applyBankInfoDisplay(sheet, record) {
  var showBank = record.sheet_show_bank_account;
  var showQr = record.sheet_show_qr_image;
  var bankInfo = record.sheet_bank_info;
  var qrImg = record.sheet_full_img;

  if (showBank && bankInfo) {
    sheet.getRange("M6").setFormula('="' + bankInfo + ' " & TEXT(O5;"0")');
    sheet.getRange("M6").setBackground("#FFF9C4");
    sheet.getRange("M6").setWrapStrategy(SpreadsheetApp.WrapStrategy.OVERFLOW);
    sheet.getRange("M6").setVerticalAlignment("top");
    sheet.setColumnWidth(COL_SUMMARY, 50);
  } else {
    sheet.getRange("M6").clearContent();
    sheet.getRange("M6").setBackground(null);
  }

  // Clear QR area
  sheet.getRange("M7:O18").clearContent();

  if (showQr && qrImg) {
    sheet.getRange("M7").setFormula('=IMAGE("' + qrImg + '"; 1)');
    // Merge M7:O18 và center align
    try { sheet.getRange("M7:O18").merge(); } catch(e) {}
    sheet.getRange("M7:O18").setVerticalAlignment("middle");
    sheet.getRange("M7:O18").setHorizontalAlignment("center");
  }
}

function applyArrayFormulas(sheet) {
  var formulas = [
    { header: "D1", label: "Shop", output: "D2:D1000", formula:
    '={"Shop"; ARRAYFORMULA(IF(P2:P=""; ""; LET(' +
    'mappedRaw; IFERROR(VLOOKUP(TRIM(P2:P); Shop!A:B; 2; FALSE); ""); ' +
    'mapped; IF(mappedRaw=""; TRIM(P2:P); mappedRaw); ' +
    'IF(LEFT(mapped; 4)="http"; IMAGE(mapped; 1); mapped))))}' },
    { header: "I1", label: "Σ Back", output: "I2:I1000", formula:
    '={"Σ Back"; ARRAYFORMULA(IF(F2:F=""; ""; (F2:F * G2:G / 100) + H2:H))}' },
    { header: "J1", label: "Final Price", output: "J2:J1000", formula:
    '={"Final Price"; ARRAYFORMULA(IF(F2:F=""; ""; IF(B2:B="In"; (-F2:F) + I2:I; F2:F - I2:I)))}' }
  ];
  for (var i = 0; i < formulas.length; i++) {
    var definition = formulas[i];
    var formulaCell = sheet.getRange(definition.header);
    if (formulaCell.getFormula() === definition.formula && formulaCell.getDisplayValue() === definition.label) continue;
    sheet.getRange(definition.output).clearContent();
    formulaCell.setFormula(definition.formula);
  }
}
