import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUTLER_SLASH_COMMAND,
  buildBudgetBarChartUrl,
  buildSpendingPieChartUrl,
  handleDiscordButler,
} from "../src/discord/butler.mjs";
import { DISCORD_COLORS } from "../src/discord/embeds.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const BASE_SCHEMA_PATH = path.join(REPO_ROOT, "database/d1/01_schema.sql");
const BUDGET_SCHEMA_PATH = path.join(REPO_ROOT, "database/d1/10_category_budgets.sql");

function parseQuickChartConfig(url) {
  assert.ok(url.startsWith("https://quickchart.io/chart?w=600&h=360&bkg=white&c="), `Unexpected QuickChart URL: ${url}`);
  const encoded = url.slice("https://quickchart.io/chart?w=600&h=360&bkg=white&c=".length);
  return JSON.parse(decodeURIComponent(encoded));
}

test("10_category_budgets.sql applies idempotently and v_monthly_budget_status computes spent/remaining/pct/alert_level", () => {
  const baseSql = fs.readFileSync(BASE_SCHEMA_PATH, "utf8");
  const budgetSql = fs.readFileSync(BUDGET_SCHEMA_PATH, "utf8");
  assert.match(budgetSql, /CREATE TABLE IF NOT EXISTS category_budgets/i);
  assert.match(budgetSql, /CREATE VIEW IF NOT EXISTS v_monthly_budget_status/i);

  const db = new DatabaseSync(":memory:");
  try {
    db.exec(baseSql);
    // Apply twice to verify idempotency
    db.exec(budgetSql);
    db.exec(budgetSql);

    const cols = db.prepare("PRAGMA table_info(category_budgets)").all().map((c) => c.name);
    assert.deepEqual(cols, [
      "id",
      "category_name",
      "monthly_limit",
      "alert_pct",
      "is_active",
      "updated_at",
    ]);

    const currentMonth = db.prepare("SELECT strftime('%Y-%m', 'now') AS m").get().m;
    const prevMonth = "2020-01";

    db.prepare("INSERT INTO categories (id, name, type) VALUES (?, ?, ?)").run("cat-food", "Ăn uống", "expense");
    db.prepare("INSERT INTO categories (id, name, type) VALUES (?, ?, ?)").run("cat-shop", "Mua sắm", "expense");
    db.prepare("INSERT INTO categories (id, name, type) VALUES (?, ?, ?)").run("cat-travel", "Di chuyển", "expense");

    db.prepare("INSERT INTO category_budgets (id, category_name, monthly_limit, alert_pct) VALUES (?, ?, ?, ?)")
      .run("b-1", "Ăn uống", 5000000, 80);
    db.prepare("INSERT INTO category_budgets (id, category_name, monthly_limit, alert_pct) VALUES (?, ?, ?, ?)")
      .run("b-2", "Mua sắm", 2000000, 80);
    db.prepare("INSERT INTO category_budgets (id, category_name, monthly_limit, alert_pct) VALUES (?, ?, ?, ?)")
      .run("b-3", "Di chuyển", 1000000, 80);

    // UNIQUE(category_name) enforced
    assert.throws(() => {
      db.prepare("INSERT INTO category_budgets (id, category_name, monthly_limit) VALUES (?, ?, ?)")
        .run("b-dup", "Ăn uống", 9999999);
    });

    const insertTxn = db.prepare(
      "INSERT INTO transactions (id, amount, type, category_id, occurred_at, status, subtype) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    // Current month posted expenses
    insertTxn.run("t-1", 4100000, "expense", "cat-food", `${currentMonth}-05T10:00:00Z`, "posted", null); // 82% -> warn_80
    insertTxn.run("t-2", 2400000, "expense", "cat-shop", `${currentMonth}-06T10:00:00Z`, "posted", null); // 120% -> over_100
    insertTxn.run("t-3", 500000, "expense", "cat-travel", `${currentMonth}-07T10:00:00Z`, "posted", null); // 50% -> ok
    // Ignored rows: cancelled, income, repayment, previous month
    insertTxn.run("t-4", 9000000, "expense", "cat-travel", `${currentMonth}-08T10:00:00Z`, "cancelled", null);
    insertTxn.run("t-5", 9000000, "income", "cat-travel", `${currentMonth}-08T10:00:00Z`, "posted", null);
    insertTxn.run("t-6", 9000000, "expense", "cat-travel", `${currentMonth}-08T10:00:00Z`, "posted", "repayment");
    insertTxn.run("t-7", 9000000, "expense", "cat-travel", `${prevMonth}-08T10:00:00Z`, "posted", null);

    const rows = db.prepare("SELECT * FROM v_monthly_budget_status ORDER BY usage_pct DESC").all();
    assert.equal(rows.length, 3);

    assert.equal(rows[0].category_name, "Mua sắm");
    assert.equal(rows[0].spent_amount, 2400000);
    assert.equal(rows[0].remaining_amount, -400000);
    assert.equal(rows[0].usage_pct, 120);
    assert.equal(rows[0].alert_level, "over_100");

    assert.equal(rows[1].category_name, "Ăn uống");
    assert.equal(rows[1].spent_amount, 4100000);
    assert.equal(rows[1].remaining_amount, 900000);
    assert.equal(rows[1].usage_pct, 82);
    assert.equal(rows[1].alert_level, "warn_80");

    assert.equal(rows[2].category_name, "Di chuyển");
    assert.equal(rows[2].spent_amount, 500000);
    assert.equal(rows[2].remaining_amount, 500000);
    assert.equal(rows[2].usage_pct, 50);
    assert.equal(rows[2].alert_level, "ok");
  } finally {
    db.close();
  }
});

test("BUTLER_SLASH_COMMAND defines /butler with required action choices and optional filters", () => {
  assert.equal(BUTLER_SLASH_COMMAND.name, "butler");
  assert.match(BUTLER_SLASH_COMMAND.description, /Quản gia chi tiêu/);
  const byName = Object.fromEntries(BUTLER_SLASH_COMMAND.options.map((o) => [o.name, o]));
  assert.equal(byName.action.required, true);
  assert.deepEqual(byName.action.choices.map((c) => c.value), ["summary", "budget", "advisor", "set_budget"]);
  assert.equal(byName.month.required, false);
  assert.equal(byName.category.required, false);
  assert.equal(byName.limit.type, 4);
  assert.equal(byName.query.required, false);
});

test("QuickChart URL builders generate valid Chart.js configs and handle empty input", () => {
  assert.equal(buildSpendingPieChartUrl([], "2026-12"), "");
  assert.equal(buildBudgetBarChartUrl([], "2026-12"), "");

  const pieUrl = buildSpendingPieChartUrl([
    { category_name: "Ăn uống", total_amount: 3500000 },
    { category_name: "Mua sắm", total_amount: 1500000 },
  ], "2026-12");
  const pieCfg = parseQuickChartConfig(pieUrl);
  assert.equal(pieCfg.type, "doughnut");
  assert.deepEqual(pieCfg.data.labels, ["Ăn uống", "Mua sắm"]);
  assert.deepEqual(pieCfg.data.datasets[0].data, [3500000, 1500000]);

  const barUrl = buildBudgetBarChartUrl([
    { category_name: "Ăn uống", spent_amount: 4100000, monthly_limit: 5000000, alert_level: "warn_80" },
    { category_name: "Mua sắm", spent_amount: 2400000, monthly_limit: 2000000, alert_level: "over_100" },
  ], "2026-12");
  const barCfg = parseQuickChartConfig(barUrl);
  assert.equal(barCfg.type, "bar");
  assert.deepEqual(barCfg.data.labels, ["Ăn uống", "Mua sắm"]);
  assert.deepEqual(barCfg.data.datasets[0].backgroundColor, ["#f59e0b", "#ef4444"]);
});

test("handleDiscordButler summary formats Vietnamese VND breakdown with QuickChart pie embed.image", async () => {
  const queryPrimary = async (_env, sql, params) => {
    assert.match(sql, /FROM transactions/i);
    assert.deepEqual(params, ["2026-12"]);
    return [
      { category_name: "Ăn uống", total_amount: 1234567, txn_count: 8 },
      { category_name: "Di chuyển", total_amount: 765433, txn_count: 4 },
    ];
  };

  const embed = await handleDiscordButler({ queryPrimary }, {}, { action: "summary", month: "2026-12" });
  assert.equal(embed.title, "📊 Chi tiêu tháng 2026-12");
  assert.match(embed.description, /2\.000\.000 ₫/);
  assert.match(embed.description, /1\.234\.567 ₫/);
  assert.match(embed.description, /Ăn uống/);
  assert.ok(embed.image?.url?.startsWith("https://quickchart.io/chart?w=600&h=360&bkg=white&c="));
});

test("handleDiscordButler budget renders progress bars, alert icons and QuickChart bar chart", async () => {
  const queryPrimary = async (_env, sql) => {
    assert.match(sql, /FROM v_monthly_budget_status/i);
    return [
      { category_name: "Mua sắm", monthly_limit: 2000000, alert_pct: 80, spent_amount: 2400000, remaining_amount: -400000, usage_pct: 120, alert_level: "over_100" },
      { category_name: "Ăn uống", monthly_limit: 5000000, alert_pct: 80, spent_amount: 4100000, remaining_amount: 900000, usage_pct: 82, alert_level: "warn_80" },
      { category_name: "Di chuyển", monthly_limit: 1000000, alert_pct: 80, spent_amount: 500000, remaining_amount: 500000, usage_pct: 50, alert_level: "ok" },
    ];
  };

  const embed = await handleDiscordButler({ queryPrimary }, {}, { action: "budget", month: "2026-12" });
  assert.equal(embed.color, DISCORD_COLORS.danger);
  assert.match(embed.description, /\[██████\] 120% 🚨/);
  assert.match(embed.description, /\[█████░\] 82% ⚠️/);
  assert.match(embed.description, /\[███░░░\] 50% ✅/);
  assert.match(embed.description, /4\.100\.000 ₫ \/ 5\.000\.000 ₫/);
  assert.ok(embed.image?.url?.startsWith("https://quickchart.io/chart?w=600&h=360&bkg=white&c="));
});

test("handleDiscordButler set_budget validates inputs and upserts category_budgets", async () => {
  const calls = [];
  const queryPrimary = async (_env, sql, params) => {
    calls.push({ sql, params });
    return [];
  };

  const invalid = await handleDiscordButler({ queryPrimary }, {}, { action: "set_budget", category: "Ăn uống", limit: 0 });
  assert.equal(invalid.color, DISCORD_COLORS.warning);
  assert.equal(calls.length, 0);

  const ok = await handleDiscordButler({ queryPrimary }, {}, { action: "set_budget", category: "Ăn uống", limit: 5000000 });
  assert.equal(ok.color, DISCORD_COLORS.success);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO category_budgets/i);
  assert.equal(calls[0].params[1], "Ăn uống");
  assert.equal(calls[0].params[2], 5000000);
  assert.match(ok.description, /5\.000\.000 ₫/);
});

