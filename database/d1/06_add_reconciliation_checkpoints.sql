ALTER TABLE transactions ADD COLUMN recon_status TEXT DEFAULT 'unreconciled';
ALTER TABLE transactions ADD COLUMN reconciled_at TEXT;
ALTER TABLE transactions ADD COLUMN reconciled_by TEXT;
ALTER TABLE transactions ADD COLUMN recon_checkpoint_id TEXT;

UPDATE transactions
SET recon_status = 'unreconciled'
WHERE recon_status IS NULL;

CREATE TABLE IF NOT EXISTS reconciliation_checkpoints (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  cluster_key TEXT,
  checkpoint_at TEXT NOT NULL,
  anchor_txn_id TEXT,
  verified_available_balance REAL,
  verified_utilized_debt REAL,
  verified_own_balance REAL,
  reconciled_by TEXT NOT NULL,
  is_locked INTEGER DEFAULT 1,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_checkpoints_account_at
  ON reconciliation_checkpoints(account_id, checkpoint_at DESC);
CREATE INDEX IF NOT EXISTS idx_reconciliation_checkpoints_cluster_at
  ON reconciliation_checkpoints(cluster_key, checkpoint_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_recon_status
  ON transactions(recon_status, occurred_at);
