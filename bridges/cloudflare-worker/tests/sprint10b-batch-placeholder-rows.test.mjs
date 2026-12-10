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
