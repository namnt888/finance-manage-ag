ALTER TABLE public.card_autopay_cycles
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archive_note TEXT;

ALTER TABLE public.card_autopay_items
  ADD COLUMN IF NOT EXISTS settlement_source TEXT,
  ADD COLUMN IF NOT EXISTS settled_amount NUMERIC,
  ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS settlement_note TEXT,
  ADD COLUMN IF NOT EXISTS reference_txn_id TEXT,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
