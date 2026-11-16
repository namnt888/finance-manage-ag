-- ============================================================================
-- finance-manage-ag: Deterministic RPC Functions inside Neon PostgreSQL
-- Allows Zero-VPS callers (Mistral, Cloudflare Worker, CLI, Obsidian) to submit
-- transactions and roll over person debt safely.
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
  v_person_id UUID := NULL;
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
    v_person_id := v_person.id;
  END IF;

  -- 3. Normalize Type, Subtype & Category
  v_type := CASE WHEN p_subtype = 'repayment' THEN 'income' ELSE p_type END;
  IF p_subtype = 'repayment' THEN
    SELECT id INTO v_category_id FROM public.categories WHERE code = 'repayment' LIMIT 1;
    v_subtype := 'repayment';
  ELSIF v_type = 'expense' AND v_person_id IS NOT NULL AND p_subtype IS NULL THEN
    v_subtype := 'lent';
  ELSE
    v_subtype := p_subtype;
  END IF;

  -- 4. Yield-Pocket Routing Rule:
  -- Yield pockets (type IN ('bank','savings') AND parent_id IS NOT NULL)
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

  IF v_person_id IS NOT NULL THEN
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
    WHEN v_person_id IS NOT NULL AND p_shop_source IS NULL THEN v_exec_account.name
    ELSE p_shop_source
  END;

  -- 7. Insert Main Transaction (on v_exec_account)
  INSERT INTO public.transactions (
    amount, type, subtype, account_id, category_id, person_id,
    notes, shop_source, occurred_at, persisted_cycle_tag, debt_cycle_tag,
    cashback_share_percent, cashback_share_fixed, final_price, status, is_sync_sheet
  ) VALUES (
    p_amount, v_type, v_subtype, v_exec_account.id, v_category_id, v_person_id,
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

-- ============================================================================
-- Deterministic Person Debt Rollover RPC (`public.rollover_person_debt`)
-- Uses virtual account SERVICE_PENDING (77777777-8888-8888-8888-777777777777)
-- to close source_cycle and carry forward remaining debt into target_cycle.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.rollover_person_debt(
  p_person_name TEXT,
  p_source_cycle TEXT,
  p_target_cycle TEXT,
  p_amount NUMERIC DEFAULT NULL,
  p_is_debt_increase BOOLEAN DEFAULT false,
  p_occurred_at TIMESTAMPTZ DEFAULT now()
) RETURNS JSONB AS $$
DECLARE
  v_service_pending_id UUID := '77777777-8888-8888-8888-777777777777';
  v_person RECORD;
  v_net_debt NUMERIC := 0;
  v_roll_amount NUMERIC;
  v_repay_cat_id UUID := NULL;
  v_src_type TEXT;
  v_src_subtype TEXT;
  v_src_note TEXT;
  v_tgt_type TEXT;
  v_tgt_subtype TEXT;
  v_tgt_note TEXT;
  v_src_txn_id UUID;
  v_tgt_txn_id UUID;
BEGIN
  IF p_source_cycle = p_target_cycle THEN
    RAISE EXCEPTION 'source_cycle and target_cycle must be different';
  END IF;

  SELECT id, name, label INTO v_person
  FROM public.people
  WHERE LOWER(name) = LOWER(TRIM(p_person_name))
     OR LOWER(COALESCE(label, '')) = LOWER(TRIM(p_person_name))
  LIMIT 1;

  IF v_person.id IS NULL THEN
    RAISE EXCEPTION 'Person not found: %', p_person_name;
  END IF;

  SELECT COALESCE(net_debt, 0) INTO v_net_debt
  FROM public.v_person_cycle_debt
  WHERE person_id = v_person.id AND debt_cycle_tag = p_source_cycle
  LIMIT 1;

  v_roll_amount := COALESCE(p_amount, v_net_debt);
  IF v_roll_amount IS NULL OR v_roll_amount <= 0 THEN
    RAISE EXCEPTION 'No positive debt amount to roll over for % in cycle % (net_debt = %)', v_person.name, p_source_cycle, v_net_debt;
  END IF;

  SELECT id INTO v_repay_cat_id FROM public.categories WHERE code = 'repayment' LIMIT 1;

  IF p_is_debt_increase THEN
    v_src_type := 'expense';
    v_src_subtype := 'lent';
    v_src_note := '[Debt Rollover] Increase debt rollover to ' || p_target_cycle;
    v_tgt_type := 'income';
    v_tgt_subtype := 'repayment';
    v_tgt_note := '[Debt Rollover] Debt rolled over from ' || p_source_cycle;
  ELSE
    v_src_type := 'income';
    v_src_subtype := 'repayment';
    v_src_note := '[Debt Rollover] Rollover remaining debt to ' || p_target_cycle;
    v_tgt_type := 'expense';
    v_tgt_subtype := 'lent';
    v_tgt_note := '[Debt Rollover] Debt rolled over from ' || p_source_cycle;
  END IF;

  -- 1. Source Cycle Transaction
  INSERT INTO public.transactions (
    amount, type, subtype, account_id, category_id, person_id,
    notes, shop_source, occurred_at, persisted_cycle_tag, debt_cycle_tag,
    final_price, status, is_sync_sheet
  ) VALUES (
    v_roll_amount, v_src_type, v_src_subtype, v_service_pending_id,
    CASE WHEN v_src_subtype = 'repayment' THEN v_repay_cat_id ELSE NULL END,
    v_person.id, v_src_note, 'Rollover', p_occurred_at, p_source_cycle, p_source_cycle,
    v_roll_amount, 'posted', true
  ) RETURNING id INTO v_src_txn_id;

  -- 2. Target Cycle Transaction
  INSERT INTO public.transactions (
    amount, type, subtype, account_id, category_id, person_id,
    notes, shop_source, occurred_at, persisted_cycle_tag, debt_cycle_tag,
    final_price, status, is_sync_sheet
  ) VALUES (
    v_roll_amount, v_tgt_type, v_tgt_subtype, v_service_pending_id,
    CASE WHEN v_tgt_subtype = 'repayment' THEN v_repay_cat_id ELSE NULL END,
    v_person.id, v_tgt_note, 'Rollover', p_occurred_at, p_target_cycle, p_target_cycle,
    v_roll_amount, 'posted', true
  ) RETURNING id INTO v_tgt_txn_id;

  RETURN jsonb_build_object(
    'status', 'ok',
    'person_id', v_person.id,
    'person_name', v_person.name,
    'source_cycle', p_source_cycle,
    'target_cycle', p_target_cycle,
    'rolled_amount', v_roll_amount,
    'previous_net_debt', v_net_debt,
    'source_txn_id', v_src_txn_id,
    'target_txn_id', v_tgt_txn_id
  );
END;
$$ LANGUAGE plpgsql;
