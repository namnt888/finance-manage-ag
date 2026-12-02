ALTER TABLE public.card_autopay_cycles
  ADD COLUMN IF NOT EXISTS export_bank TEXT;
