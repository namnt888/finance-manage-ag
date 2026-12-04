-- One-time D1 fallback migration. Inspect PRAGMA table_info(transactions) first;
-- run only statements for columns that are absent. Do not backfill by inference.
ALTER TABLE transactions ADD COLUMN settlement_stage TEXT NOT NULL DEFAULT 'none'
  CHECK (settlement_stage IN ('none', 'disbursed_pending_paid', 'confirmed_paid'));
ALTER TABLE transactions ADD COLUMN confirmed_paid_at TEXT;
ALTER TABLE transactions ADD COLUMN settlement_ref TEXT;
CREATE TRIGGER IF NOT EXISTS audit_transactions_settlement_update
AFTER UPDATE OF settlement_stage, confirmed_paid_at, settlement_ref ON transactions
WHEN OLD.settlement_stage IS NOT NEW.settlement_stage
  OR OLD.confirmed_paid_at IS NOT NEW.confirmed_paid_at OR OLD.settlement_ref IS NOT NEW.settlement_ref
BEGIN
  INSERT INTO transaction_audit_log (id, operation, transaction_id, before_json, after_json)
  VALUES (lower(hex(randomblob(16))), 'update', NEW.id,
    json_object('settlement_stage', OLD.settlement_stage, 'confirmed_paid_at', OLD.confirmed_paid_at, 'settlement_ref', OLD.settlement_ref),
    json_object('settlement_stage', NEW.settlement_stage, 'confirmed_paid_at', NEW.confirmed_paid_at, 'settlement_ref', NEW.settlement_ref));
END;
