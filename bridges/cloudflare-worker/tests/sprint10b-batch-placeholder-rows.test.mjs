import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const code = fs.readFileSync(new URL("../../../scripts/sheet-sync/Code.js", import.meta.url), "utf8");

// Templates ship pre-filled placeholder rows: vpbank.xlsx has A2:A201 = 1..200
// plus BANKID 0, and MBB keeps STT/index in a spacer column. Those cells must not
// count as transfer data, otherwise the first real payment appends past row 201.
const VPB_COLUMNS = [
  { col: "A", field: "index" }, { col: "B", field: "bank_number" },
  { col: "C", field: "receiver_name" }, { col: "D", field: "amount" },
  { col: "E", field: "mapped_bank_name" }, { col: "F", field: "spacer" },
  { col: "G", field: "note" },
];
const VIB_COLUMNS = [
  { col: "A", field: "index" }, { col: "B", field: "receiver_name" },
  { col: "C", field: "bank_number" }, { col: "D", field: "amount" },
  { col: "E", field: "note" },
];
const MBB_COLUMNS = [
  { col: "A", field: "spacer" }, { col: "B", field: "index" },
  { col: "C", field: "bank_number" }, { col: "D", field: "receiver_name" },
  { col: "E", field: "mapped_bank_name" }, { col: "F", field: "amount" },
  { col: "G", field: "note" },
];

const item = (cycle, card, amount = 13479146) => ({
  cycle_id: cycle,
  card_account_id: card,
  cluster_key: "cluster",
  cycle_month: "2026-12",
  account_number: "0389191959",
  memo: "Shinhan Supreme Due 10 Dec2026 by Vpb",
  receiver_name: "NGUYEN THANH NAM",
  mapped_bank_name: "Shinhan Bank",
  amount,
});

function fixture({ profile, columns, rows = 16, cols = 16 }) {
  const grid = Array.from({ length: rows }, () => Array(cols).fill(""));
  const formulas = Array.from({ length: rows }, () => Array(cols).fill(""));
  const events = [];
  const sheet = {
    getMaxRows: () => grid.length,
    getMaxColumns: () => cols,
    getLastColumn: () => cols,
    getRange(row, col, numberOfRows = 1, numberOfColumns = 1) {
      return {
        getDisplayValues: () => grid.slice(row - 1, row - 1 + numberOfRows)
          .map((r) => r.slice(col - 1, col - 1 + numberOfColumns).map(String)),
        getFormulas: () => formulas.slice(row - 1, row - 1 + numberOfRows)
          .map((r) => r.slice(col - 1, col - 1 + numberOfColumns)),
        setValues: (values) => {
          events.push({ type: "write", row, col });
          values.forEach((r, i) => r.forEach((v, j) => { grid[row - 1 + i][col - 1 + j] = v; }));
        },
        setValue: (v) => { grid[row - 1][col - 1] = v; },
        setNumberFormat: () => {},
        clearContent: () => {
          events.push({ type: "clear", row, col, rows: numberOfRows });
          for (let i = 0; i < numberOfRows; i++) {
            for (let j = 0; j < numberOfColumns; j++) grid[row - 1 + i][col - 1 + j] = "";
          }
        },
      };
    },
    deleteRow: (row) => { grid.splice(row - 1, 1); formulas.splice(row - 1, 1); },
    insertRowsAfter: (_row, count) => {
      for (let i = 0; i < count; i++) { grid.push(Array(cols).fill("")); formulas.push(Array(cols).fill("")); }
    },
    hideColumns: () => {},
  };
  const context = {
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (text) => ({ text, setMimeType() { return this; } }),
    },
  };
  vm.runInNewContext(code, context);
  const run = (records, extra = {}) => JSON.parse(context.handleBankTemplateBatchSync(
    { getSheetByName: () => sheet }, { cycle_month: "2026-12", ...extra }, records, profile, columns,
  ).text);
  return { grid, formulas, events, run };
}

