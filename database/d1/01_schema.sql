-- ============================================================================
-- finance-manage-ag: Cloudflare D1 (SQLite) Schema & Views
-- 1:1 Parity with Neon PostgreSQL (database/schema/01_tables.sql & 02_views.sql)
-- ============================================================================

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  initial_balance REAL DEFAULT 0,
  cashback_policy TEXT,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  parent_id TEXT,
  credit_limit REAL DEFAULT 0,
  status TEXT DEFAULT 'active',
  image_url TEXT,
  cashback_type TEXT DEFAULT 'standard',
  billing_day INTEGER,
  payment_due_day INTEGER,
  receiver_name TEXT,
  account_number TEXT,
  bank_receive TEXT,
  bank_number TEXT,
  is_salary_account INTEGER DEFAULT 0,
  last_salary_amount REAL DEFAULT 0,
  initial_quantity REAL,
  initial_unit TEXT,
  sheet_full_img TEXT,
  is_mom_salary_account INTEGER DEFAULT 0,
  annual_fee REAL DEFAULT 0,
  interest_config TEXT,
  fx_fee_rate REAL,
  fx_fee_on_refund INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS account_relationships (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  related_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  label TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(account_id, related_account_id, relation_type)
);

CREATE INDEX IF NOT EXISTS idx_account_relationships_account
  ON account_relationships(account_id, relation_type);
CREATE INDEX IF NOT EXISTS idx_account_relationships_related
  ON account_relationships(related_account_id, relation_type);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  code TEXT,
  name TEXT NOT NULL,
  type TEXT,
  parent_id TEXT,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  image_url TEXT,
  mcc TEXT
);

INSERT INTO categories (id, code, name, type, is_active)
VALUES ('b1000000-0000-4000-8000-000000000001', 'balance_adjustment', 'Balance Adjustment', 'system', 1)
ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  image_url TEXT
);

CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  label TEXT,
  image_url TEXT,
  sheet_url TEXT,
  has_electricity INTEGER DEFAULT 0,
  has_water INTEGER DEFAULT 0,
  repay_account_id TEXT,
  is_favorite INTEGER DEFAULT 0,
  sheet_show_bank_account INTEGER DEFAULT 0,
  sheet_show_qr_image INTEGER DEFAULT 0,
  sheet_mode TEXT DEFAULT 'cycle',
  sheet_year_url TEXT,
  disable_installment_gen INTEGER DEFAULT 0,
  sheet_receipt_info TEXT,
  balance_tolerance REAL
);

