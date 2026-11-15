-- ============================================================================
-- finance-manage-ag: Deterministic RPC Functions inside Neon PostgreSQL
-- Allows Zero-VPS callers (Mistral, Cloudflare Worker, CLI, Obsidian) to submit
-- transactions safely with automatic cycle tag, yield-pocket routing, and
-- final_price calculation.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.compute_card_cycle_tag(
  p_occurred_at TIMESTAMPTZ,
  p_billing_day INT
) RETURNS TEXT AS $$
DECLARE
  v_date DATE := (p_occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE;
  v_day INT := EXTRACT(DAY FROM v_date);
BEGIN
  IF p_billing_day IS NULL OR p_billing_day <= 0 THEN
    RETURN to_char(v_date, 'YYYY-MM');
  END IF;
  IF v_day >= p_billing_day THEN
    RETURN to_char((date_trunc('month', v_date) + INTERVAL '1 month')::DATE, 'YYYY-MM');
  ELSE
    RETURN to_char(v_date, 'YYYY-MM');
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION public.submit_agent_txn(
  p_amount NUMERIC,
  p_type TEXT,
  p_account_name TEXT,
  p_person_name TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_occurred_at TIMESTAMPTZ DEFAULT now(),
  p_subtype TEXT DEFAULT NULL,
  p_shop_source TEXT DEFAULT NULL,
  p_cashback_share_percent NUMERIC DEFAULT 0,
  p_cashback_share_fixed NUMERIC DEFAULT 0,
  p_persisted_cycle_tag TEXT DEFAULT NULL,
  p_debt_cycle_tag TEXT DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
  v_account RECORD;
  v_parent RECORD;
  v_exec_account RECORD;
  v_person RECORD;
  v_category_id UUID := NULL;
  v_type TEXT;
  v_subtype TEXT;
  v_persisted_cycle TEXT;
  v_debt_cycle TEXT;
  v_final_price NUMERIC;
  v_shop_source TEXT;
  v_pocket_out_id UUID := NULL;
  v_parent_in_id UUID := NULL;
  v_inserted RECORD;
  v_month_tag TEXT := to_char((p_occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE, 'YYYY-MM');
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'amount must be a positive number (VND)';
  END IF;

  -- 1. Resolve Account by name (case-insensitive)
  SELECT id, name, type, parent_id, billing_day INTO v_account
  FROM public.accounts
  WHERE is_active = true AND LOWER(name) = LOWER(TRIM(p_account_name))
  LIMIT 1;

  IF v_account.id IS NULL THEN
    RAISE EXCEPTION 'Account not found: %', p_account_name;
  END IF;

  -- 2. Resolve Person by name or label (optional)
  IF p_person_name IS NOT NULL AND TRIM(p_person_name) <> '' THEN
    SELECT id, name, label, sheet_url INTO v_person
    FROM public.people
    WHERE LOWER(name) = LOWER(TRIM(p_person_name))
       OR LOWER(COALESCE(label, '')) = LOWER(TRIM(p_person_name))
    LIMIT 1;

    IF v_person.id IS NULL THEN
      RAISE EXCEPTION 'Person not found: %', p_person_name;
    END IF;
  END IF;

  -- 3. Normalize Type, Subtype & Category
  v_type := CASE WHEN p_subtype = 'repayment' THEN 'income' ELSE p_type END;
  IF p_subtype = 'repayment' THEN
    SELECT id INTO v_category_id FROM public.categories WHERE code = 'repayment' LIMIT 1;
    v_subtype := 'repayment';
  ELSIF v_type = 'expense' AND v_person.id IS NOT NULL AND p_subtype IS NULL THEN
    v_subtype := 'lent';
  ELSE
    v_subtype := p_subtype;
  END IF;

  -- 4. Yield-Pocket Routing Rule:
  -- Yield pockets (e.g. Vpbank Premier, MSB Saving, Shinhan Premier: type IN ('bank','savings') AND parent_id IS NOT NULL)
  -- cannot transfer directly to external recipients/people. They MUST first withdraw to their parent bank account.
  v_exec_account := v_account;
  IF v_type = 'expense' AND v_account.parent_id IS NOT NULL AND v_account.type IN ('bank', 'savings') THEN
    SELECT id, name, type, parent_id, billing_day INTO v_parent
    FROM public.accounts
    WHERE id = v_account.parent_id
    LIMIT 1;

    IF v_parent.id IS NOT NULL THEN
      -- Leg 1: Expense on Child Yield Pocket (Withdraw to Parent Bank)
      INSERT INTO public.transactions (
        amount, type, subtype, account_id, notes, occurred_at,
        persisted_cycle_tag, final_price, status, is_sync_sheet
      ) VALUES (
        p_amount, 'expense', NULL, v_account.id,
        'Rút ' || v_account.name || ' -> ' || v_parent.name || COALESCE(' (' || p_notes || ')', ''),
        p_occurred_at - INTERVAL '1 second',
        v_month_tag, p_amount, 'posted', false
      ) RETURNING id INTO v_pocket_out_id;

      -- Leg 2: Income on Parent Bank Account (Received from Child Yield Pocket)
      INSERT INTO public.transactions (
        amount, type, subtype, account_id, notes, occurred_at,
        persisted_cycle_tag, final_price, status, is_sync_sheet
      ) VALUES (
        p_amount, 'income', NULL, v_parent.id,
        'Từ ' || v_account.name || ' chuyển sang' || COALESCE(' (' || p_notes || ')', ''),
        p_occurred_at - INTERVAL '1 second',
        v_month_tag, p_amount, 'posted', false
      ) RETURNING id INTO v_parent_in_id;

      -- Switch execution account to Parent Bank for Leg 3 (actual external payment/lend)
      v_exec_account := v_parent;
    END IF;
  END IF;

  -- 5. Compute Deterministic Cycle Tags (Card Cycle vs Person Debt Cycle)
  v_persisted_cycle := COALESCE(
    p_persisted_cycle_tag,
    public.compute_card_cycle_tag(p_occurred_at, v_exec_account.billing_day)
  );

  IF v_person.id IS NOT NULL THEN
    v_debt_cycle := COALESCE(
      p_debt_cycle_tag,
      v_month_tag
    );
  ELSE
    v_debt_cycle := p_debt_cycle_tag;
  END IF;

  -- 6. Compute Final Price
  IF v_type = 'expense' THEN
    v_final_price := ROUND(p_amount - (p_amount * COALESCE(p_cashback_share_percent, 0) / 100.0) - COALESCE(p_cashback_share_fixed, 0));
  ELSE
    v_final_price := p_amount;
  END IF;

  v_shop_source := CASE
    WHEN v_subtype = 'repayment' THEN COALESCE(p_shop_source, v_exec_account.name)
    WHEN v_person.id IS NOT NULL AND p_shop_source IS NULL THEN v_exec_account.name
    ELSE p_shop_source
  END;

  -- 7. Insert Main Transaction (on v_exec_account)
  INSERT INTO public.transactions (
    amount, type, subtype, account_id, category_id, person_id,
    notes, shop_source, occurred_at, persisted_cycle_tag, debt_cycle_tag,
    cashback_share_percent, cashback_share_fixed, final_price, status, is_sync_sheet
  ) VALUES (
    p_amount, v_type, v_subtype, v_exec_account.id, v_category_id, v_person.id,
    p_notes, v_shop_source, p_occurred_at, v_persisted_cycle, v_debt_cycle,
    COALESCE(p_cashback_share_percent, 0), COALESCE(p_cashback_share_fixed, 0), v_final_price, 'posted', true
  )
  RETURNING id, type, subtype, amount, final_price, account_id, person_id, notes, occurred_at, persisted_cycle_tag, debt_cycle_tag, shop_source
  INTO v_inserted;

  RETURN to_jsonb(v_inserted) || jsonb_build_object(
    'requested_account', v_account.name,
    'executed_account', v_exec_account.name,
    'yield_pocket_routed', (v_pocket_out_id IS NOT NULL),
    'pocket_out_txn_id', v_pocket_out_id,
    'parent_in_txn_id', v_parent_in_id
  );
END;
$$ LANGUAGE plpgsql;