test("VPB pre-filled STT/BANKID rows are treated as placeholders, not data", () => {
  const { grid, run } = fixture({ profile: { sheet_name: "Batch", data_start_row: 2 }, columns: VPB_COLUMNS });
  grid[0] = ["#", "Số Tài Khoản", "Tên Tài Khoản", "Số Tiền", "Ngân Hàng Hưởng", "BANKID", "Nội Dung"];
  for (let index = 0; index < 11; index++) {
    grid[1 + index][0] = String(index + 1);
    if (index === 0) { grid[1][4] = "VPBANK"; grid[1][5] = "0"; }
  }

  const response = run([item("cycle-1", "card-1")]);

  assert.equal(response.status, "ok");
  assert.equal(response.appended, 1);
  assert.equal(response.placeholders_cleared, 10);
  assert.equal(grid[1][1], "0389191959", "first payment lands on data_start_row");
  assert.equal(grid[1][3], 13479146);
  assert.equal(grid[1][0], 1, "index is renumbered from data_start_row");
  assert.equal(grid[2][0], "", "stale template STT below the data is cleared");
  assert.equal(grid[11][0], "");
  assert.equal(grid[1][8], "cycle-1", "metadata starts after the visible columns");
  assert.equal(grid[1][13], "cycle-1:card-1");
});

test("VIB keeps the F column formula untouched and writes metadata from column H", () => {
  const { grid, formulas, run } = fixture({ profile: { sheet_name: "Danh sách chuyển tiền", data_start_row: 5 }, columns: VIB_COLUMNS });
  grid[3] = ["STT", "Tên người nhận", "Số tài khoản nhận", "Số tiền chuyển", "Nội dung giao dịch", ""];
  formulas[3][5] = "='Hướng dẫn'!A1";

  const response = run([item("cycle-2", "card-2")]);

  assert.equal(response.appended, 1);
  assert.equal(formulas[3][5], "='Hướng dẫn'!A1", "header formula is outside data_start_row and untouched");
  assert.equal(grid[4][0], 1);
  assert.equal(grid[4][1], "NGUYEN THANH NAM");
  assert.equal(grid[4][2], "0389191959");
  assert.equal(grid[4][7], "cycle-2", "metadata starts at H because F is the formula column");
  assert.equal(grid[4][12], "cycle-2:card-2");
});

test("unrelated content outside the profile columns still blocks the append row", () => {
  const { grid, run } = fixture({ profile: { sheet_name: "eMB_BulkPayment", data_start_row: 3 }, columns: MBB_COLUMNS });
  grid[1] = ["", "STT", "Số tài khoản", "Tên người thụ hưởng", "Ngân hàng", "Số tiền", "Nội dung"];
  grid[3][7] = "manual note";

  const response = run([item("cycle-3", "card-3")]);

  assert.equal(response.appended, 1);
  assert.equal(grid[3][7], "manual note", "unmanaged content is never cleared");
  assert.equal(response.placeholders_cleared, 0);
  assert.equal(grid[4][2], "0389191959", "append continues after the occupied row");
});

test("metadata without data still fails before any write", () => {
  const { grid, run } = fixture({ profile: { sheet_name: "Batch", data_start_row: 2 }, columns: VPB_COLUMNS });
  grid[1][0] = "1";
  grid[1][8] = "orphan-cycle";

  assert.throws(() => run([item("cycle-4", "card-4")]), /BATCH_SHEET_INVALID_METADATA/);
  assert.equal(grid[2][1], "", "no partial write happens");
});

