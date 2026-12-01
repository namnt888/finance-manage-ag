-- Add canonical Sacombank code and MBB dropdown label.

INSERT OR REPLACE INTO bank_mappings (bank_code, short_name, mbb_name, vib_name, aliases) VALUES
  ('STB', 'Sacombank', 'Sacombank (STB)', NULL, '["Sacombank","SACOMBANK","Sacombank (STB)"]');

INSERT OR IGNORE INTO batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
  ('MBB', 'STB', 'Sacombank (STB)');
