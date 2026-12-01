-- Additive migration 12: versioned bank export profiles.
-- Templates remain in the private repository; only checked metadata/config is stored in Turso.

CREATE TABLE IF NOT EXISTS batch_export_profiles (
  bank_type TEXT PRIMARY KEY,
  template_path TEXT NOT NULL,
  template_sha256 TEXT NOT NULL,
  profile_version INTEGER NOT NULL DEFAULT 1,
  target_sheet_xml TEXT NOT NULL,
  header_row INTEGER NOT NULL,
  start_row INTEGER NOT NULL,
  bank_name_field TEXT NOT NULL,
  columns_json TEXT NOT NULL,
  note_template TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS batch_export_bank_mappings (
  export_bank_type TEXT NOT NULL,
  bank_code TEXT NOT NULL,
  display_name TEXT NOT NULL,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (export_bank_type, bank_code)
);

INSERT OR IGNORE INTO batch_export_bank_mappings (export_bank_type, bank_code, display_name)
SELECT 'MBB', bank_code, mbb_name
FROM bank_mappings
WHERE mbb_name IS NOT NULL AND TRIM(mbb_name) <> '';

INSERT OR IGNORE INTO batch_export_bank_mappings (export_bank_type, bank_code, display_name)
SELECT 'VIB', bank_code, vib_name
FROM bank_mappings
WHERE vib_name IS NOT NULL AND TRIM(vib_name) <> '';

INSERT OR IGNORE INTO batch_export_profiles (
  bank_type, template_path, template_sha256, profile_version, target_sheet_xml,
  header_row, start_row, bank_name_field, columns_json, note_template, is_active
) VALUES
  (
    'MBB',
    'batches/templates/mbb.xlsx',
    '767ec8311e09cc138332c83909d7481724b2588809b9c0f98ee6b063548181eb',
    1,
    'xl/worksheets/sheet1.xml',
    2,
    3,
    'mbb_name',
    '[{"col":"A","field":"index","type":"number","style":"3","header":"STT (Ord. No.) (1)"},{"col":"B","field":"bank_number","type":"string","style":"3","header":"Số tài khoản (Account No.) (2)"},{"col":"C","field":"receiver_name","type":"string","style":"3","header":"Tên người thụ hưởng (Beneficiary) (3)"},{"col":"D","field":"mapped_bank_name","type":"string","style":"3","header":"Ngân hàng thụ hưởng/Chi nhánh (Beneficiary Bank) (4)"},{"col":"E","field":"amount","type":"number","style":"4","header":"Số tiền (Amount) (5)"},{"col":"F","field":"note","type":"string","style":"3","header":"Nội dung chuyển khoản (Payment Detail) (6)"}]',
    '{card_name} {phase} {month_label} by {bank_label}',
    1
  ),
  (
    'VIB',
    'batches/templates/vib.xlsx',
    'e259d06bf55ee233371c56ee054e18a4381309a8899351a5cb9de03694356f35',
    1,
    'xl/worksheets/sheet1.xml',
    4,
    5,
    'vib_name',
    '[{"col":"A","field":"index","type":"number","style":"30","header":"STT"},{"col":"B","field":"receiver_name","type":"string","style":"32","header":"Tên người nhận"},{"col":"C","field":"bank_number","type":"string","style":"31","header":"Số tài khoản nhận"},{"col":"D","field":"amount","type":"number","style":"33","header":"Số tiền chuyển"},{"col":"E","field":"note","type":"string","style":"36","header":"Nội dung giao dịch"},{"col":"F","field":"mapped_bank_name","type":"string","style":"37","header":"Tên ngân hàng nhận"}]',
    '{card_name} {phase} {month_label} by {bank_label}',
    1
  );
