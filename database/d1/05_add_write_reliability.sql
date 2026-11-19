CREATE TABLE IF NOT EXISTS finance_idempotency (
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'processing',
  transaction_id TEXT,
  response_json TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  completed_at TEXT,
  PRIMARY KEY (operation, idempotency_key)
);

CREATE TABLE IF NOT EXISTS transaction_audit_log (
  id TEXT PRIMARY KEY,
  operation TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TRIGGER IF NOT EXISTS audit_transactions_insert
AFTER INSERT ON transactions
BEGIN
  INSERT INTO transaction_audit_log (id, operation, transaction_id, after_json)
  VALUES (
    lower(hex(randomblob(16))),
    'insert',
    NEW.id,
    json_object(
      'id', NEW.id,
      'amount', NEW.amount,
      'final_price', NEW.final_price,
      'type', NEW.type,
      'subtype', NEW.subtype,
      'account_id', NEW.account_id,
      'category_id', NEW.category_id,
      'person_id', NEW.person_id,
      'status', NEW.status,
      'occurred_at', NEW.occurred_at,
      'persisted_cycle_tag', NEW.persisted_cycle_tag,
      'debt_cycle_tag', NEW.debt_cycle_tag,
      'from_account_id', NEW.from_account_id,
      'is_sync_sheet', NEW.is_sync_sheet
    )
  );
END;

CREATE TRIGGER IF NOT EXISTS audit_transactions_update
AFTER UPDATE ON transactions
BEGIN
  INSERT INTO transaction_audit_log (id, operation, transaction_id, before_json, after_json)
  VALUES (
    lower(hex(randomblob(16))),
    'update',
    NEW.id,
    json_object('id', OLD.id, 'amount', OLD.amount, 'final_price', OLD.final_price, 'type', OLD.type, 'subtype', OLD.subtype, 'account_id', OLD.account_id, 'category_id', OLD.category_id, 'person_id', OLD.person_id, 'status', OLD.status, 'occurred_at', OLD.occurred_at, 'persisted_cycle_tag', OLD.persisted_cycle_tag, 'debt_cycle_tag', OLD.debt_cycle_tag, 'from_account_id', OLD.from_account_id, 'is_sync_sheet', OLD.is_sync_sheet),
    json_object('id', NEW.id, 'amount', NEW.amount, 'final_price', NEW.final_price, 'type', NEW.type, 'subtype', NEW.subtype, 'account_id', NEW.account_id, 'category_id', NEW.category_id, 'person_id', NEW.person_id, 'status', NEW.status, 'occurred_at', NEW.occurred_at, 'persisted_cycle_tag', NEW.persisted_cycle_tag, 'debt_cycle_tag', NEW.debt_cycle_tag, 'from_account_id', NEW.from_account_id, 'is_sync_sheet', NEW.is_sync_sheet)
  );
END;

CREATE TRIGGER IF NOT EXISTS audit_transactions_delete
AFTER DELETE ON transactions
BEGIN
  INSERT INTO transaction_audit_log (id, operation, transaction_id, before_json)
  VALUES (
    lower(hex(randomblob(16))),
    'delete',
    OLD.id,
    json_object('id', OLD.id, 'amount', OLD.amount, 'final_price', OLD.final_price, 'type', OLD.type, 'subtype', OLD.subtype, 'account_id', OLD.account_id, 'category_id', OLD.category_id, 'person_id', OLD.person_id, 'status', OLD.status, 'occurred_at', OLD.occurred_at, 'persisted_cycle_tag', OLD.persisted_cycle_tag, 'debt_cycle_tag', OLD.debt_cycle_tag, 'from_account_id', OLD.from_account_id, 'is_sync_sheet', OLD.is_sync_sheet)
  );
END;
