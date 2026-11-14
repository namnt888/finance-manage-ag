-- ============================================================================
-- finance-manage-ag: Deterministic SQL Views (Zero-Hallucination Math Engine)
-- ============================================================================

-- 1. v_transactions_enriched: Full read view for Obsidian DataviewJS & TablePro
CREATE OR REPLACE VIEW public.v_transactions_enriched AS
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
  COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag, SUBSTRING(t.occurred_at::text FROM 1 FOR 7)) AS effective_debt_cycle,
  (ROUND(t.amount * COALESCE(t.cashback_share_percent, 0) / 100.0) + COALESCE(t.cashback_share_fixed, 0)) AS computed_sum_back
FROM public.transactions t
LEFT JOIN public.accounts a ON a.id = t.account_id
LEFT JOIN public.people p ON p.id = t.person_id
LEFT JOIN public.categories c ON c.id = t.category_id
LEFT JOIN public.shops s ON s.id = t.shop_id;

-- 2. v_account_available_balance: Exact parity with financial.service.ts (Standalone + Family Credit Cards + Yield Pockets)
CREATE OR REPLACE VIEW public.v_account_available_balance AS
WITH account_txns AS (
  SELECT
    account_id,
    SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS own_income,
    SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS own_expense
  FROM public.transactions
  WHERE status = 'posted'
    AND COALESCE(not_calculate_balance, false) = false
  GROUP BY account_id
),
family_map AS (
  SELECT
    a.id AS account_id,
    COALESCE(a.parent_id, a.id) AS family_root_id
  FROM public.accounts a
),
family_agg AS (
  SELECT
    fm.family_root_id,
    COUNT(a.id) AS member_count,
    SUM(COALESCE(a.initial_balance, 0)) AS family_initial_balance,
    SUM(COALESCE(at.own_income, 0)) AS family_income,
    SUM(COALESCE(at.own_expense, 0)) AS family_expense
  FROM family_map fm
  JOIN public.accounts a ON a.id = fm.account_id
  LEFT JOIN account_txns at ON at.account_id = a.id
  GROUP BY fm.family_root_id
)
SELECT
  a.id AS account_id,
  a.name AS account_name,
  a.type,
  a.is_active,
  a.parent_id,
  root.name AS family_root_name,
  (fa.member_count > 1) AS is_family,
  a.account_number,
  a.billing_day,
  a.payment_due_day,
  a.cashback_type,
  a.interest_config,
  COALESCE(a.credit_limit, 0) AS own_credit_limit,
  COALESCE(root.credit_limit, 0) AS effective_credit_limit,
  -- Own standalone balance (useful for inspecting individual yield pocket vs main bank)
  CASE
    WHEN a.type = 'credit_card' AND COALESCE(a.credit_limit, 0) > 0 THEN
      COALESCE(a.credit_limit, 0) - COALESCE(at.own_expense, 0) + COALESCE(at.own_income, 0)
    ELSE
      COALESCE(a.initial_balance, 0) + COALESCE(at.own_income, 0) - COALESCE(at.own_expense, 0)
  END AS own_balance,
  -- Consolidated Available Balance (matches getAccountBalance in financial.service.ts 100%)
  CASE
    WHEN (fa.member_count > 1 OR a.parent_id IS NOT NULL) AND root.type = 'credit_card' AND COALESCE(root.credit_limit, 0) > 0 THEN
      COALESCE(root.credit_limit, 0) - COALESCE(fa.family_expense, 0) + COALESCE(fa.family_income, 0)
    WHEN (fa.member_count > 1 OR a.parent_id IS NOT NULL) AND root.type != 'credit_card' THEN
      COALESCE(fa.family_initial_balance, 0) + COALESCE(fa.family_income, 0) - COALESCE(fa.family_expense, 0)
    WHEN a.type = 'credit_card' AND COALESCE(a.credit_limit, 0) > 0 THEN
      COALESCE(a.credit_limit, 0) - COALESCE(at.own_expense, 0) + COALESCE(at.own_income, 0)
    ELSE
      COALESCE(a.initial_balance, 0) + COALESCE(at.own_income, 0) - COALESCE(at.own_expense, 0)
  END AS available_balance
FROM public.accounts a
JOIN family_map fm ON fm.account_id = a.id
JOIN public.accounts root ON root.id = fm.family_root_id
JOIN family_agg fa ON fa.family_root_id = fm.family_root_id
LEFT JOIN account_txns at ON at.account_id = a.id;

-- 3. v_person_cycle_debt: Exact parity with getPersonDebt & 06-person-debt-formulas.md
CREATE OR REPLACE VIEW public.v_person_cycle_debt AS
WITH base AS (
  SELECT
    t.person_id,
    p.name AS person_name,
    COALESCE(p.label, p.name) AS person_label,
    p.sheet_url,
    COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag, SUBSTRING(t.occurred_at::text FROM 1 FOR 7)) AS debt_cycle_tag,
    t.type,
    t.subtype,
    COALESCE(t.amount, 0) AS amount,
    COALESCE(t.final_price, t.amount, 0) AS final_price,
    (ROUND(COALESCE(t.amount, 0) * COALESCE(t.cashback_share_percent, 0) / 100.0) + COALESCE(t.cashback_share_fixed, 0)) AS row_cashback
  FROM public.transactions t
  JOIN public.people p ON p.id = t.person_id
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
  SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') != 'repayment' THEN amount - row_cashback ELSE 0 END) AS total_final_price,
  SUM(CASE WHEN subtype = 'repayment' OR type = 'income' THEN final_price ELSE 0 END) AS total_repaid,
  (
    SUM(CASE WHEN type = 'expense' AND COALESCE(subtype, '') != 'repayment' THEN amount - row_cashback ELSE 0 END)
    - SUM(CASE WHEN subtype = 'repayment' OR type = 'income' THEN final_price ELSE 0 END)
  ) AS net_debt,
  COUNT(*) AS txn_count,
  MAX(sheet_url) AS sheet_url
