ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS settlement_stage TEXT NOT NULL DEFAULT 'none'
    CHECK (settlement_stage IN ('none', 'disbursed_pending_paid', 'confirmed_paid')),
  ADD COLUMN IF NOT EXISTS confirmed_paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS settlement_ref TEXT;
