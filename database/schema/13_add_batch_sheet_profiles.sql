-- Additive migration 13 for the legacy Postgres fallback.

CREATE TABLE IF NOT EXISTS public.batch_export_sheet_profiles (
  bank_type TEXT PRIMARY KEY,
  sheet_name TEXT NOT NULL,
  data_start_row INTEGER NOT NULL,
  columns_json JSONB,
  updated_at TIMESTAMPTZ DEFAULT now()
);

INSERT INTO public.batch_export_sheet_profiles (bank_type, sheet_name, data_start_row, columns_json) VALUES
  ('MBB', 'eMB_BulkPayment', 3, '[{"col":"A","field":"spacer","header":""},{"col":"B","field":"index","header":"STT"},{"col":"C","field":"bank_number","header":"Số tài khoản"},{"col":"D","field":"receiver_name","header":"Tên người thụ hưởng"},{"col":"E","field":"mapped_bank_name","header":"Ngân hàng thụ hưởng/Chi nhánh"},{"col":"F","field":"amount","header":"Số tiền"},{"col":"G","field":"note","header":"Nội dung chuyển khoản"}]'::jsonb),
  ('VIB', 'Chuyển tiền nhanh 247', 5, '[{"col":"A","field":"index","header":"STT"},{"col":"B","field":"receiver_name","header":"Tên người nhận"},{"col":"C","field":"bank_number","header":"Số tài khoản nhận"},{"col":"D","field":"amount","header":"Số tiền chuyển"},{"col":"E","field":"note","header":"Nội dung giao dịch"},{"col":"F","field":"mapped_bank_name","header":"Tên ngân hàng nhận"}]'::jsonb)
ON CONFLICT (bank_type) DO NOTHING;

INSERT INTO public.bank_mappings (bank_code, short_name, mbb_name, aliases) VALUES
  ('HDB', 'HDBank', 'Phát triển nhà TP HCM (HDB)', '[]'::jsonb)
ON CONFLICT (bank_code) DO NOTHING;

INSERT INTO public.batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
  ('MBB', 'HDB', 'Phát triển nhà TP HCM (HDB)')
ON CONFLICT (export_bank_type, bank_code) DO NOTHING;