CREATE TABLE IF NOT EXISTS cashback_rules (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  category_id TEXT,
  rate REAL DEFAULT 0,
  fixed_amount REAL DEFAULT 0,
  max_budget REAL,
  created_at TEXT DEFAULT (datetime('now')),
  is_excluded INTEGER DEFAULT 0,
  merchant_match TEXT,
  min_cycle_spend REAL DEFAULT 0,
  exclude_mcc TEXT,
  sub_caps TEXT DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS cashback_cycles (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  cycle_tag TEXT NOT NULL,
  spent_amount REAL DEFAULT 0,
  virtual_profit REAL DEFAULT 0,
  real_awarded REAL DEFAULT 0,
  status TEXT DEFAULT 'open',
  cb_min_spend REAL DEFAULT 0,
  cb_max_budget REAL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  amount REAL NOT NULL,
  type TEXT NOT NULL,
  account_id TEXT,
  category_id TEXT,
  person_id TEXT,
  occurred_at TEXT DEFAULT (datetime('now')),
  notes TEXT,
  raw_input TEXT,
  status TEXT DEFAULT 'posted',
  created_at TEXT DEFAULT (datetime('now')),
  persisted_cycle_tag TEXT,
  cashback_share_percent REAL DEFAULT 0,
  cashback_share_fixed REAL DEFAULT 0,
  shop_id TEXT,
  shop_source TEXT,
  subtype TEXT,
  debt_cycle_tag TEXT,
  from_account_id TEXT,
  final_price REAL,
  recon TEXT,
  recon_status TEXT DEFAULT 'unreconciled',
  reconciled_at TEXT,
  reconciled_by TEXT,
  recon_checkpoint_id TEXT,
  not_calculate_balance INTEGER DEFAULT 0,
  is_sync_sheet INTEGER DEFAULT 1,
  cancelled_at TEXT,
  idempotency_key TEXT UNIQUE,
  settlement_stage TEXT NOT NULL DEFAULT 'none' CHECK (settlement_stage IN ('none', 'disbursed_pending_paid', 'confirmed_paid')),
  confirmed_paid_at TEXT,
  settlement_ref TEXT
);

CREATE INDEX IF NOT EXISTS idx_transactions_duplicate_guard
  ON transactions(account_id, type, amount, occurred_at, notes, status, created_at);

CREATE TABLE IF NOT EXISTS reconciliation_checkpoints (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  cluster_key TEXT,
  checkpoint_at TEXT NOT NULL,
  anchor_txn_id TEXT,
  verified_available_balance REAL,
  verified_utilized_debt REAL,
  verified_own_balance REAL,
  reconciled_by TEXT NOT NULL,
  is_locked INTEGER DEFAULT 1,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_checkpoints_account_at
  ON reconciliation_checkpoints(account_id, checkpoint_at DESC);
CREATE INDEX IF NOT EXISTS idx_reconciliation_checkpoints_cluster_at
  ON reconciliation_checkpoints(cluster_key, checkpoint_at DESC);

CREATE TABLE IF NOT EXISTS cashback_entries (
  id TEXT PRIMARY KEY,
  transaction_id TEXT,
  account_id TEXT,
  amount REAL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  mode TEXT NOT NULL DEFAULT 'unknown'
);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT,
  price_per_cycle REAL DEFAULT 0,
  total_slots INTEGER DEFAULT 1,
  is_active INTEGER DEFAULT 1,
  account_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  service_id TEXT,
  person_id TEXT,
  account_id TEXT,
  slot_number INTEGER DEFAULT 1,
  next_due TEXT,
  prepaid_until TEXT,
  is_active INTEGER DEFAULT 1,
  last_synced_at TEXT,
  is_synced INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  name TEXT,
  source_account_id TEXT,
  month_year TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS batch_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT,
  target_account_id TEXT,
  cleared_account_id TEXT,
  phase_name TEXT,
  receiver_name TEXT,
  bank_code TEXT,
  bank_number TEXT,
  amount REAL DEFAULT 0,
  status TEXT DEFAULT 'pending',
  note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bank_mappings (
  bank_code TEXT PRIMARY KEY,
  short_name TEXT,
  mbb_name TEXT,
  vib_name TEXT,
  aliases TEXT DEFAULT '[]',
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS batch_export_profiles (
  bank_type TEXT PRIMARY KEY,
  template_path TEXT NOT NULL,
  template_sha256 TEXT NOT NULL,
  profile_version INTEGER NOT NULL DEFAULT 1,
  target_sheet_xml TEXT NOT NULL,
  header_row INTEGER NOT NULL,
  start_row INTEGER NOT NULL,
  bank_name_field TEXT NOT NULL,
  columns_json TEXT NOT NULL,
  note_template TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS batch_export_bank_mappings (
  export_bank_type TEXT NOT NULL,
  bank_code TEXT NOT NULL,
  display_name TEXT NOT NULL,
  bank_id INTEGER,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (export_bank_type, bank_code)
);

CREATE TABLE IF NOT EXISTS batch_export_sheet_profiles (
  bank_type TEXT PRIMARY KEY,
  sheet_name TEXT NOT NULL,
  data_start_row INTEGER NOT NULL,
  columns_json TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS deploy_configs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  person_id TEXT,
  sheet_url TEXT,
  spreadsheet_url TEXT,
  config_json TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS telegram_sessions (
  chat_id TEXT PRIMARY KEY,
  history TEXT DEFAULT '[]',
  pending_action TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS card_autopay_cycles (
  id TEXT PRIMARY KEY,
  cycle_month TEXT NOT NULL,
  cluster_key TEXT NOT NULL,
  cluster_name TEXT NOT NULL,
  source_bank_id TEXT,
  payment_due_day INTEGER NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'missing_batch',
  total_amount REAL DEFAULT 0,
  funded_confirmed_at TEXT,
  completed_at TEXT,
  last_notified_stage TEXT,
  export_bank TEXT,
  archived_at TEXT,
  archive_note TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(cycle_month, cluster_key)
);

CREATE TABLE IF NOT EXISTS card_autopay_items (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL,
  card_account_id TEXT NOT NULL,
  statement_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  bank_out_txn_id TEXT,
  card_in_txn_id TEXT,
  settlement_source TEXT,
  settled_amount REAL,
  settled_at TEXT,
  settlement_note TEXT,
  reference_txn_id TEXT,
  archived_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(cycle_id, card_account_id)
);

CREATE TABLE IF NOT EXISTS agent_aliases (
  alias TEXT PRIMARY KEY,
  target_type TEXT NOT NULL DEFAULT 'account',
  target_name TEXT NOT NULL,
  notes TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  record_id TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'update',
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  reason TEXT,
  actor TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS finance_idempotency (
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'processing',
  transaction_id TEXT,
  response_json TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  completed_at TEXT,
  PRIMARY KEY (operation, idempotency_key)
);

CREATE TABLE IF NOT EXISTS transaction_audit_log (
  id TEXT PRIMARY KEY,
  operation TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TRIGGER IF NOT EXISTS audit_transactions_insert
AFTER INSERT ON transactions
BEGIN
  INSERT INTO transaction_audit_log (id, operation, transaction_id, after_json)
  VALUES (
    lower(hex(randomblob(16))),
    'insert',
    NEW.id,
    json_object(
      'id', NEW.id,
      'amount', NEW.amount,
      'final_price', NEW.final_price,
      'type', NEW.type,
      'subtype', NEW.subtype,
      'account_id', NEW.account_id,
      'category_id', NEW.category_id,
      'person_id', NEW.person_id,
      'status', NEW.status,
      'occurred_at', NEW.occurred_at,
      'persisted_cycle_tag', NEW.persisted_cycle_tag,
      'debt_cycle_tag', NEW.debt_cycle_tag,
      'from_account_id', NEW.from_account_id,
      'is_sync_sheet', NEW.is_sync_sheet
    )
  );
END;

CREATE TRIGGER IF NOT EXISTS audit_transactions_update
AFTER UPDATE ON transactions
BEGIN
  INSERT INTO transaction_audit_log (id, operation, transaction_id, before_json, after_json)
  VALUES (
    lower(hex(randomblob(16))),
    'update',
    NEW.id,
    json_object('id', OLD.id, 'amount', OLD.amount, 'final_price', OLD.final_price, 'type', OLD.type, 'subtype', OLD.subtype, 'account_id', OLD.account_id, 'category_id', OLD.category_id, 'person_id', OLD.person_id, 'status', OLD.status, 'occurred_at', OLD.occurred_at, 'persisted_cycle_tag', OLD.persisted_cycle_tag, 'debt_cycle_tag', OLD.debt_cycle_tag, 'from_account_id', OLD.from_account_id, 'is_sync_sheet', OLD.is_sync_sheet),
    json_object('id', NEW.id, 'amount', NEW.amount, 'final_price', NEW.final_price, 'type', NEW.type, 'subtype', NEW.subtype, 'account_id', NEW.account_id, 'category_id', NEW.category_id, 'person_id', NEW.person_id, 'status', NEW.status, 'occurred_at', NEW.occurred_at, 'persisted_cycle_tag', NEW.persisted_cycle_tag, 'debt_cycle_tag', NEW.debt_cycle_tag, 'from_account_id', NEW.from_account_id, 'is_sync_sheet', NEW.is_sync_sheet)
  );
END;

CREATE TRIGGER IF NOT EXISTS audit_transactions_delete
AFTER DELETE ON transactions
BEGIN
  INSERT INTO transaction_audit_log (id, operation, transaction_id, before_json)
  VALUES (
    lower(hex(randomblob(16))),
    'delete',
    OLD.id,
    json_object('id', OLD.id, 'amount', OLD.amount, 'final_price', OLD.final_price, 'type', OLD.type, 'subtype', OLD.subtype, 'account_id', OLD.account_id, 'category_id', OLD.category_id, 'person_id', OLD.person_id, 'status', OLD.status, 'occurred_at', OLD.occurred_at, 'persisted_cycle_tag', OLD.persisted_cycle_tag, 'debt_cycle_tag', OLD.debt_cycle_tag, 'from_account_id', OLD.from_account_id, 'is_sync_sheet', OLD.is_sync_sheet)
  );
END;

CREATE TRIGGER IF NOT EXISTS audit_transactions_settlement_update
AFTER UPDATE OF settlement_stage, confirmed_paid_at, settlement_ref ON transactions
WHEN OLD.settlement_stage IS NOT NEW.settlement_stage
  OR OLD.confirmed_paid_at IS NOT NEW.confirmed_paid_at OR OLD.settlement_ref IS NOT NEW.settlement_ref
BEGIN
  INSERT INTO transaction_audit_log (id, operation, transaction_id, before_json, after_json)
  VALUES (lower(hex(randomblob(16))), 'update', NEW.id,
    json_object('settlement_stage', OLD.settlement_stage, 'confirmed_paid_at', OLD.confirmed_paid_at, 'settlement_ref', OLD.settlement_ref),
    json_object('settlement_stage', NEW.settlement_stage, 'confirmed_paid_at', NEW.confirmed_paid_at, 'settlement_ref', NEW.settlement_ref));
END;


CREATE INDEX IF NOT EXISTS idx_txn_account ON transactions(account_id);
CREATE INDEX IF NOT EXISTS idx_txn_person ON transactions(person_id);
CREATE INDEX IF NOT EXISTS idx_txn_occurred ON transactions(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_txn_status_account ON transactions(status, account_id, not_calculate_balance);
CREATE INDEX IF NOT EXISTS idx_txn_status_person ON transactions(status, person_id, cancelled_at);
CREATE INDEX IF NOT EXISTS idx_txn_status_cycle_account ON transactions(status, persisted_cycle_tag, account_id);

-- ============================================================================
-- Deterministic Views (SQLite 1:1 parity with Postgres 02_views.sql)
-- ============================================================================

DROP VIEW IF EXISTS v_transactions_enriched;
CREATE VIEW v_transactions_enriched AS
SELECT
  t.*,
  a.name AS account_name,
  a.type AS account_type,
  a.image_url AS account_image_url,
  p.name AS person_name,
  COALESCE(p.label, p.name) AS person_label,
  c.name AS category_name,
  c.code AS category_code,
  c.type AS category_type,
  s.name AS shop_name,
  COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag, substr(t.occurred_at, 1, 7)) AS effective_debt_cycle,
  (ROUND(t.amount * COALESCE(t.cashback_share_percent, 0) / 100.0) + COALESCE(t.cashback_share_fixed, 0)) AS computed_sum_back
FROM transactions t
LEFT JOIN accounts a ON a.id = t.account_id
LEFT JOIN people p ON p.id = t.person_id
LEFT JOIN categories c ON c.id = t.category_id
LEFT JOIN shops s ON s.id = t.shop_id;

DROP VIEW IF EXISTS v_account_available_balance;
CREATE VIEW v_account_available_balance AS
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
JOIN accounts root ON root.id = fw.family_root_id;

DROP VIEW IF EXISTS v_person_cycle_debt;
CREATE VIEW v_person_cycle_debt AS
WITH base AS (
  SELECT
    t.person_id,
    p.name AS person_name,
    COALESCE(p.label, p.name) AS person_label,
    p.sheet_url,
    COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag, substr(t.occurred_at, 1, 7)) AS debt_cycle_tag,
    t.type,
    t.subtype,
    COALESCE(t.amount, 0) AS amount,
    COALESCE(t.final_price, t.amount, 0) AS final_price,
    (ROUND(COALESCE(t.amount, 0) * COALESCE(t.cashback_share_percent, 0) / 100.0) + COALESCE(t.cashback_share_fixed, 0)) AS row_cashback
  FROM transactions t
  JOIN people p ON p.id = t.person_id
  WHERE t.person_id IS NOT NULL
    AND t.status = 'posted'
    AND t.cancelled_at IS NULL
)
SELECT
  person_id,
  person_name,
  person_label,
  debt_cycle_tag,
  SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') != 'repayment' THEN amount ELSE 0 END) AS total_original,
  SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') != 'repayment' THEN row_cashback ELSE 0 END) AS total_cashback,
  SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') != 'repayment' THEN final_price ELSE 0 END) AS total_final_price,
  SUM(CASE WHEN type = 'income' OR subtype = 'repayment' THEN amount ELSE 0 END) AS total_repaid,
  SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') != 'repayment' THEN final_price ELSE 0 END)
    - SUM(CASE WHEN type = 'income' OR subtype = 'repayment' THEN amount ELSE 0 END) AS net_debt,
  COUNT(*) AS txn_count,
  MAX(sheet_url) AS sheet_url
FROM base
GROUP BY person_id, person_name, person_label, debt_cycle_tag;

DROP VIEW IF EXISTS v_card_cycle_cashback;
CREATE VIEW v_card_cycle_cashback AS
WITH spent AS (
  SELECT
    t.account_id,
    COALESCE(t.persisted_cycle_tag, substr(t.occurred_at, 1, 7)) AS cycle_tag,
    SUM(CASE WHEN t.type = 'expense' AND COALESCE(t.subtype, '') != 'repayment' THEN ABS(t.amount) ELSE 0 END) AS spent_amount,
    SUM(ROUND(COALESCE(t.amount, 0) * COALESCE(t.cashback_share_percent, 0) / 100.0) + COALESCE(t.cashback_share_fixed, 0)) AS shared_cashback
  FROM transactions t
  WHERE t.status = 'posted'
  GROUP BY t.account_id, COALESCE(t.persisted_cycle_tag, substr(t.occurred_at, 1, 7))
)
SELECT
  a.id AS account_id,
  a.name AS account_name,
  a.billing_day,
  a.cashback_type,
  COALESCE(cc.cycle_tag, s.cycle_tag) AS cycle_tag,
  COALESCE(s.spent_amount, cc.spent_amount, 0) AS spent_amount,
  COALESCE(cc.cb_min_spend, 0) AS min_spend_required,
  CASE WHEN COALESCE(s.spent_amount, cc.spent_amount, 0) >= COALESCE(cc.cb_min_spend, 0) THEN 1 ELSE 0 END AS is_min_spend_met,
  MAX(0, COALESCE(cc.cb_min_spend, 0) - COALESCE(s.spent_amount, cc.spent_amount, 0)) AS min_spend_needed,
  COALESCE(cc.virtual_profit, 0) AS est_cashback,
  COALESCE(cc.cb_max_budget, 0) AS max_cashback_cap,
  CASE WHEN COALESCE(cc.cb_max_budget, 0) > 0 THEN MAX(0, cc.cb_max_budget - COALESCE(cc.virtual_profit, 0)) ELSE 0 END AS remaining_cb_cap,
  COALESCE(s.shared_cashback, 0) AS shared_cashback,
  (COALESCE(cc.virtual_profit, 0) - COALESCE(s.shared_cashback, 0)) AS net_vol_profit,
  COALESCE(cc.real_awarded, 0) AS real_awarded
FROM accounts a
LEFT JOIN cashback_cycles cc ON cc.account_id = a.id
LEFT JOIN spent s ON s.account_id = a.id AND (cc.cycle_tag IS NULL OR s.cycle_tag = cc.cycle_tag)
WHERE a.type = 'credit_card' AND COALESCE(cc.cycle_tag, s.cycle_tag) IS NOT NULL;
