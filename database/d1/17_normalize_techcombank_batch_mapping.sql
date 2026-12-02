-- Normalize production's legacy bank_code='Techcombank' into canonical TCB.

INSERT OR REPLACE INTO bank_mappings (bank_code, short_name, mbb_name, vib_name, aliases) VALUES
  ('TCB', 'Techcombank', 'Kỹ Thương (TCB)', 'Techcombank', '["TCB","Techcombank","Techcombank Everyday"]');

DELETE FROM batch_export_bank_mappings
WHERE bank_code = 'Techcombank';

INSERT OR REPLACE INTO batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
  ('MBB', 'TCB', 'Kỹ Thương (TCB)');

DELETE FROM bank_mappings
WHERE bank_code = 'Techcombank';
