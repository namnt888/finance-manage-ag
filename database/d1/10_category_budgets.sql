-- Milestone 3A: Personal Spending Butler — Category Budgets & Monthly Status View
-- SQLite / Turso (libSQL) compatible, idempotent migration.

CREATE TABLE IF NOT EXISTS category_budgets (
  id TEXT PRIMARY KEY,
  category_name TEXT NOT NULL UNIQUE,
  monthly_limit INTEGER NOT NULL,
  alert_pct INTEGER NOT NULL DEFAULT 80,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_category_budgets_active
  ON category_budgets (is_active, category_name);

CREATE VIEW IF NOT EXISTS v_monthly_budget_status AS
WITH monthly_spend AS (
  SELECT
    LOWER(TRIM(COALESCE(c.name, 'Khác'))) AS category_key,
    SUM(ABS(t.amount)) AS spent_amount
  FROM transactions t
  LEFT JOIN categories c ON c.id = t.category_id
  WHERE t.status = 'posted'
    AND t.type = 'expense'
    AND COALESCE(t.subtype, '') != 'repayment'
    AND t.cancelled_at IS NULL
    AND substr(t.occurred_at, 1, 7) = strftime('%Y-%m', 'now')
  GROUP BY LOWER(TRIM(COALESCE(c.name, 'Khác')))
)
SELECT
  b.id,
  b.category_name,
  b.monthly_limit,
  b.alert_pct,
  b.is_active,
  strftime('%Y-%m', 'now') AS month,
  CAST(ROUND(COALESCE(ms.spent_amount, 0)) AS INTEGER) AS spent_amount,
  CAST(ROUND(b.monthly_limit - COALESCE(ms.spent_amount, 0)) AS INTEGER) AS remaining_amount,
  CASE
    WHEN b.monthly_limit > 0 THEN ROUND(COALESCE(ms.spent_amount, 0) * 100.0 / b.monthly_limit, 1)
    ELSE 0.0
  END AS usage_pct,
  CASE
    WHEN b.monthly_limit > 0 AND COALESCE(ms.spent_amount, 0) >= b.monthly_limit THEN 'over_100'
    WHEN b.monthly_limit > 0 AND (COALESCE(ms.spent_amount, 0) * 100.0 / b.monthly_limit) >= b.alert_pct THEN 'warn_80'
    ELSE 'ok'
  END AS alert_level,
  b.updated_at
FROM category_budgets b
LEFT JOIN monthly_spend ms ON ms.category_key = LOWER(TRIM(b.category_name))
WHERE b.is_active = 1;
