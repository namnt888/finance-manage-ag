ALTER TABLE transactions ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_idempotency_key
  ON transactions(idempotency_key);

CREATE INDEX IF NOT EXISTS idx_transactions_duplicate_guard
  ON transactions(account_id, type, amount, occurred_at, notes, status, created_at);
