CREATE TABLE IF NOT EXISTS account_relationships (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  related_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  label TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(account_id, related_account_id, relation_type)
);

CREATE INDEX IF NOT EXISTS idx_account_relationships_account
  ON account_relationships(account_id, relation_type);
CREATE INDEX IF NOT EXISTS idx_account_relationships_related
  ON account_relationships(related_account_id, relation_type);

INSERT OR IGNORE INTO account_relationships (
  id, account_id, related_account_id, relation_type, label
)
SELECT
  'payment-bank:' || c.id || ':' || b.id,
  c.id,
  b.id,
  'payment_bank',
  'Payment bank'
FROM accounts c
JOIN accounts b
  ON b.type IN ('bank', 'savings')
 AND b.account_number IS NOT NULL
 AND b.account_number <> ''
 AND b.account_number = c.account_number
WHERE c.type = 'credit_card'
  AND c.is_active = 1
  AND b.is_active = 1
  AND (
    SELECT COUNT(*)
    FROM accounts candidate
    WHERE candidate.type IN ('bank', 'savings')
      AND candidate.is_active = 1
      AND candidate.account_number = c.account_number
  ) = 1;