test("VIB 6-column profile prunes template prefill rows 5-6 and normalizes shifted row 7 metadata", () => {
  const VIB_LIVE_COLUMNS = [
    { col: "A", field: "index" },
    { col: "B", field: "receiver_name" },
    { col: "C", field: "bank_number" },
    { col: "D", field: "amount" },
    { col: "E", field: "note" },
    { col: "F", field: "mapped_bank_name" },
  ];
  const { grid, formulas } = fixture({ profile: { sheet_name: "Danh sách chuyển tiền", data_start_row: 5 }, columns: VIB_LIVE_COLUMNS });
  grid[3] = ["STT", "Tên người nhận", "Số tài khoản nhận", "Số tiền chuyển", "Nội dung giao dịch", "Tên ngân hàng nhận"];
  grid[4] = ["1", "Nguyễn Văn A", "0000000001", "100000", "Công ty ABC thanh toán lương tháng 10.2022", "314 - NH Quốc tế VIB", "", "", "", "", "", "", "", "", "", ""];
  grid[5] = ["2", "Nguyễn Văn B", "0000000002", "100000", "Công ty ABC thanh toán lương tháng 10.2022", "203 - Vietcombank", "", "", "", "", "", "", "", "", "", ""];
  grid[6] = [
    "3", "NGUYEN THANH NAM", "0389191959", "13479146", "10 Dec26 Shinhan Supreme by Vib", "616 - Shinhan",
    "cycle-vib", "cluster-vib", "2026-12", "card-vib", "item-vib", "cycle-vib:card-vib", "", "", "", "",
  ];

  const sheet = {
    getMaxRows: () => grid.length,
    getMaxColumns: () => 16,
    getLastColumn: () => 16,
    getRange(row, col, numberOfRows = 1, numberOfColumns = 1) {
      return {
        getDisplayValues: () => Array.from({ length: numberOfRows }, (_, r) =>
          Array.from({ length: numberOfColumns }, (_, c) => String(grid[row - 1 + r][col - 1 + c] ?? ""))),
        getFormulas: () => Array.from({ length: numberOfRows }, (_, r) =>
          Array.from({ length: numberOfColumns }, (_, c) => formulas[row - 1 + r][col - 1 + c] ?? "")),
        setNumberFormat: () => {},
        setValues: (values) => {
          values.forEach((line, r) => line.forEach((value, c) => { grid[row - 1 + r][col - 1 + c] = value; }));
        },
        setValue: (value) => { grid[row - 1][col - 1] = value; },
        clearContent: () => {
          for (let r = 0; r < numberOfRows; r++) {
            for (let c = 0; c < numberOfColumns; c++) grid[row - 1 + r][col - 1 + c] = "";
          }
        },
      };
    },
    insertColumnsAfter: () => {},
    insertRowsAfter: () => {},
    deleteRow: (row) => {
      grid.splice(row - 1, 1);
      grid.push(Array(16).fill(""));
    },
    hideColumns: () => {},
  };
  const sandbox = {
    ContentService: {
      MimeType: { JSON: "JSON" },
      createTextOutput: (text) => ({ setMimeType: () => ({ text }) }),
    },
    Utilities: {
      Charset: { UTF_8: "UTF_8" },
      DigestAlgorithm: { SHA_256: "SHA_256" },
      computeDigest: () => [],
    },
  };
  vm.runInNewContext(code, sandbox);
  const ss = { getSheetByName: (name) => (name === "Danh sách chuyển tiền" ? sheet : null) };
  const profile = { sheet_name: "Danh sách chuyển tiền", data_start_row: 5 };
  const removeRecords = [
    { cycle_id: "manual", card_account_id: "r1", account_number: "0000000001", memo: "Công ty ABC thanh toán lương tháng 10.2022", amount: 100000 },
    { cycle_id: "manual", card_account_id: "r2", account_number: "0000000002", memo: "Công ty ABC thanh toán lương tháng 10.2022", amount: 100000 },
  ];

  const preview = JSON.parse(sandbox.handleBankTemplateBatchSync(
    ss,
    { cycle_month: "2026-12", export_bank: "VIB", prune_only: true, preview_only: true, remove_records: removeRecords },
    [],
    profile,
    VIB_LIVE_COLUMNS,
  ).text);

  assert.equal(preview.status, "preview");
  assert.equal(preview.before.length, 2);
  assert.deepEqual(preview.before.map((r) => r.row), [6, 5]);
  assert.equal(preview.after_preview.remaining_count, 1);

  const confirmed = JSON.parse(sandbox.handleBankTemplateBatchSync(
    ss,
    { cycle_month: "2026-12", export_bank: "VIB", prune_only: true, preview_only: false, remove_records: removeRecords, expected_before: preview.before },
    [],
    profile,
    VIB_LIVE_COLUMNS,
  ).text);

  assert.equal(confirmed.status, "ok");
  assert.equal(confirmed.removed, 2);
  assert.equal(grid[4][0], 1, "surviving row renumbered to STT 1");
  assert.equal(grid[4][1], "NGUYEN THANH NAM");
  assert.equal(grid[4][2], "0389191959");
  assert.equal(grid[4][6], "", "stale column G cleared after normalization");
  assert.equal(grid[4][7], "cycle-vib", "metadata normalized to column H");
  assert.equal(grid[4][12], "cycle-vib:card-vib", "row_key normalized to column M");
  assert.equal(grid[5][1], "", "row 6 is now empty");
});

