-- ============================================================================
-- finance-manage-ag: Deterministic RPC Functions inside Neon PostgreSQL
-- Allows Zero-VPS callers (Mistral, Cloudflare Worker, CLI, Obsidian) to submit
-- transactions safely with automatic cycle tag and final_price calculation.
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
  v_person RECORD;
  v_category_id UUID := NULL;
  v_type TEXT;
  v_persisted_cycle TEXT;
  v_debt_cycle TEXT;
  v_final_price NUMERIC;
  v_shop_source TEXT;
  v_inserted RECORD;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'amount must be a positive number (VND)';
  END IF;

  -- 1. Resolve Account by name (case-insensitive)
  SELECT id, name, billing_day INTO v_account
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

  -- 3. Normalize Type & Category for Repayment
  v_type := CASE WHEN p_subtype = 'repayment' THEN 'income' ELSE p_type END;
  IF p_subtype = 'repayment' THEN
    SELECT id INTO v_category_id FROM public.categories WHERE code = 'repayment' LIMIT 1;
  END IF;

  -- 4. Compute Deterministic Cycle Tags (Card Cycle vs Person Debt Cycle)
  v_persisted_cycle := COALESCE(
    p_persisted_cycle_tag,
    public.compute_card_cycle_tag(p_occurred_at, v_account.billing_day)
  );

  IF v_person.id IS NOT NULL THEN
    v_debt_cycle := COALESCE(
      p_debt_cycle_tag,
      to_char((p_occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE, 'YYYY-MM')
    );
  ELSE
    v_debt_cycle := p_debt_cycle_tag;
  END IF;

  -- 5. Compute Final Price
  IF v_type = 'expense' THEN
    v_final_price := ROUND(p_amount - (p_amount * COALESCE(p_cashback_share_percent, 0) / 100.0) - COALESCE(p_cashback_share_fixed, 0));
  ELSE
    v_final_price := p_amount;
  END IF;

  v_shop_source := CASE
    WHEN p_subtype = 'repayment' THEN COALESCE(p_shop_source, v_account.name)
    ELSE p_shop_source
  END;

  -- 6. Insert Transaction
  INSERT INTO public.transactions (
    amount, type, subtype, account_id, category_id, person_id,
    notes, shop_source, occurred_at, persisted_cycle_tag, debt_cycle_tag,
    cashback_share_percent, cashback_share_fixed, final_price, status, is_sync_sheet
  ) VALUES (
    p_amount, v_type, p_subtype, v_account.id, v_category_id, v_person.id,
    p_notes, v_shop_source, p_occurred_at, v_persisted_cycle, v_debt_cycle,
    COALESCE(p_cashback_share_percent, 0), COALESCE(p_cashback_share_fixed, 0), v_final_price, 'posted', true
  )
  RETURNING id, type, subtype, amount, final_price, account_id, person_id, notes, occurred_at, persisted_cycle_tag, debt_cycle_tag, shop_source
  INTO v_inserted;

  RETURN to_jsonb(v_inserted);
END;
$$ LANGUAGE plpgsql;
