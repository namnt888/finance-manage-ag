-- Persist which bank export profile owns an Auto-Pay cycle.
ALTER TABLE card_autopay_cycles ADD COLUMN export_bank TEXT;