test("handleDiscordButler advisor uses Turso memories + cashback caps and supports AI + fallback", async () => {
  const queryPrimary = async (_env, sql) => {
    if (/FROM agent_memories/i.test(sql)) {
      return [{ scope: "cards", key: "dining", content: "Ưu tiên VIB Max cho ăn uống cuối tuần 10%" }];
    }
    if (/FROM v_card_cycle_cashback/i.test(sql)) {
      return [
        { account_name: "Vib Max", cycle_tag: "2026-12", spent_amount: 3000000, min_spend_needed: 0, remaining_cb_cap: 450000, max_cashback_cap: 600000 },
        { account_name: "VCB Visa Signature", cycle_tag: "2026-12", spent_amount: 1000000, min_spend_needed: 2000000, remaining_cb_cap: 300000, max_cashback_cap: 300000 },
      ];
    }
    return [];
  };

  let capturedMessages = null;
  const visionRouter = {
    callWithFallback: async (_env, opts) => {
      capturedMessages = opts.messages;
      return {
        provider: { name: "gemini", model: "gemini-2.5-flash" },
        latencyMs: 650,
        data: { choices: [{ message: { content: "Nên quẹt **Vib Max** (CB còn 450.000 ₫, ưu tiên ăn uống cuối tuần 10%)." } }] },
      };
    },
  };

  const aiEmbed = await handleDiscordButler(
    { queryPrimary, visionRouter },
    {},
    { action: "advisor", query: "đi ăn nhà hàng 1tr5" },
  );
  assert.match(aiEmbed.title, /Tư vấn thẻ: đi ăn nhà hàng 1tr5/);
  assert.match(aiEmbed.description, /Vib Max/);
  assert.match(aiEmbed.footer.text, /Memory: 1 • Thẻ: 2/);
  assert.match(capturedMessages[1].content, /Ưu tiên VIB Max/);
  assert.match(capturedMessages[1].content, /450\.000 ₫/);

  const fallbackEmbed = await handleDiscordButler(
    { queryPrimary },
    {},
    { action: "advisor", query: "mua sắm online" },
  );
  assert.match(fallbackEmbed.description, /Vib Max/);
  assert.match(fallbackEmbed.description, /450\.000 ₫/);
});
