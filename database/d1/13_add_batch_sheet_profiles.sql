-- Additive migration 13: fixed Google Sheet target and data start row per bank template.

CREATE TABLE IF NOT EXISTS batch_export_sheet_profiles (
  bank_type TEXT PRIMARY KEY,
  sheet_name TEXT NOT NULL,
  data_start_row INTEGER NOT NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO batch_export_sheet_profiles (bank_type, sheet_name, data_start_row) VALUES
  ('MBB', 'eMB_BulkPayment', 3),
  ('VIB', 'Chuyển tiền nhanh 247', 5);

INSERT OR IGNORE INTO bank_mappings (bank_code, short_name, mbb_name, aliases) VALUES
  ('HDB', 'HDBank', 'Phát triển nhà TP HCM (HDB)', '[]');

INSERT OR IGNORE INTO batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
  ('MBB', 'HDB', 'Phát triển nhà TP HCM (HDB)');
