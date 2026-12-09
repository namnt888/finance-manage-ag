-- ============================================================================
-- finance-manage-ag: Core Database Schema (Neon Serverless PostgreSQL)
-- Migrated 1:1 from Supabase with 100% UUID and column parity
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. accounts
CREATE TABLE IF NOT EXISTS public.accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  initial_balance NUMERIC DEFAULT 0,
  cashback_policy JSONB,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  parent_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  credit_limit NUMERIC DEFAULT 0,
  status TEXT DEFAULT 'active',
  image_url TEXT,
  cashback_type TEXT DEFAULT 'standard',
  billing_day INT,
  payment_due_day INT,
  receiver_name TEXT,
  account_number TEXT,
  bank_receive TEXT,
  bank_number TEXT,
  is_salary_account BOOLEAN DEFAULT false,
  last_salary_amount NUMERIC DEFAULT 0,
  initial_quantity NUMERIC,
  initial_unit TEXT,
  sheet_full_img TEXT,
  is_mom_salary_account BOOLEAN DEFAULT false,
  annual_fee NUMERIC DEFAULT 0,
  interest_config JSONB,
  fx_fee_rate NUMERIC(6,4),
  fx_fee_on_refund BOOLEAN DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.account_relationships (
  id TEXT PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  related_account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  label TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(account_id, related_account_id, relation_type)
);

CREATE INDEX IF NOT EXISTS idx_account_relationships_account
  ON public.account_relationships(account_id, relation_type);
CREATE INDEX IF NOT EXISTS idx_account_relationships_related
  ON public.account_relationships(related_account_id, relation_type);

-- 2. categories
CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT,
  name TEXT NOT NULL,
  type TEXT,
  parent_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  image_url TEXT,
  mcc TEXT
);

-- 3. category_keywords
CREATE TABLE IF NOT EXISTS public.category_keywords (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID REFERENCES public.categories(id) ON DELETE CASCADE,
  keyword TEXT NOT NULL,
  priority INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 4. shops
CREATE TABLE IF NOT EXISTS public.shops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  image_url TEXT
);

-- 5. people
CREATE TABLE IF NOT EXISTS public.people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  label TEXT,
  image_url TEXT,
  sheet_url TEXT,
  has_electricity BOOLEAN DEFAULT false,
  has_water BOOLEAN DEFAULT false,
  repay_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  is_favorite BOOLEAN DEFAULT false,
  sheet_show_bank_account BOOLEAN DEFAULT false,
  sheet_show_qr_image BOOLEAN DEFAULT false,
  sheet_mode TEXT DEFAULT 'cycle',
  sheet_year_url TEXT,
  disable_installment_gen BOOLEAN DEFAULT false,
  sheet_receipt_info JSONB,
  balance_tolerance NUMERIC
);

-- 6. cashback_type_configs
CREATE TABLE IF NOT EXISTS public.cashback_type_configs (
  type TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  min_spend NUMERIC DEFAULT 0,
  global_cap NUMERIC,
  tier_thresholds JSONB DEFAULT '[]'::jsonb,
  rate_table JSONB DEFAULT '[]'::jsonb,
  base_rate NUMERIC DEFAULT 0,
  notes TEXT,
  min_txn_amount NUMERIC DEFAULT 0
);

-- 7. cashback_rules
CREATE TABLE IF NOT EXISTS public.cashback_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID REFERENCES public.accounts(id) ON DELETE CASCADE,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  rate NUMERIC DEFAULT 0,
  fixed_amount NUMERIC DEFAULT 0,
  max_budget NUMERIC,
  created_at TIMESTAMPTZ DEFAULT now(),
  is_excluded BOOLEAN DEFAULT false,
  merchant_match TEXT,
  min_cycle_spend NUMERIC DEFAULT 0,
  exclude_mcc TEXT,
  sub_caps JSONB DEFAULT '[]'::jsonb
);

-- 8. cashback_cycles
CREATE TABLE IF NOT EXISTS public.cashback_cycles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID REFERENCES public.accounts(id) ON DELETE CASCADE,
  cycle_tag TEXT NOT NULL,
  spent_amount NUMERIC DEFAULT 0,
  virtual_profit NUMERIC DEFAULT 0,
  real_awarded NUMERIC DEFAULT 0,
  status TEXT DEFAULT 'open',
  cb_min_spend NUMERIC DEFAULT 0,
  cb_max_budget NUMERIC DEFAULT 0
);

