-- 21: VPB batch export needs the destination BANKID (e.g. Shinhan = 73).
-- The Worker selects batch_export_bank_mappings.bank_id when building the
-- batch Sheet payload, so the column must exist on every environment.
ALTER TABLE batch_export_bank_mappings ADD COLUMN bank_id INTEGER;

UPDATE batch_export_bank_mappings
SET bank_id = 73, updated_at = datetime('now')
WHERE export_bank_type = 'VPB'
  AND (bank_code = 'SHINHAN' OR display_name = 'SHINHAN');
