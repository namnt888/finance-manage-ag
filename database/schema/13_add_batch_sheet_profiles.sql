-- Additive migration 13 for the legacy Postgres fallback.

CREATE TABLE IF NOT EXISTS public.batch_export_sheet_profiles (
  bank_type TEXT PRIMARY KEY,
  sheet_name TEXT NOT NULL,
  data_start_row INTEGER NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now()
);

INSERT INTO public.batch_export_sheet_profiles (bank_type, sheet_name, data_start_row) VALUES
  ('MBB', 'eMB_BulkPayment', 3),
  ('VIB', 'Chuyển tiền nhanh 247', 5)
ON CONFLICT (bank_type) DO NOTHING;

INSERT INTO public.bank_mappings (bank_code, short_name, mbb_name, aliases) VALUES
  ('HDB', 'HDBank', 'Phát triển nhà TP HCM (HDB)', '[]'::jsonb)
ON CONFLICT (bank_code) DO NOTHING;

INSERT INTO public.batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
  ('MBB', 'HDB', 'Phát triển nhà TP HCM (HDB)')
ON CONFLICT (export_bank_type, bank_code) DO NOTHING;