-- 9. transactions
CREATE TABLE IF NOT EXISTS public.transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  amount NUMERIC NOT NULL,
  type TEXT NOT NULL,
  account_id UUID REFERENCES public.accounts(id) ON DELETE CASCADE,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  person_id UUID REFERENCES public.people(id) ON DELETE SET NULL,
  occurred_at TIMESTAMPTZ DEFAULT now(),
  notes TEXT,
  raw_input TEXT,
  status TEXT DEFAULT 'posted',
  created_at TIMESTAMPTZ DEFAULT now(),
  persisted_cycle_tag TEXT,
  cashback_share_percent NUMERIC DEFAULT 0,
  cashback_share_fixed NUMERIC DEFAULT 0,
  final_price NUMERIC,
  shop_id UUID REFERENCES public.shops(id) ON DELETE SET NULL,
  shop_source TEXT,
  is_sync_sheet BOOLEAN DEFAULT true,
  is_test BOOLEAN DEFAULT false,
  subtype TEXT,
  installment_plan_id UUID,
  linked_transaction_id UUID,
  cancelled_at TIMESTAMPTZ,
  cancelled_event_id UUID,
  gold_quantity NUMERIC(18,4),
  gold_unit TEXT,
  gold_unit_price NUMERIC(18,0),
  gold_source TEXT,
  from_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  craftsmanship_fee NUMERIC,
  mcc TEXT,
  fee_amount NUMERIC DEFAULT 0,
  not_calculate_balance BOOLEAN DEFAULT false,
  is_foreign_currency BOOLEAN DEFAULT false,
  split_group_key TEXT,
  display_notes TEXT,
  debt_cycle_tag TEXT,
  recon TEXT,
  recon_status TEXT DEFAULT 'unreconciled',
  reconciled_at TIMESTAMPTZ,
  reconciled_by TEXT,
  recon_checkpoint_id UUID,
  idempotency_key TEXT UNIQUE,
  settlement_stage TEXT NOT NULL DEFAULT 'none' CHECK (settlement_stage IN ('none', 'disbursed_pending_paid', 'confirmed_paid')),
  confirmed_paid_at TIMESTAMPTZ,
  settlement_ref TEXT
);

CREATE INDEX IF NOT EXISTS idx_transactions_duplicate_guard
  ON public.transactions(account_id, type, amount, occurred_at, notes, status, created_at);

