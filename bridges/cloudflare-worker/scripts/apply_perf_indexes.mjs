import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client/web";
import { withTimeout } from "../src/core/timeout.mjs";

const MIGRATION_TARGET = "10_add_perf_indexes";

const STATEMENTS = [
  "CREATE INDEX IF NOT EXISTS idx_txn_status_account ON transactions(status, account_id, not_calculate_balance)",
  "CREATE INDEX IF NOT EXISTS idx_txn_status_person ON transactions(status, person_id, cancelled_at)",
  "CREATE INDEX IF NOT EXISTS idx_txn_status_cycle_account ON transactions(status, persisted_cycle_tag, account_id)",
  "DROP VIEW IF EXISTS v_account_available_balance",
  `CREATE VIEW v_account_available_balance AS
WITH account_txns AS (
  SELECT
    account_id,
    SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS own_income,
    SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS own_expense
  FROM transactions
  WHERE status = 'posted'
    AND COALESCE(not_calculate_balance, 0) = 0
  GROUP BY account_id
),
account_base AS (
  SELECT
    a.id AS account_id,
    a.name AS account_name,
    a.type,
    a.is_active,
    a.parent_id,
    COALESCE(a.parent_id, a.id) AS family_root_id,
    a.account_number,
    a.billing_day,
    a.payment_due_day,
    a.cashback_type,
    a.interest_config,
    COALESCE(a.initial_balance, 0) AS initial_balance,
    COALESCE(a.credit_limit, 0) AS own_credit_limit,
    COALESCE(at.own_income, 0) AS own_income,
    COALESCE(at.own_expense, 0) AS own_expense
  FROM accounts a
  LEFT JOIN account_txns at ON at.account_id = a.id
),
family_window AS (
  SELECT
    ab.*,
    COUNT(ab.account_id) OVER (PARTITION BY ab.family_root_id) AS member_count,
    SUM(ab.initial_balance) OVER (PARTITION BY ab.family_root_id) AS family_initial_balance,
    SUM(ab.own_income) OVER (PARTITION BY ab.family_root_id) AS family_income,
    SUM(ab.own_expense) OVER (PARTITION BY ab.family_root_id) AS family_expense
  FROM account_base ab
)
SELECT
  fw.account_id,
  fw.account_name,
  fw.type,
  fw.is_active,
  fw.parent_id,
  root.name AS family_root_name,
  (fw.member_count > 1) AS is_family,
  fw.account_number,
  fw.billing_day,
  fw.payment_due_day,
  fw.cashback_type,
  fw.interest_config,
  fw.own_credit_limit,
  COALESCE(root.credit_limit, 0) AS effective_credit_limit,
  CASE
    WHEN fw.type = 'credit_card' AND fw.own_credit_limit > 0 THEN
      fw.own_credit_limit - fw.own_expense + fw.own_income
    ELSE
      fw.initial_balance + fw.own_income - fw.own_expense
  END AS own_balance,
  CASE
    WHEN (fw.member_count > 1 OR fw.parent_id IS NOT NULL) AND root.type = 'credit_card' AND COALESCE(root.credit_limit, 0) > 0 THEN
      COALESCE(root.credit_limit, 0) - fw.family_expense + fw.family_income
    WHEN (fw.member_count > 1 OR fw.parent_id IS NOT NULL) AND root.type != 'credit_card' THEN
      fw.family_initial_balance + fw.family_income - fw.family_expense
    WHEN fw.type = 'credit_card' AND fw.own_credit_limit > 0 THEN
      fw.own_credit_limit - fw.own_expense + fw.own_income
    ELSE
      fw.initial_balance + fw.own_income - fw.own_expense
  END AS available_balance
FROM family_window fw
JOIN accounts root ON root.id = fw.family_root_id`,
];

export async function applyPerfIndexesMigration({
  env = process.env,
  clientFactory = createClient,
  logger = console,
  timeoutMs = 15000,
} = {}) {
  let client;
  try {
    const url = String(env.TURSO_DATABASE_URL || "").trim();
    const authToken = String(env.TURSO_AUTH_TOKEN || "").trim();
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error("MIGRATION_CONFIGURATION_ERROR"); }
    if (!authToken || !["libsql:", "https:"].includes(parsed.protocol) || !parsed.hostname) {
      throw new Error("MIGRATION_CONFIGURATION_ERROR");
    }
    client = clientFactory({ url, authToken });
    for (const sql of STATEMENTS) {
      await withTimeout(client.execute({ sql, args: [] }), timeoutMs);
    }
    logger.log(JSON.stringify({ status: "ok", migration_target: MIGRATION_TARGET, statements: STATEMENTS.length }));
    return true;
  } catch (error) {
    logger.error(JSON.stringify({ status: "error", migration_target: MIGRATION_TARGET, code: error?.message || "MIGRATION_ERROR" }));
    return false;
  } finally {
    try { if (client) client.close(); } catch {}
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!await applyPerfIndexesMigration()) process.exitCode = 1;
}
