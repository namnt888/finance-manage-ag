import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const GAS_SOURCE = fs.readFileSync(path.join(REPO_ROOT, "scripts/sheet-sync/Code.js"), "utf8");

function columnNumber(name) {
  return name.split("").reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);
}

function createGasHarness() {
  const values = new Map();
  const formulas = new Map();
  const displayErrors = new Map();
  const writes = [];

  function parseRange(args) {
    if (typeof args[0] === "number") {
      return { row: args[0], column: args[1], rows: args[2] || 1, columns: args[3] || 1 };
    }
    const match = String(args[0]).match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
    if (!match) throw new Error(`Unsupported mock range: ${args[0]}`);
    const row = Number(match[2]);
    const column = columnNumber(match[1]);
    return {
      row,
      column,
      rows: match[4] ? Number(match[4]) - row + 1 : 1,
      columns: match[3] ? columnNumber(match[3]) - column + 1 : 1,
    };
  }

  class FakeRange {
    constructor(args) { Object.assign(this, parseRange(args)); }
    key(row, column) { return `${row}:${column}`; }
    getColumn() { return this.column; }
    getFormula() { return formulas.get(this.key(this.row, this.column)) || ""; }
    getValue() { return this.getValues()[0][0]; }
    getDisplayValue() {
      const key = this.key(this.row, this.column);
      if (displayErrors.has(key)) return displayErrors.get(key);
      return this.getValue();
    }
    getValues() {
      return Array.from({ length: this.rows }, (_, rowOffset) =>
        Array.from({ length: this.columns }, (_, columnOffset) => {
          const row = this.row + rowOffset;
          const column = this.column + columnOffset;
          const formula = formulas.get(this.key(row, column));
          if (formula && row === 1 && column === 4) return "Shop";
          if (formula && row === 1 && column === 9) return "Σ Back";
          if (formula && row === 1 && column === 10) return "Final Price";
          return values.get(this.key(row, column)) ?? "";
        }),
      );
    }
    setValue(value) { return this.setValues([[value]]); }
    setValues(matrix) {
      writes.push({ row: this.row, column: this.column, rows: matrix.length, columns: matrix[0]?.length || 0 });
      matrix.forEach((line, rowOffset) => line.forEach((value, columnOffset) => {
        const key = this.key(this.row + rowOffset, this.column + columnOffset);
        values.set(key, value);
        formulas.delete(key);
        displayErrors.delete(key);
      }));
      return this;
    }
    setFormula(formula) {
      const key = this.key(this.row, this.column);
      formulas.set(key, formula);
      values.delete(key);
      displayErrors.delete(key);
      return this;
    }
    clearContent() {
      for (let rowOffset = 0; rowOffset < this.rows; rowOffset++) {
        for (let columnOffset = 0; columnOffset < this.columns; columnOffset++) {
          const key = this.key(this.row + rowOffset, this.column + columnOffset);
          values.delete(key);
          formulas.delete(key);
          displayErrors.delete(key);
        }
      }
      return this;
    }
    clearFormat() { return this; }
    setBorder() { return this; }
    setFontSize() { return this; }
    setFontWeight() { return this; }
    setBackground() { return this; }
    setFontColor() { return this; }
    setNumberFormat() { return this; }
    setHorizontalAlignment() { return this; }
    setVerticalAlignment() { return this; }
    setWrap() { return this; }
    setWrapStrategy() { return this; }
  }

  const sheet = {
    getRange(...args) { return new FakeRange(args); },
    getMaxColumns() { return 26; },
    getMaxRows() { return 100; },
    getLastRow() {
      const filledRows = [...values.keys(), ...formulas.keys()].map((key) => Number(key.split(":")[0]));
      return Math.max(1, ...filledRows);
    },
    setFrozenRows() {},
    setColumnWidth() {},
    hideColumns() {},
    showColumns() {},
    autoResizeColumn() {},
    getConditionalFormatRules() { return []; },
    setConditionalFormatRules() {},
  };

  const conditionalRule = {
    whenFormulaSatisfied() { return this; },
    setBackground() { return this; },
    setRanges() { return this; },
    build() { return {}; },
  };
  const context = {
    SpreadsheetApp: {
      BorderStyle: { SOLID: "SOLID", SOLID_MEDIUM: "SOLID_MEDIUM" },
      WrapStrategy: { WRAP: "WRAP", OVERFLOW: "OVERFLOW" },
      newConditionalFormatRule() { return { ...conditionalRule }; },
      getActive() { return { toast() {} }; },
    },
  };
  vm.runInNewContext(GAS_SOURCE, context);
  return { context, sheet, writes, displayErrors };
}

