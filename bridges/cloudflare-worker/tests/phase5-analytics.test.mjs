/**
 * Phase 5C characterization: one deterministic transcript of every fullpower operation (14 MCP read tools, write
 * validation and idempotency) against an in-memory SQLite/D1 double — never Live Turso, GAS, Telegram or a provider.
 * Each step records the result or error, every SQL statement verbatim with its parameters, and whether it wrote.
 * The golden was captured from the pre-split src/fullpower.mjs, so the extracted analytics/* modules must reproduce it
 * byte-for-byte (SQL text included, whitespace and all).
 * Regenerate deliberately (and review the diff) with: UPDATE_PHASE5_ANALYTICS_GOLDEN=1 node --test tests/phase5-analytics.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import * as analytics from "../src/analytics/index.mjs";
import { queryPrimary } from "../src/infrastructure/database/repository.mjs";
import { createD1Binding, createSchemaDatabase, stateFingerprint } from "./helpers/d1.mjs";

const { createFullPowerTools, runIdempotent, validateWriteArgs } = analytics;
const goldenPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/phase5-analytics-golden.json");
const updating = process.env.UPDATE_PHASE5_ANALYTICS_GOLDEN === "1";

const seed = `
INSERT INTO categories (id, code, name, type, is_active, mcc) VALUES
 ('cat-food','food','Food & Drink','expense',1,'5812'),
 ('cat-shop','shopping','Shopping','expense',1,NULL),
 ('cat-salary','salary','Salary','income',1,NULL),
 ('cat-transfer','internal_transfer','Internal Transfer','transfer',1,NULL),
 ('cat-ccpay','credit_pay','Credit Pay','income',1,NULL),
 ('cat-init','create_initial','Create Initial','income',1,NULL),
 ('cat-adjust','balance_adjustment','Balance Adjustment','income',1,NULL),
 ('cat-lend','lending','Lending','expense',1,NULL),
 ('cat-old','old_cat','Old Category','expense',0,NULL);
INSERT INTO accounts (id, name, type, initial_balance, is_active, credit_limit, parent_id) VALUES
 ('acc-acb','ACB Main','bank',1000000,1,0,NULL),
 ('acc-acb-jar','ACB Saving Jar','bank',200000,1,0,'acc-acb'),
 ('acc-vcb','Vcb Salad','bank',500000,1,0,NULL),
 ('acc-card','ACB Visa Card','credit_card',0,1,20000000,NULL),
 ('acc-card2','HSBC Live Plus','credit_card',0,1,10000000,NULL),
 ('acc-off','Closed Bank','bank',0,0,0,NULL),
 ('acc-neg','Overdrawn Wallet','bank',0,1,0,NULL);
INSERT INTO people (id, name, label) VALUES ('per-lam','Lam','Lam (cousin)'), ('per-tu','Tu',NULL);
INSERT INTO shops (id, name, is_active) VALUES ('shop-shopee','Shopee',1), ('shop-grab','Grab',1), ('shop-dead','Dead Shop',0);
INSERT INTO cashback_cycles (id, account_id, cycle_tag, spent_amount, virtual_profit, real_awarded, cb_min_spend, cb_max_budget) VALUES
 ('cc-1','acc-card','2026-11',0,150000,0,5000000,300000),
 ('cc-2','acc-card','2026-10',0,90000,90000,5000000,300000),
 ('cc-3','acc-card2','2026-11',0,20000,0,0,100000),
 ('cc-4','acc-card2','2026-08',0,5000,5000,0,100000);
INSERT INTO agent_aliases (alias, target_type, target_name, notes, updated_at) VALUES
 ('acb','account','ACB Main',NULL,'2026-10-01 00:00:00'),
 ('sh','shop','Shopee','learned','2026-10-02 00:00:00'),
 ('lam','person','Lam',NULL,'2026-10-03 00:00:00');
INSERT INTO transactions (id, amount, final_price, type, account_id, category_id, person_id, shop_id, shop_source, occurred_at,
  created_at, notes, status, subtype, debt_cycle_tag, persisted_cycle_tag, cashback_share_percent, cashback_share_fixed, not_calculate_balance) VALUES
 ('t-01',30000000,30000000,'income','acc-acb','cat-salary',NULL,NULL,NULL,'2026-06-05T09:00:00+07:00','2026-06-05 02:00:00','salary jun','posted',NULL,NULL,NULL,0,0,0),
 ('t-02',30000000,30000000,'income','acc-acb','cat-salary',NULL,NULL,NULL,'2026-09-05T09:00:00+07:00','2026-09-05 02:00:00','salary sep','posted',NULL,NULL,NULL,0,0,0),
 ('t-03',31000000,31000000,'income','acc-acb','cat-salary',NULL,NULL,NULL,'2026-10-05T09:00:00+07:00','2026-10-05 02:00:00','salary oct','posted',NULL,NULL,NULL,0,0,0),
 ('t-04',31000000,31000000,'income','acc-acb','cat-salary',NULL,NULL,NULL,'2026-11-05T09:00:00+07:00','2026-11-05 02:00:00','salary nov','posted',NULL,NULL,NULL,0,0,0),
 ('t-05',120000,120000,'expense','acc-acb','cat-food',NULL,'shop-grab','Grab Food','2026-09-30T23:59:59+07:00','2026-09-30 17:00:00','dinner boundary','posted',NULL,NULL,NULL,0,0,0),
 ('t-06',250000.555,250000.555,'expense','acc-card','cat-food',NULL,NULL,'grab food','2026-10-01T00:00:00+07:00','2026-10-01 00:00:00','lunch boundary','posted',NULL,NULL,'2026-10',0,0,0),
 ('t-07',1800000,1800000,'expense','acc-card','cat-shop',NULL,'shop-shopee','Shopee','2026-10-15T12:00:00+07:00','2026-10-15 05:00:00','shopee oct','posted',NULL,NULL,'2026-10',0,0,0),
 ('t-08',2200000,2200000,'expense','acc-card','cat-shop',NULL,'shop-shopee','Shopee','2026-11-10T12:00:00+07:00','2026-11-10 05:00:00','shopee nov','posted',NULL,NULL,'2026-11',0,0,0),
 ('t-09',450000,450000,'expense','acc-card2','cat-food',NULL,NULL,'  Highlands  ','2026-11-12T08:00:00+07:00','2026-11-12 01:00:00','coffee','posted',NULL,NULL,'2026-11',0,0,0),
 ('t-10',5000000,5000000,'transfer','acc-acb','cat-transfer',NULL,NULL,NULL,'2026-11-06T09:00:00+07:00','2026-11-06 02:00:00','to vcb','posted',NULL,NULL,NULL,0,0,0),
 ('t-11',2000000,2000000,'income','acc-card','cat-ccpay',NULL,NULL,NULL,'2026-11-20T09:00:00+07:00','2026-11-20 02:00:00','card payment','posted',NULL,NULL,NULL,0,0,0),
 ('t-12',3000000,2900000,'expense','acc-card','cat-lend','per-lam',NULL,NULL,'2026-10-20T10:00:00+07:00','2026-10-20 03:00:00','lend lam oct','posted',NULL,'2026-10','2026-10',2,40000,0),
 ('t-13',1000000,1000000,'income','acc-acb','cat-lend','per-lam',NULL,NULL,'2026-11-02T10:00:00+07:00','2026-11-02 03:00:00','lam repay','posted',NULL,'2026-10',NULL,0,0,0),
 ('t-14',800000,800000,'expense','acc-card2','cat-lend','per-tu',NULL,NULL,'2026-11-15T10:00:00+07:00','2026-11-15 03:00:00','lend tu','posted',NULL,'2026-11','2026-11',0,0,0),
 ('t-15',800000,800000,'income','acc-vcb','cat-lend','per-tu',NULL,NULL,'2026-11-18T10:00:00+07:00','2026-11-18 03:00:00','tu repay','posted',NULL,'2026-11',NULL,0,0,0),
 ('t-16',500000,500000,'expense','acc-acb',NULL,NULL,NULL,NULL,'2026-11-21T10:00:00+07:00','2026-11-21 03:00:00','uncategorized','posted',NULL,NULL,NULL,0,0,0),
 ('t-17',99000,99000,'expense','acc-acb','cat-food',NULL,NULL,NULL,'2026-12-01T10:00:00+07:00','2026-11-22 03:00:00','future dated','posted',NULL,NULL,NULL,0,0,0),
 ('t-18',777000,777000,'expense','acc-acb','cat-food',NULL,NULL,NULL,'2026-11-03T10:00:00+07:00','2026-11-03 03:00:00','draft ignored','draft',NULL,NULL,NULL,0,0,0),
 ('t-19',60000,60000,'expense','acc-acb','cat-adjust',NULL,NULL,NULL,'2026-11-04T10:00:00+07:00','2026-11-04 03:00:00','adjust','posted',NULL,NULL,NULL,0,0,0),
 ('t-20',100000,100000,'expense','acc-neg','cat-food',NULL,NULL,NULL,'2026-11-07T10:00:00+07:00','2026-11-07 03:00:00','overdraw','posted',NULL,NULL,NULL,0,0,0),
 ('t-21',350000,350000,'expense','acc-vcb','cat-old',NULL,NULL,NULL,'2026-08-10T10:00:00+07:00','2026-08-10 03:00:00','aug old cat','posted',NULL,NULL,NULL,0,0,0),
 ('t-22',40000,40000,'expense','acc-acb-jar','cat-food',NULL,NULL,NULL,'2026-11-08T10:00:00+07:00','2026-11-08 03:00:00','jar spend','posted',NULL,NULL,NULL,0,0,1),
 ('t-23',300000,330000,'expense','acc-vcb','cat-food',NULL,NULL,NULL,'2026-11-09T10:00:00+07:00','2026-11-09 03:00:00','final price diff','posted',NULL,NULL,NULL,0,0,0);
DELETE FROM transaction_audit_log;
INSERT INTO transaction_audit_log (id, operation, transaction_id, before_json, after_json, created_at) VALUES
 ('al-1','insert','t-04',NULL,'{"id":"t-04","amount":31000000}','2026-11-05 02:00:01'),
 ('al-2','update','t-08','{"amount":2000000}','{"amount":2200000}','2026-11-10 05:00:01'),
 ('al-3','delete','t-99','{"id":"t-99"}',NULL,'2026-11-11 05:00:01'),
 ('al-4','update','t-08','not-json','{"notes":"x"}','2026-11-12 05:00:01'),
 ('al-5','insert','t-16',NULL,'{"id":"t-16"}','2026-11-21 03:00:01');
INSERT INTO admin_audit_log (id, resource, record_id, action, before_json, after_json, reason, actor, created_at) VALUES
 ('ad-1','accounts','acc-acb','update','{"name":"ACB"}','{"name":"ACB Main"}','rename','gemini','2026-11-01 00:00:00'),
 ('ad-2','cashback_rules','cr-1','update','{"rate":0.1}','{"rate":0.15}','promo','cli','2026-11-02 00:00:00');
INSERT INTO finance_idempotency (operation, idempotency_key, state, response_json) VALUES
 ('submit_finance_transaction','stuck-key-0001','processing','{}');
`;

function setup() {
  const db = createSchemaDatabase([seed]);
  const DB = createD1Binding(db);
  const env = { DB_BACKEND: "d1", DB };
  const runtime = {
    activeDatabase: "turso",
    lastSuccessfulQueryAt: "2026-11-23T02:59:00.000Z",
    lastSuccessfulDatabase: "turso",
    lastError: null,
  };
  let probe = {};
  const deps = {
    config: { databaseStatus: () => ({ hasD1: true, readFallbackEnabled: true }) },
    queryNeon: queryPrimary,
    probeDatabase: async () => structuredClone(probe),
    runtime,
    getDbBackend: (e) => e.DB_BACKEND === "d1" ? "turso" : String(e.DB_BACKEND),
    bridgeVersion: "fixture-bridge",
    listToolNames: () => ["ping", "get_finance_snapshot", "get_finance_statistics"],
  };
  return { db, DB, env, runtime, deps, setProbe: (value) => { probe = value; }, tools: createFullPowerTools(deps) };
}

async function runTranscript() {
  const f = setup();
  const transcript = [];
  const step = async (name, run) => {
    const logStart = f.DB.log.length;
    const entry = { step: name };
    try {
      entry.result = (await run()) ?? null;
    } catch (error) {
      entry.error = { code: error?.code ?? null, message: String(error?.message ?? error) };
    }
    entry.statements = f.DB.log.slice(logStart).map((s) => ({ sql: s.sql, params: s.params, write: s.write }));
    transcript.push(entry);
  };
  const { handlers } = f.tools;
  const call = (tool, args = {}) => handlers[tool](f.env, args);

  transcript.push({ step: "module exports", result: Object.keys(analytics).sort() });
  transcript.push({ step: "tool definitions", result: f.tools.tools, handlers: Object.keys(handlers) });

  // Diagnostics: ping and database status across primary, fallback and outage probes.
  await step("ping", async () => {
    const result = await call("ping");
    return { ...result, duration_ms: typeof result.duration_ms };
  });
  f.setProbe({ active_database: "turso", connection_status: "connected", migration_tables: ["transactions", "admin_audit_log", "finance_idempotency", "transaction_audit_log", "reconciliation_checkpoints", "account_relationships"], transaction_columns: ["id", "idempotency_key"], latency_ms: 12, db_ms: 10, duration_ms: 14 });
  await step("database status turso primary", () => call("get_finance_database_status"));
  f.runtime.lastError = { code: "TURSO_TIMEOUT", at: "2026-11-23T02:58:00.000Z" };
  f.setProbe({ active_database: "d1", connection_status: "fallback", primary_error: "TURSO_TIMEOUT", migration_tables: ["transactions", "admin_audit_log"], transaction_columns: ["id"], latency_ms: 30, db_ms: 25, duration_ms: 40 });
  await step("database status d1 fallback", () => call("get_finance_database_status"));
  f.setProbe({ active_database: null, connection_status: "unavailable", primary_error: "TURSO_DOWN", fallback_error: "D1_DOWN", migration_tables: [], transaction_columns: null, latency_ms: null, db_ms: null, duration_ms: 50 });
  await step("database status outage", () => call("get_finance_database_status"));
  f.setProbe({ active_database: null, connection_status: "unavailable", migration_tables: [], latency_ms: null, db_ms: null, duration_ms: 5 });
  await step("database status outage without codes", () => call("get_finance_database_status"));
  f.runtime.lastError = null;

  // Ledger statistics and catalog lookups.
  await step("statistics", () => call("get_finance_statistics"));
  await step("categories default", () => call("get_finance_categories"));
  await step("categories filter + inactive + limit", () => call("get_finance_categories", { category_name: " FOOD ", include_inactive: true, limit: "2" }));
  await step("categories include inactive", () => call("get_finance_categories", { include_inactive: true, limit: 9999 }));
  await step("shops default", () => call("get_finance_shops"));
  await step("shops filter", () => call("get_finance_shops", { shop_name: "grab", limit: 0 }));
  await step("aliases default", () => call("get_finance_aliases"));
  await step("aliases filter + type", () => call("get_finance_aliases", { alias: "S", target_type: " Shop ", limit: 1 }));

  // Reconciliation: integrity counters, flagged accounts, filters and limits.
  await step("reconciliation default", () => call("get_finance_reconciliation"));
  await step("reconciliation include_ok limit", () => call("get_finance_reconciliation", { include_ok: true, limit: 3 }));
  await step("reconciliation account_name partial", () => call("get_finance_reconciliation", { account_name: "acb", include_ok: true }));
  await step("reconciliation account_name exact", () => call("get_finance_reconciliation", { account_name: "acb main", exact_match: true, include_ok: true }));
  await step("reconciliation account_id wins", () => call("get_finance_reconciliation", { account_id: " acc-neg ", account_name: "acb" }));

  // Audit logs: sources, filters, pagination and validation errors.
  await step("audit default", () => call("get_finance_audit_logs"));
  await step("audit transaction filters", () => call("get_finance_audit_logs", { transaction_id: "t-08", operation: " UPDATE ", from_date: "2026-11-10", to_date: "2026-11-12" }));
  await step("audit pagination", () => call("get_finance_audit_logs", { limit: 2, offset: 1 }));
  await step("audit pagination last page", () => call("get_finance_audit_logs", { limit: 2, offset: 4 }));
  await step("audit admin", () => call("get_finance_audit_logs", { source: "ADMIN", limit: 1, offset: 1 }));
  await step("audit all", () => call("get_finance_audit_logs", { source: "all", limit: 500, offset: -3 }));
  await step("audit invalid source", () => call("get_finance_audit_logs", { source: "gas" }));
  await step("audit invalid operation", () => call("get_finance_audit_logs", { operation: "merge" }));
  await step("audit invalid date", () => call("get_finance_audit_logs", { from_date: "2026-02-30" }));

  // Monthly summary: default window, explicit dates, aliases, filters and validation.
  await step("monthly default 6 months", () => call("get_finance_monthly_summary"));
  await step("monthly months 3", () => call("get_finance_monthly_summary", { months: 3 }));
  await step("monthly months clamp", () => call("get_finance_monthly_summary", { months: 99 }));
  await step("monthly explicit dates boundary", () => call("get_finance_monthly_summary", { start_date: "2026-09-30", end_date: "2026-10-01" }));
  await step("monthly from/to aliases", () => call("get_finance_monthly_summary", { from_date: "2026-10-01", to_date: "2026-11-30" }));
  await step("monthly end only", () => call("get_finance_monthly_summary", { end_date: "2026-11-30" }));
  await step("monthly start only", () => call("get_finance_monthly_summary", { start_date: "2026-11-01" }));
  await step("monthly include_internal", () => call("get_finance_monthly_summary", { months: 1, include_internal: true }));
  await step("monthly custom exclusions", () => call("get_finance_monthly_summary", { months: 1, exclude_category_codes: [" FOOD ", "", "credit_pay"] }));
  await step("monthly empty exclusions", () => call("get_finance_monthly_summary", { months: 1, exclude_category_codes: [] }));
  await step("monthly account partial", () => call("get_finance_monthly_summary", { months: 6, account_name: "acb" }));
  await step("monthly account exact", () => call("get_finance_monthly_summary", { months: 6, account_name: "ACB MAIN", exact_match: true }));
  await step("monthly account_id", () => call("get_finance_monthly_summary", { months: 6, account_id: "acc-card" }));
  await step("monthly served by d1", async () => {
    f.runtime.activeDatabase = "d1";
    try { return await call("get_finance_monthly_summary", { months: 1 }); } finally { f.runtime.activeDatabase = "turso"; }
  });
  await step("monthly invalid format", () => call("get_finance_monthly_summary", { start_date: "2026/11/01" }));
  await step("monthly invalid date", () => call("get_finance_monthly_summary", { end_date: "2026-11-31" }));
  await step("monthly start after end", () => call("get_finance_monthly_summary", { start_date: "2026-11-02", end_date: "2026-11-01" }));

  // Category summary.
  await step("category default", () => call("get_finance_category_summary"));
  await step("category income", () => call("get_finance_category_summary", { months: 6, type: "Income" }));
  await step("category all limit", () => call("get_finance_category_summary", { months: 6, type: "all", limit: 2 }));
  await step("category include_internal", () => call("get_finance_category_summary", { start_date: "2026-11-01", end_date: "2026-11-30", include_internal: true }));
  await step("category invalid type", () => call("get_finance_category_summary", { type: "transfer" }));

  // Account summary.
  await step("account default", () => call("get_finance_account_summary"));
  await step("account months 6 partial", () => call("get_finance_account_summary", { months: 6, account_name: "acb" }));
  await step("account empty period", () => call("get_finance_account_summary", { start_date: "2025-01-01", end_date: "2025-01-31" }));

  // Person debts.
  await step("debts default", () => call("get_finance_person_debts"));
  await step("debts include_settled", () => call("get_finance_person_debts", { include_settled: true }));
  await step("debts person + cycle", () => call("get_finance_person_debts", { person_name: "cousin", cycle_tag: "2026-10" }));
  await step("debts invalid cycle", () => call("get_finance_person_debts", { cycle_tag: "2026-1" }));

  // Cashback summary.
  await step("cashback default", () => call("get_finance_cashback_summary"));
  await step("cashback cycle", () => call("get_finance_cashback_summary", { cycle_tag: "2026-11" }));
  await step("cashback months + account", () => call("get_finance_cashback_summary", { months: 6, account_name: "hsbc" }));
  await step("cashback months clamp", () => call("get_finance_cashback_summary", { months: 0 }));
  await step("cashback invalid cycle", () => call("get_finance_cashback_summary", { cycle_tag: "Nov" }));

  // Spending trends.
  await step("trends default", () => call("get_finance_spending_trends"));
  await step("trends by account top 2", () => call("get_finance_spending_trends", { months: 3, group_by: "Account", top: 2 }));
  await step("trends top clamp", () => call("get_finance_spending_trends", { months: 3, top: 0 }));
  await step("trends top above max", () => call("get_finance_spending_trends", { months: 6, top: 50 }));
  await step("trends explicit dates", () => call("get_finance_spending_trends", { start_date: "2026-09-30", end_date: "2026-11-30", include_internal: true }));
  await step("trends invalid group", () => call("get_finance_spending_trends", { group_by: "shop" }));

  // Write validation: every tool branch and error code.
  const validate = (toolName, args) => validateWriteArgs(queryPrimary, f.env, toolName, args);
  await step("validate submit ok", () => validate("submit_finance_transaction", { amount: 1000, type: "Expense", account_name: "acb main", category_name: "food", idempotency_key: "fixture-key-001" }));
  await step("validate submit transfer ok", () => validate("submit_finance_transaction", { amount: 1000, type: "transfer", account_name: "ACB Main", target_account_name: "Vcb Salad", category_name: "Internal Transfer" }));
  await step("validate submit transfer to_account_id", () => validate("submit_finance_transaction", { amount: 1000, type: "transfer", account_name: "ACB Main", to_account_id: " acc-vcb ", category_name: "internal_transfer" }));
  await step("validate submit transfer bad target id", () => validate("submit_finance_transaction", { amount: 1000, type: "transfer", account_name: "ACB Main", to_account_id: "nope", category_name: "Internal Transfer" }));
  await step("validate submit transfer wrong category", () => validate("submit_finance_transaction", { amount: 1000, type: "transfer", account_name: "ACB Main", target_account_name: "Vcb Salad", category_name: "Food & Drink" }));
  await step("validate submit amount zero", () => validate("submit_finance_transaction", { amount: 0, type: "expense", account_name: "ACB Main", category_name: "food" }));
  await step("validate submit amount huge", () => validate("submit_finance_transaction", { amount: 2e13, type: "expense", account_name: "ACB Main", category_name: "food" }));
  await step("validate submit bad type", () => validate("submit_finance_transaction", { amount: 1, type: "refund", account_name: "ACB Main", category_name: "food" }));
  await step("validate submit bad key", () => validate("submit_finance_transaction", { amount: 1, type: "expense", account_name: "ACB Main", category_name: "food", idempotency_key: "short" }));
  await step("validate submit missing account", () => validate("submit_finance_transaction", { amount: 1, type: "expense", category_name: "food" }));
  await step("validate submit unknown account", () => validate("submit_finance_transaction", { amount: 1, type: "expense", account_name: "Nope", category_name: "food" }));
  await step("validate submit unknown category", () => validate("submit_finance_transaction", { amount: 1, type: "expense", account_name: "ACB Main", category_name: "Nope" }));
  await step("validate submit category by id", () => validate("submit_finance_transaction", { amount: 1, type: "income", account_name: "ACB Main", category_name: "cat-salary" }));
  await step("validate seal by id", () => validate("seal_account_reconciliation", { account_id: "acc-acb", verified_available_balance: "100", reconciled_by: "cli" }));
  await step("validate seal unknown id", () => validate("seal_account_reconciliation", { account_id: "nope", verified_available_balance: 1, reconciled_by: "cli" }));
  await step("validate seal by name confirm key", () => validate("seal_account_reconciliation", { account_name: "ACB Main", verified_available_balance: 0, reconciled_by: "cli", confirm: true, idempotency_key: "seal-key-0001" }));
  await step("validate seal bad balance", () => validate("seal_account_reconciliation", { account_name: "ACB Main", verified_available_balance: "abc", reconciled_by: "cli" }));
  await step("validate seal missing reconciled_by", () => validate("seal_account_reconciliation", { account_name: "ACB Main", verified_available_balance: 1, reconciled_by: "  " }));
  await step("validate batch ok + cache", () => validate("submit_finance_transactions_batch", { idempotency_key: "batch-key-0001", transactions: [
    { amount: 1, type: "expense", account_name: "ACB Main", category: "food" },
    { amount: 2, type: "expense", account_name: "acb main", category_name: "FOOD", idempotency_key: "item-key-0001" },
    { amount: 3, type: "transfer", account_name: "ACB Main", target_account_name: "Vcb Salad", category_name: "Internal Transfer" },
    { amount: 4, type: "transfer", account_name: "ACB Main", to_account_id: "acc-vcb", category_name: "internal transfer" },
  ] }));
  await step("validate batch empty", () => validate("submit_finance_transactions_batch", { transactions: [] }));
  await step("validate batch too many", () => validate("submit_finance_transactions_batch", { transactions: Array.from({ length: 101 }, () => ({})) }));
  await step("validate batch missing category", () => validate("submit_finance_transactions_batch", { transactions: [{ amount: 1, type: "expense", account_name: "ACB Main" }] }));
  await step("validate batch bad item key", () => validate("submit_finance_transactions_batch", { transactions: [{ amount: 1, type: "expense", account_name: "ACB Main", category_name: "food", idempotency_key: "bad key!" }] }));
  await step("validate batch null item", () => validate("submit_finance_transactions_batch", { transactions: [null] }));
  await step("validate batch bad target id", () => validate("submit_finance_transactions_batch", { transactions: [{ amount: 1, type: "transfer", account_name: "ACB Main", to_account_id: "nope", category_name: "Internal Transfer" }] }));
  await step("validate batch transfer wrong category", () => validate("submit_finance_transactions_batch", { transactions: [{ amount: 1, type: "transfer", account_name: "ACB Main", target_account_name: "Vcb Salad", category_name: "food" }] }));
  await step("validate update by id", () => validate("update_finance_transaction", { txn_id: "t-01", changes: { amount: 5, final_price: 0, type: "income", category_name: "salary", account_name: "ACB Main", target_account_name: "Vcb Salad", persisted_cycle_tag: "2026-11", debt_cycle_tag: "", cashback_share_percent: 0, cashback_share_fixed: "10" } }));
  await step("validate update root fields", () => validate("update_finance_transaction", { notes: "salary", amount: null, final_price: null, type: null, persisted_cycle_tag: null }));
  await step("validate update no resolver", () => validate("update_finance_transaction", { changes: { amount: 5 } }));
  await step("validate update bad amount", () => validate("update_finance_transaction", { txn_id: "t-01", changes: { amount: -1 } }));
  await step("validate update bad final_price", () => validate("update_finance_transaction", { txn_id: "t-01", final_price: -1 }));
  await step("validate update bad type", () => validate("update_finance_transaction", { txn_id: "t-01", changes: { type: "gift" } }));
  await step("validate update unknown category", () => validate("update_finance_transaction", { txn_id: "t-01", changes: { category_name: "Nope" } }));
  await step("validate update unknown target", () => validate("update_finance_transaction", { txn_id: "t-01", target_account_name: "Nope" }));
  await step("validate update bad cycle", () => validate("update_finance_transaction", { txn_id: "t-01", changes: { debt_cycle_tag: "2026/11" } }));
  await step("validate update bad cashback", () => validate("update_finance_transaction", { txn_id: "t-01", changes: { cashback_share_percent: -1 } }));
  await step("validate update changes override root", () => validate("update_finance_transaction", { txn_id: "t-01", amount: -1, changes: { amount: 10 } }));
  await step("validate delete by id", () => validate("delete_finance_transaction", { txn_id: "t-01" }));
  await step("validate delete ids", () => validate("delete_finance_transaction", { txn_ids: ["t-01", "t-02"] }));
  await step("validate delete empty ids", () => validate("delete_finance_transaction", { txn_ids: [] }));
  await step("validate delete too many ids", () => validate("delete_finance_transaction", { txn_ids: Array.from({ length: 101 }, (_, i) => `t-${i}`) }));
  await step("validate delete resolver", () => validate("delete_finance_transaction", { keyword: "shopee" }));
  await step("validate delete no resolver", () => validate("delete_finance_transaction", {}));
  await step("validate unknown tool", () => validate("get_finance_snapshot", { anything: true }));

  // Idempotency: claim, replay, conflicts, failures and persistence fallback.
  const idem = (operation, args, execute, query = queryPrimary) => runIdempotent(query, f.env, operation, args, execute);
  await step("idempotency without key", () => idem("op", { a: 1 }, async () => ({ ok: true })));
  await step("idempotency empty key scalar", () => idem("op", { idempotency_key: "" }, async () => 7));
  await step("idempotency invalid key", () => idem("op", { idempotency_key: "bad key" }, async () => ({ ok: true })));
  await step("idempotency first run", () => idem("submit_finance_transaction", { idempotency_key: " fixture-key-1001 ", amount: 5, nested: { b: 2, a: 1 } },
    async (persist) => { const receipt = { id: "txn-fixture-1", status: "posted" }; await persist(receipt); return { ...receipt, account: "ACB Main" }; }));
  await step("idempotency replay same payload", () => idem("submit_finance_transaction", { amount: 5, nested: { a: 1, b: 2 }, idempotency_key: "fixture-key-1001" },
    async () => { throw new Error("must not execute"); }));
  await step("idempotency key reused", () => idem("submit_finance_transaction", { idempotency_key: "fixture-key-1001", amount: 6 }, async () => ({ ok: true })));
  await step("idempotency in progress", () => idem("submit_finance_transaction", { idempotency_key: "stuck-key-0001" }, async () => ({ ok: true })));
  await step("idempotency execute fails before commit", () => idem("submit_finance_transactions_batch", { idempotency_key: "fixture-key-1002" },
    async () => { throw Object.assign(new Error("boom"), { code: "DATABASE_ERROR" }); }));
  await step("idempotency retry after failure", () => idem("submit_finance_transactions_batch", { idempotency_key: "fixture-key-1002" },
    async () => ({ results: [{ transaction: { id: "txn-batch-1" } }] })));
  await step("idempotency write outcome unknown", () => idem("update_finance_transaction", { idempotency_key: "fixture-key-1003" },
    async () => { throw Object.assign(new Error("lost ack"), { writeOutcomeUnknown: true }); }));
  await step("idempotency after outcome unknown", () => idem("update_finance_transaction", { idempotency_key: "fixture-key-1003" }, async () => ({ ok: true })));
  await step("idempotency post-commit failure", () => idem("delete_finance_transaction", { idempotency_key: "fixture-key-1004" },
    async (persist) => { await persist({ deleted_backup: { id: "t-old" }, post_commit_warnings: ["gas_timeout"] }); throw new Error("sheet failed"); }));
  await step("idempotency receipt ids", async () => {
    const shapes = [{ transaction: { id: "a" } }, { after: { id: "b" } }, { backup: { id: "c" } }, { nothing: true }];
    const out = [];
    for (let i = 0; i < shapes.length; i += 1) out.push(await idem("op_shapes", { idempotency_key: `shape-key-000${i}` }, async () => shapes[i]));
    return out;
  });
  await step("idempotency persist failure", () => {
    let failures = 0;
    const flaky = async (env, sql, params) => {
      if (/UPDATE public\.finance_idempotency/.test(sql)) { failures += 1; throw new Error(`persist ${failures}`); }
      return queryPrimary(env, sql, params);
    };
    return idem("op_persist", { idempotency_key: "fixture-key-1005" }, async () => "scalar", flaky);
  });
  await step("idempotency persist recovers on retry", () => {
    let failures = 0;
    const flaky = async (env, sql, params) => {
      if (/UPDATE public\.finance_idempotency/.test(sql) && failures === 0) { failures += 1; throw new Error("persist once"); }
      return queryPrimary(env, sql, params);
    };
    return idem("op_persist", { idempotency_key: "fixture-key-1006" }, async () => ({ id: "txn-retry" }), flaky);
  });
  await step("idempotency race replay", () => {
    let selects = 0;
    const racing = async (env, sql, params) => {
      if (/^SELECT state/.test(sql) && selects++ === 0) return [];
      return queryPrimary(env, sql, params);
    };
    return idem("submit_finance_transaction", { idempotency_key: "fixture-key-1001", amount: 5, nested: { a: 1, b: 2 } }, async () => ({ ok: false }), racing);
  });
  await step("idempotency race unclaimable", () => {
    const empty = async (env, sql, params) => (/^SELECT state|INSERT INTO public\.finance_idempotency/.test(sql) ? [] : queryPrimary(env, sql, params));
    return idem("op_race", { idempotency_key: "fixture-key-1007" }, async () => ({ ok: true }), empty);
  });
  transcript.push({ step: "final idempotency state", result: f.db.prepare(
    "SELECT operation, idempotency_key, state, transaction_id, response_json FROM finance_idempotency ORDER BY operation, idempotency_key").all().map((r) => ({ ...r })) });
  f.db.close();
  // MCP responses are JSON on the wire, so compare the serialized form (undefined fields drop out).
  return JSON.parse(JSON.stringify(transcript));
}

before(() => mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-23T10:00:00+07:00") }));
after(() => mock.timers.reset());

test("fullpower analytics transcript matches the pre-split golden byte-for-byte", async () => {
  const transcript = await runTranscript();
  if (updating) {
    fs.writeFileSync(goldenPath, `${JSON.stringify(transcript, null, 2)}\n`);
    return;
  }
  const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8"));
  assert.equal(transcript.length, golden.length, "transcript step count changed");
  for (let i = 0; i < golden.length; i += 1) assert.deepEqual(transcript[i], golden[i], `step "${golden[i].step}" diverged`);
});

test("analytics transcript covers totals, boundaries, pagination and read-only behaviour", () => {
  const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8"));
  const byStep = new Map(golden.map((entry) => [entry.step, entry]));
  const readOnly = [...byStep.keys()].filter((name) => !name.startsWith("idempotency") && !name.startsWith("final") && byStep.get(name).statements);
  assert.ok(readOnly.length >= 70);
  for (const name of readOnly) assert.ok(byStep.get(name).statements.every((s) => !s.write), `${name} wrote`);
  assert.deepEqual(byStep.get("tool definitions").handlers, ["ping", "get_finance_database_status", "get_finance_statistics",
    "get_finance_categories", "get_finance_shops", "get_finance_aliases", "get_finance_reconciliation", "get_finance_audit_logs",
    "get_finance_monthly_summary", "get_finance_category_summary", "get_finance_account_summary", "get_finance_person_debts",
    "get_finance_cashback_summary", "get_finance_spending_trends"]);
  assert.deepEqual(byStep.get("module exports").result, ["BridgeError", "MIGRATION_VERSION", "SCHEMA_VERSION", "createFullPowerTools", "runIdempotent", "validateWriteArgs"]);
  const boundary = byStep.get("monthly explicit dates boundary").result;
  assert.deepEqual(boundary.breakdown.map((row) => row.month), ["2026-09", "2026-10"]);
  assert.equal(byStep.get("monthly default 6 months").result.period.start_date, "2026-06-01");
  assert.equal(byStep.get("monthly default 6 months").result.period.end_date, "2026-11-30");
  assert.equal(byStep.get("monthly served by d1").result.data_completeness.served_by, "d1");
  assert.equal(byStep.get("audit pagination").result.transaction_audit.has_more, true);
  assert.equal(byStep.get("audit pagination last page").result.transaction_audit.has_more, false);
  assert.equal(byStep.get("statistics").result.transactions.total_count, 23);
  assert.equal(byStep.get("database status d1 fallback").result.is_fallback_active, true);
  assert.equal(byStep.get("idempotency replay same payload").result.idempotent_replay, true);
  assert.equal(byStep.get("idempotency key reused").error.code, "IDEMPOTENCY_KEY_REUSED");
  assert.equal(byStep.get("idempotency in progress").error.code, "IDEMPOTENCY_IN_PROGRESS");
  assert.equal(byStep.get("idempotency write outcome unknown").error.code, "WRITE_OUTCOME_UNKNOWN");
  assert.equal(byStep.get("idempotency persist failure").result.idempotency_persisted, false);
  for (const name of ["validate submit ok", "validate batch ok + cache", "validate update by id", "validate delete ids"]) {
    assert.equal(byStep.get(name).error, undefined, name);
  }
});

test("analytics reads leave the database state unchanged", async () => {
  const f = setup();
  const before = stateFingerprint(f.db);
  for (const [name, handler] of Object.entries(f.tools.handlers)) {
    if (name === "get_finance_database_status") continue;
    await handler(f.env, { months: 6, include_ok: true, include_settled: true, source: "all" });
  }
  assert.equal(stateFingerprint(f.db), before);
  assert.ok(f.DB.log.length > 20);
  assert.ok(f.DB.log.every((entry) => !entry.write));
  f.db.close();
});
