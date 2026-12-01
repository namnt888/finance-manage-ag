import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const code = fs.readFileSync(new URL("../../../dashboards/_views/yield_overview.js", import.meta.url), "utf8");
const render = new (Object.getPrototypeOf(async function () {}).constructor)("dv", "app", "cfg", code);

async function display(snapshot, config = {}) {
  const paragraphs = [], tables = [];
  const dv = {
    paragraph: (text) => paragraphs.push(text),
    table: (headers, rows) => tables.push({ headers, rows }),
    header: () => {},
  };
  await render(dv, { vault: { adapter: { read: async () => JSON.stringify(snapshot) } } }, config);
  return { paragraphs, tables };
}

test("yield dashboard shows separate and family balances and only explicit transfer legs", async () => {
  const result = await display({
    generated_at: "2026-12-01",
    balances: [
      { account_id: "bank", account_name: "Bank", is_yield_pocket: false },
      { account_id: "pocket", account_name: "Pocket", parent_id: "bank", is_yield_pocket: true, own_balance: 400, available_balance: 1000 },
      { account_id: "empty", account_name: "Empty", parent_id: "bank", is_yield_pocket: true, own_balance: null, available_balance: 0 },
    ],
    recent_txns: [
      { id: "in", account_id: "pocket", account_name: "Pocket", from_account_id: "bank", category_name: "Internal Transfer", type: "income", amount: 100, ngay: "2026-11-02" },
      { id: "out", account_id: "pocket", account_name: "Pocket", from_account_id: "bank", category_name: "Internal Transfer", type: "expense", amount: 30, ngay: "2026-11-03" },
      { id: "legacy", account_id: "pocket", account_name: "Pocket", category_name: "Internal Transfer", type: "expense", amount: 20, ngay: "2026-11-04" },
      { id: "interest", account_id: "pocket", account_name: "Pocket", category_name: "Other Income", type: "income", amount: 10, ngay: "2026-11-05" },
      { id: "interest-tagged", account_id: "pocket", account_name: "Pocket", category_name: "Other Income", type: "income", subtype: "interest", amount: 5, ngay: "2026-11-06" },
    ],
  });
  assert.deepEqual(result.tables[0].rows[0].slice(0, 5), ["Pocket", "Bank", "400 ₫", "1.000 ₫", "40.00%"]);
  assert.equal(result.tables[0].rows[1][2], "Không có dữ liệu");
  assert.equal(result.tables[0].rows[1][4], "—");
  assert.equal(result.tables[0].rows[0][6], "Chưa xác định");
  assert.deepEqual(result.tables[1].rows, [["Pocket", "2026-11", "100 ₫", "30 ₫", "5 ₫", "10 ₫"]]);
  assert.deepEqual(result.tables[2].rows.map((row) => row.slice(1, 3)), [["Bank", "Pocket"], ["Pocket", "Bank"]]);
  assert.match(result.paragraphs.join("\n"), /5 giao dịch gần nhất/);
  assert.match(result.paragraphs.join("\n"), /có thể chứa lãi cũ chưa phân loại/);
});

test("yield dashboard reports an invalid snapshot rather than displaying zero balances", async () => {
  const result = await display({ balances: [] });
  assert.match(result.paragraphs[0], /không thể hiển thị/i);
  assert.equal(result.tables.length, 0);
});

test("account Yield overview scopes balances and activity by UUID and rejects a missing account", async () => {
  const snapshot = {
    balances: [
      { account_id: "one", account_name: "First", is_yield_pocket: true, own_balance: 10, available_balance: 20 },
      { account_id: "two", account_name: "Second", is_yield_pocket: true, own_balance: 30, available_balance: 40 },
    ],
    recent_txns: [
      { account_id: "one", account_name: "First", type: "income", subtype: "interest", amount: 1, ngay: "2026-12-01" },
      { account_id: "two", account_name: "Second", type: "income", subtype: "interest", amount: 2, ngay: "2026-12-01" },
    ],
  };
  const result = await display(snapshot, { account_id: "two" });
  assert.deepEqual(result.tables[0].rows.map(row => row[0]), ["Second"]);
  assert.deepEqual(result.tables[1].rows, [["Second", "2026-12", "0 ₫", "0 ₫", "2 ₫", "0 ₫"]]);
  const missing = await display(snapshot, { account_id: "missing" });
  assert.equal(missing.tables.length, 0);
  assert.match(missing.paragraphs[0], /Không tìm thấy tài khoản Yield/);
});

test("Yield account Markdown overview runs in the Online adapter without dv.current", async () => {
  for (const slug of ["vpbank-premier", "msb-saving", "shinhan-premier"]) {
    const markdown = fs.readFileSync(new URL(`../../../accounts/yield-pockets/${slug}.md`, import.meta.url), "utf8");
    const id = markdown.match(/^account_id: "([^"]+)"/m)[1];
    const block = markdown.match(/```dataviewjs\n([\s\S]*?)```/)[1];
    const rows = [];
    const dv = { paragraph: () => {}, header: () => {}, table: (_, values) => rows.push(values) };
    const snapshot = { balances: [{ account_id: id, account_name: slug, is_yield_pocket: true }], recent_txns: [] };
    const app = { vault: { adapter: { read: async path =>
      path.endsWith("yield_overview.js") ? code : JSON.stringify(snapshot) } } };
    await new (Object.getPrototypeOf(async function () {}).constructor)("dv", "app", block)(dv, app);
    assert.equal(rows[0][0][0], slug);
  }
});