test("people FULL_SYNC preserves formulas and layout over repeated syncs", () => {
  const { context, sheet, writes, displayErrors } = createGasHarness();
  sheet.getRange("P1").setValue("Src");
  context.ensureSetup(sheet);
  const expectedFormulas = ["D1", "I1", "J1"].map((cell) => sheet.getRange(cell).getFormula());

  sheet.getRange("D1").setValue("Shop");
  sheet.getRange("I1").setValue("Σ Back");
  sheet.getRange("J1").setValue("Final Price");
  context.ensureSetup(sheet);
  assert.deepEqual(["D1", "I1", "J1"].map((cell) => sheet.getRange(cell).getFormula()), expectedFormulas);

  displayErrors.set("9:9", "#REF!");
  context.applyArrayFormulas(sheet);
  assert.equal(sheet.getRange("I1").getDisplayValue(), "Σ Back");

  const recordA = {
    id: "txn-a",
    type: "expense",
    occurred_at: "2026-11-03T10:00:00",
    notes: "groceries",
    amount: 100000,
    cashback_share_percent: 2,
    cashback_share_fixed: 0,
    shop_source: "Market",
    recon: "checked",
  };
  const recordB = { ...recordA, id: "txn-b", occurred_at: "2026-11-04T10:00:00", notes: "fuel", amount: 50000, shop_source: "Station" };
  const updatedRecordA = { ...recordA, amount: 120000, notes: "groceries updated" };
  const records = [recordA, recordB, updatedRecordA];
  writes.length = 0;

  for (let iteration = 0; iteration < 5; iteration++) {
    assert.equal(context.syncSheetData(sheet, records), 2);
    assert.deepEqual(["D1", "I1", "J1"].map((cell) => sheet.getRange(cell).getFormula()), expectedFormulas);
  }

  const rows = sheet.getRange(2, 1, 2, 17).getValues();
  const byId = new Map(rows.map((row) => [row[0], row]));
  assert.equal(byId.get("txn-a")[1], "Out");
  assert.equal(byId.get("txn-a")[2], "03-11");
  assert.equal(byId.get("txn-a")[4], "groceries updated");
  assert.equal(byId.get("txn-a")[5], 120000);
  assert.equal(byId.get("txn-a")[6], 2);
  assert.equal(byId.get("txn-a")[10], "checked");
  assert.equal(byId.get("txn-a")[15], "Market");
  assert.equal(byId.get("txn-b")[4], "fuel");
  assert.equal(byId.get("txn-b")[5], 50000);
  assert.equal(rows.filter((row) => row[0] === "txn-a").length, 1);
  assert.ok(writes.every(({ column, columns }) =>
    !Array.from({ length: columns }, (_, offset) => column + offset).some((writtenColumn) => [4, 9, 10].includes(writtenColumn)),
  ));

  assert.equal(context.syncSheetData(sheet, []), 0);
  assert.equal(sheet.getRange(2, 1, 2, 1).getValues().flat().filter(Boolean).length, 0);
  assert.deepEqual(["D1", "I1", "J1"].map((cell) => sheet.getRange(cell).getFormula()), expectedFormulas);
});