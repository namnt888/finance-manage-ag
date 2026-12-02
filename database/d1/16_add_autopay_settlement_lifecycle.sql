-- Add append-only settlement/archive metadata for external/manual Auto-Pay repayment.

ALTER TABLE card_autopay_cycles ADD COLUMN archived_at TEXT;
ALTER TABLE card_autopay_cycles ADD COLUMN archive_note TEXT;

ALTER TABLE card_autopay_items ADD COLUMN settlement_source TEXT;
ALTER TABLE card_autopay_items ADD COLUMN settled_amount REAL;
ALTER TABLE card_autopay_items ADD COLUMN settled_at TEXT;
ALTER TABLE card_autopay_items ADD COLUMN settlement_note TEXT;
ALTER TABLE card_autopay_items ADD COLUMN reference_txn_id TEXT;
ALTER TABLE card_autopay_items ADD COLUMN archived_at TEXT;