test("VPB prune allows BANKID VLOOKUP formula and deletes row so surviving rows shift up", () => {
  const VPB_LIVE_COLUMNS = [
    { col: "A", field: "index" },
    { col: "B", field: "bank_number" },
    { col: "C", field: "receiver_name" },
    { col: "D", field: "amount" },
    { col: "E", field: "mapped_bank_name" },
    { col: "F", field: "bank_id" },
    { col: "G", field: "note" },
  ];
  const { grid, formulas } = fixture({ profile: { sheet_name: "Batch", data_start_row: 2 }, columns: VPB_LIVE_COLUMNS });
  grid[0] = ["#", "STK", "Tên", "Số tiền", "Ngân hàng", "BANKID", "Nội dung"];
  grid[1] = ["1", "123456", "NGUYEN THANH NAM", "3333", "VPBANK", "0", "22222", "", "", "", "", "", "", "", "", ""];
  formulas[1][5] = '=IF(ISNA(VLOOKUP(E2,Banks!$C$2:$D$61,2,0)),"",VLOOKUP(E2,Banks!$C$2:$D$61,2,0))';
  grid[2] = ["2", "123456", "NGUYEN THANH NAM", "2222", "VPBANK", "0", "22222", "", "", "", "", "", "", "", "", ""];
  formulas[2][5] = '=IF(ISNA(VLOOKUP(E3,Banks!$C$2:$D$61,2,0)),"",VLOOKUP(E3,Banks!$C$2:$D$61,2,0))';

  const sheet = {
    getMaxRows: () => grid.length,
    getMaxColumns: () => 16,
    getLastColumn: () => 16,
    getRange(row, col, numberOfRows = 1, numberOfColumns = 1) {
      return {
        getDisplayValues: () => Array.from({ length: numberOfRows }, (_, r) =>
          Array.from({ length: numberOfColumns }, (_, c) => String(grid[row - 1 + r][col - 1 + c] ?? ""))),
        getFormulas: () => Array.from({ length: numberOfRows }, (_, r) =>
          Array.from({ length: numberOfColumns }, (_, c) => formulas[row - 1 + r][col - 1 + c] ?? "")),
        setNumberFormat: () => {},
        setValues: (values) => {
          values.forEach((line, r) => line.forEach((value, c) => { grid[row - 1 + r][col - 1 + c] = value; }));
        },
        setValue: (value) => { grid[row - 1][col - 1] = value; },
        clearContent: () => {
          for (let r = 0; r < numberOfRows; r++) {
            for (let c = 0; c < numberOfColumns; c++) {
              grid[row - 1 + r][col - 1 + c] = "";
              formulas[row - 1 + r][col - 1 + c] = "";
            }
          }
        },
      };
    },
    insertColumnsAfter: () => {},
    insertRowsAfter: () => {},
    deleteRow: (row) => {
      grid.splice(row - 1, 1);
      grid.push(Array(16).fill(""));
      formulas.splice(row - 1, 1);
      formulas.push(Array(16).fill(""));
    },
    hideColumns: () => {},
  };
  const sandbox = {
    ContentService: {
      MimeType: { JSON: "JSON" },
      createTextOutput: (text) => ({ setMimeType: () => ({ text }) }),
    },
    Utilities: {
      Charset: { UTF_8: "UTF_8" },
      DigestAlgorithm: { SHA_256: "SHA_256" },
      computeDigest: () => [],
    },
  };
  vm.runInNewContext(code, sandbox);
  const ss = { getSheetByName: (name) => (name === "Batch" ? sheet : null) };
  const profile = { sheet_name: "Batch", data_start_row: 2 };
  const removeRecords = [
    { cycle_id: "manual", card_account_id: "r1", account_number: "123456", memo: "22222", amount: 3333 },
  ];

  const preview = JSON.parse(sandbox.handleBankTemplateBatchSync(
    ss,
    { cycle_month: "2026-12", export_bank: "VPB", prune_only: true, preview_only: true, remove_records: removeRecords },
    [],
    profile,
    VPB_LIVE_COLUMNS,
  ).text);

  assert.equal(preview.status, "preview");
  assert.equal(preview.before.length, 1);
  assert.equal(preview.before[0].row, 2);

  const confirmed = JSON.parse(sandbox.handleBankTemplateBatchSync(
    ss,
    { cycle_month: "2026-12", export_bank: "VPB", prune_only: true, preview_only: false, remove_records: removeRecords, expected_before: preview.before },
    [],
    profile,
    VPB_LIVE_COLUMNS,
  ).text);

  assert.equal(confirmed.status, "ok");
  assert.equal(confirmed.removed, 1);
  assert.equal(String(grid[1][0]), "1", "surviving row renumbered to 1");
  assert.equal(grid[1][1], "123456", "row 3 shifted up to row 2");
  assert.equal(grid[1][3], "2222", "row 3 amount shifted up to row 2");
  assert.equal(grid[2][1], "", "old row 3 is now empty");
});

