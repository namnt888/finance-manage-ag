ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_idempotency_key
  ON public.transactions(idempotency_key);

CREATE INDEX IF NOT EXISTS idx_transactions_duplicate_guard
  ON public.transactions(account_id, type, amount, occurred_at, notes, status, created_at);