FROM base
GROUP BY person_id, person_name, person_label, debt_cycle_tag;

-- 4. v_card_cycle_cashback: Tracks cycle spend, min_spend qualification, shared cashback, and remaining cap
CREATE OR REPLACE VIEW public.v_card_cycle_cashback AS
WITH card_caps AS (
  SELECT
    a.id AS account_id,
    a.name AS account_name,
    a.billing_day,
    a.cashback_type,
    COALESCE(cfg.min_spend, MAX(COALESCE(r.min_cycle_spend, 0)), 0) AS min_spend_required,
    COALESCE(cfg.global_cap, MAX(r.max_budget)) AS max_cashback_cap
  FROM public.accounts a
  LEFT JOIN public.cashback_type_configs cfg ON cfg.type = a.cashback_type
  LEFT JOIN public.cashback_rules r ON r.account_id = a.id AND COALESCE(r.is_excluded, false) = false
  WHERE a.type = 'credit_card' AND a.is_active = true
  GROUP BY a.id, a.name, a.billing_day, a.cashback_type, cfg.min_spend, cfg.global_cap
),
cycle_txns AS (
  SELECT
    t.account_id,
    t.persisted_cycle_tag AS cycle_tag,
    SUM(
      CASE
        WHEN t.type = 'expense'
          AND COALESCE(c.code, '') NOT IN ('create_initial', 'create_initial_income')
          AND COALESCE(c.type, '') NOT IN ('transfer', 'system', 'internal')
          AND LOWER(COALESCE(t.notes, '')) NOT LIKE '%create initial%'
          AND LOWER(COALESCE(t.notes, '')) NOT LIKE '%rollover%'
          AND LOWER(COALESCE(t.notes, '')) NOT LIKE '%fund batch%'
        THEN t.amount
        ELSE 0
      END
    ) AS eligible_spent,
    SUM(
      CASE
        WHEN t.type = 'expense'
        THEN ROUND(t.amount * COALESCE(t.cashback_share_percent, 0) / 100.0) + COALESCE(t.cashback_share_fixed, 0)
        ELSE 0
      END
    ) AS total_shared_to_people,
    SUM(
      CASE
        WHEN t.type = 'income' AND c.code = 'cashback_income'
        THEN t.amount
        ELSE 0
      END
    ) AS real_cashback_received
  FROM public.transactions t
  LEFT JOIN public.categories c ON c.id = t.category_id
  WHERE t.status = 'posted' AND t.cancelled_at IS NULL AND t.persisted_cycle_tag IS NOT NULL
  GROUP BY t.account_id, t.persisted_cycle_tag
)
SELECT
  cc.account_id,
  cc.account_name,
  cc.billing_day,
  cc.cashback_type,
  ct.cycle_tag,
  COALESCE(ct.eligible_spent, 0) AS spent_amount,
  cc.min_spend_required,
  (COALESCE(ct.eligible_spent, 0) >= cc.min_spend_required) AS is_min_spend_met,
  GREATEST(0, cc.min_spend_required - COALESCE(ct.eligible_spent, 0)) AS min_spend_needed,
  COALESCE(cyc.virtual_profit, 0) AS est_cashback,
  cc.max_cashback_cap,
  CASE
    WHEN cc.max_cashback_cap IS NULL THEN NULL
    ELSE GREATEST(0, cc.max_cashback_cap - COALESCE(cyc.virtual_profit, 0))
  END AS remaining_cb_cap,
  COALESCE(ct.total_shared_to_people, 0) AS shared_cashback,
  (COALESCE(cyc.virtual_profit, 0) - COALESCE(ct.total_shared_to_people, 0)) AS net_vol_profit,
  COALESCE(ct.real_cashback_received, cyc.real_awarded, 0) AS real_awarded
FROM card_caps cc
LEFT JOIN cycle_txns ct ON ct.account_id = cc.account_id
LEFT JOIN public.cashback_cycles cyc ON cyc.account_id = cc.account_id AND cyc.cycle_tag = ct.cycle_tag;

-- 5. v_batch_pending_clear: Tracks Batch Transfer items (Direct Card Pay vs Linked Bank Waiting Clear)
CREATE OR REPLACE VIEW public.v_batch_pending_clear AS
SELECT
  bi.id AS batch_item_id,
  b.id AS batch_id,
  b.name AS batch_name,
  b.month_year,
  b.phase_name,
  b.bank_type AS source_bank_type,
  src.name AS source_account_name,
  bi.receiver_name,
  bi.bank_code,
  bi.bank_number,
  bi.amount,
  bi.status AS item_status,
  tgt.name AS target_card_name,
  tgt.billing_day AS target_billing_day,
  clr.name AS cleared_linked_bank_name,
  CASE
    WHEN bi.cleared_account_id IS NOT NULL THEN 'LINKED_BANK_WAIT_DEBIT'
    ELSE 'DIRECT_CARD_PAY'
  END AS transfer_mode,
  bi.note,
  bi.created_at
FROM public.batch_items bi
JOIN public.batches b ON b.id = bi.batch_id
LEFT JOIN public.accounts src ON src.id = b.source_account_id
LEFT JOIN public.accounts tgt ON tgt.id = bi.target_account_id
LEFT JOIN public.accounts clr ON clr.id = bi.cleared_account_id;
