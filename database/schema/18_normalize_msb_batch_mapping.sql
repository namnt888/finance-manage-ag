INSERT INTO public.bank_mappings (bank_code, short_name, mbb_name, vib_name, aliases) VALUES
  ('MSB', 'MSB', 'Hàng hải (MSB)', 'MSB', '["MSB","MSB Online","MSB mDigi","Hàng hải (MSB)"]'::jsonb)
ON CONFLICT (bank_code) DO UPDATE SET
  short_name = EXCLUDED.short_name,
  mbb_name = EXCLUDED.mbb_name,
  vib_name = EXCLUDED.vib_name,
  aliases = EXCLUDED.aliases;

INSERT INTO public.batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
  ('MBB', 'MSB', 'Hàng hải (MSB)')
ON CONFLICT (export_bank_type, bank_code) DO UPDATE SET display_name = EXCLUDED.display_name;