test("VPB sync treats prefilled STT + BANKID VLOOKUP rows as placeholders, lands at row 2, and preserves VLOOKUP", () => {
  const VPB_LIVE_COLUMNS = [
    { col: "A", field: "index" },
    { col: "B", field: "bank_number" },
    { col: "C", field: "receiver_name" },
    { col: "D", field: "amount" },
    { col: "E", field: "mapped_bank_name" },
    { col: "F", field: "bank_id" },
    { col: "G", field: "note" },
  ];
  const { grid, formulas, run } = fixture({ profile: { sheet_name: "Batch", data_start_row: 2 }, columns: VPB_LIVE_COLUMNS });
  grid[0] = ["#", "STK", "Tên", "Số tiền", "Ngân hàng", "BANKID", "Nội dung"];
  for (let row = 1; row <= 10; row++) {
    grid[row][0] = String(row);
    formulas[row][5] = `=IF(ISNA(VLOOKUP(E${row + 1},Banks!$C$2:$D$61,2,0)),"",VLOOKUP(E${row + 1},Banks!$C$2:$D$61,2,0))`;
  }

  const response = run([item("cycle-vpb-1", "card-vpb-1")]);

  assert.equal(response.status, "ok");
  assert.equal(response.appended, 1);
  assert.equal(grid[1][1], "0389191959", "lands at row 2 instead of after formula rows");
  assert.equal(grid[1][5], '=IF(ISNA(VLOOKUP(E2,Banks!$C$2:$D$61,2,0)),"",VLOOKUP(E2,Banks!$C$2:$D$61,2,0))', "preserves VLOOKUP formula in BANKID");
  assert.equal(grid[2][0], "2", "below template rows remain untouched");
});
