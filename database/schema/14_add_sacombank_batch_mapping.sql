-- Add canonical Sacombank code and MBB dropdown label for legacy Postgres.

INSERT INTO public.bank_mappings (bank_code, short_name, mbb_name, vib_name, aliases) VALUES
  ('STB', 'Sacombank', 'Sacombank (STB)', NULL, '["Sacombank","SACOMBANK","Sacombank (STB)"]'::jsonb)
ON CONFLICT (bank_code) DO UPDATE SET
  short_name = EXCLUDED.short_name,
  mbb_name = EXCLUDED.mbb_name,
  vib_name = EXCLUDED.vib_name,
  aliases = EXCLUDED.aliases;

INSERT INTO public.batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
  ('MBB', 'STB', 'Sacombank (STB)')
ON CONFLICT (export_bank_type, bank_code) DO NOTHING;