CREATE TABLE IF NOT EXISTS public.reconciliation_checkpoints (
  id UUID PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  cluster_key TEXT,
  checkpoint_at TIMESTAMPTZ NOT NULL,
  anchor_txn_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  verified_available_balance NUMERIC,
  verified_utilized_debt NUMERIC,
  verified_own_balance NUMERIC,
  reconciled_by TEXT NOT NULL,
  is_locked BOOLEAN DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_checkpoints_account_at
  ON public.reconciliation_checkpoints(account_id, checkpoint_at DESC);
CREATE INDEX IF NOT EXISTS idx_reconciliation_checkpoints_cluster_at
  ON public.reconciliation_checkpoints(cluster_key, checkpoint_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_recon_status
  ON public.transactions(recon_status, occurred_at);

-- 10. cashback_entries
CREATE TABLE IF NOT EXISTS public.cashback_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id UUID REFERENCES public.cashback_cycles(id) ON DELETE CASCADE,
  transaction_id UUID REFERENCES public.transactions(id) ON DELETE CASCADE,
  account_id UUID REFERENCES public.accounts(id) ON DELETE CASCADE,
  mode TEXT DEFAULT 'virtual',
  amount NUMERIC NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 11. transaction_events
CREATE TABLE IF NOT EXISTS public.transaction_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  txn_id UUID REFERENCES public.transactions(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  from_type TEXT,
  to_type TEXT,
  from_person_id UUID,
  from_amount NUMERIC,
  from_notes TEXT,
  sheet_row_deleted BOOLEAN DEFAULT false,
  sheet_sync_error TEXT,
  actor_note TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 12. batch_templates
CREATE TABLE IF NOT EXISTS public.batch_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  bank_type TEXT,
  source_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  phase_name TEXT,
  is_active BOOLEAN DEFAULT true,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 13. batch_template_items
CREATE TABLE IF NOT EXISTS public.batch_template_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id UUID REFERENCES public.batch_templates(id) ON DELETE CASCADE,
  receiver_name TEXT,
  bank_number TEXT,
  bank_code TEXT,
  default_amount NUMERIC,
  target_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  cleared_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  sort_order INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 14. batches
CREATE TABLE IF NOT EXISTS public.batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT,
  bank_type TEXT,
  status TEXT DEFAULT 'draft',
  source_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  month_year TEXT,
  funding_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  phase_name TEXT,
  funding_updated BOOLEAN DEFAULT false,
  template_id UUID REFERENCES public.batch_templates(id) ON DELETE SET NULL
);

-- 15. batch_items
CREATE TABLE IF NOT EXISTS public.batch_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID REFERENCES public.batches(id) ON DELETE CASCADE,
  receiver_name TEXT NOT NULL,
  bank_number TEXT,
  bank_code TEXT,
  amount NUMERIC NOT NULL,
  note TEXT,
  status TEXT DEFAULT 'pending',
  transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  target_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  target_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  installment_slot_id UUID,
  cleared_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL
);

-- 16. batch_settings
CREATE TABLE IF NOT EXISTS public.batch_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_type TEXT UNIQUE NOT NULL,
  export_config JSONB,
  sheet_url TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.batch_export_profiles (
  bank_type TEXT PRIMARY KEY,
  template_path TEXT NOT NULL,
  template_sha256 TEXT NOT NULL,
  profile_version INTEGER NOT NULL DEFAULT 1,
  target_sheet_xml TEXT NOT NULL,
  header_row INTEGER NOT NULL,
  start_row INTEGER NOT NULL,
  bank_name_field TEXT NOT NULL,
  columns_json JSONB NOT NULL,
  note_template TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.batch_export_bank_mappings (
  export_bank_type TEXT NOT NULL,
  bank_code TEXT NOT NULL,
  display_name TEXT NOT NULL,
  bank_id INTEGER,
  updated_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (export_bank_type, bank_code)
);

CREATE TABLE IF NOT EXISTS public.batch_export_sheet_profiles (
  bank_type TEXT PRIMARY KEY,
  sheet_name TEXT NOT NULL,
  data_start_row INTEGER NOT NULL,
  columns_json JSONB,
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 17. bank_mappings
CREATE TABLE IF NOT EXISTS public.bank_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_code TEXT UNIQUE NOT NULL,
  short_name TEXT,
  mbb_name TEXT,
  vib_name TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  aliases JSONB DEFAULT '[]'::jsonb
);

-- 18. services
CREATE TABLE IF NOT EXISTS public.services (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT UNIQUE,
  price_per_cycle NUMERIC DEFAULT 0,
  total_slots INT DEFAULT 1,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  source_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  pending_txn_id UUID,
  last_charged_at TIMESTAMPTZ
);

-- 19. subscriptions
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id UUID REFERENCES public.people(id) ON DELETE CASCADE,
  account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  amount NUMERIC,
  price_per_cycle NUMERIC DEFAULT 0,
  type TEXT DEFAULT 'expense',
  frequency TEXT DEFAULT 'monthly',
  day_of_month INT,
  day_of_week INT,
  slot_number INT,
  total_slots INT,
  notes TEXT,
  is_active BOOLEAN DEFAULT true,
  next_due DATE,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  prepaid_until DATE,
  service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
  is_synced BOOLEAN DEFAULT false
);

-- 20. installment_plans
CREATE TABLE IF NOT EXISTS public.installment_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_txn_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  person_id UUID REFERENCES public.people(id) ON DELETE SET NULL,
  account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  total_amount NUMERIC NOT NULL,
  installment_amount NUMERIC NOT NULL,
  total_slots INT NOT NULL,
  start_cycle TEXT,
  notes_template TEXT,
  due_day INT,
  status TEXT DEFAULT 'active',
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 21. installment_slots
CREATE TABLE IF NOT EXISTS public.installment_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id UUID REFERENCES public.installment_plans(id) ON DELETE CASCADE,
  slot_number INT NOT NULL,
  cycle_tag TEXT NOT NULL,
  due_amount NUMERIC NOT NULL,
  due_date DATE,
  txn_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'pending',
  paid_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 22. gold_prices
CREATE TABLE IF NOT EXISTS public.gold_prices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL,
  unit TEXT NOT NULL,
  buy_price NUMERIC NOT NULL,
  sell_price NUMERIC NOT NULL,
  fetched_at TIMESTAMPTZ DEFAULT now()
);

-- 23. deploy_configs
CREATE TABLE IF NOT EXISTS public.deploy_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  deploy_id TEXT,
  sheet_url TEXT,
  spreadsheet_url TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  script_id TEXT,
  type TEXT,
  label TEXT,
  person_id UUID REFERENCES public.people(id) ON DELETE SET NULL
);

-- 24. sheet_export_configs
CREATE TABLE IF NOT EXISTS public.sheet_export_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID REFERENCES public.accounts(id) ON DELETE CASCADE,
  sheet_url TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  spreadsheet_url TEXT
);

-- 25. user_settings
CREATE TABLE IF NOT EXISTS public.user_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID,
  calc_shortcut TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  search_shortcut TEXT,
  default_balance_tolerance NUMERIC DEFAULT 5
);

-- 26. admin_audit_log
CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource TEXT NOT NULL,
  record_id TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'update',
  before_json JSONB NOT NULL,
  after_json JSONB NOT NULL,
  reason TEXT,
  actor TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Helpful Indexes for Fast Views
CREATE INDEX IF NOT EXISTS idx_txns_account_status ON public.transactions(account_id, status);
CREATE INDEX IF NOT EXISTS idx_txns_person_status ON public.transactions(person_id, status);
CREATE INDEX IF NOT EXISTS idx_txns_persisted_cycle ON public.transactions(persisted_cycle_tag);
CREATE INDEX IF NOT EXISTS idx_txns_debt_cycle ON public.transactions(debt_cycle_tag);
CREATE INDEX IF NOT EXISTS idx_accounts_parent_id ON public.accounts(parent_id);
CREATE INDEX IF NOT EXISTS idx_accounts_account_number ON public.accounts(account_number);
