CREATE TABLE IF NOT EXISTS admin_audit_log (
  id TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  record_id TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'update',
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  reason TEXT,
  actor TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
