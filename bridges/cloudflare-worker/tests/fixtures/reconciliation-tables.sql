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
