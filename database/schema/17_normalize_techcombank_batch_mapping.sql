INSERT INTO public.bank_mappings (bank_code, short_name, mbb_name, vib_name, aliases) VALUES
  ('TCB', 'Techcombank', 'Kỹ Thương (TCB)', 'Techcombank', '["TCB","Techcombank","Techcombank Everyday"]'::jsonb)
ON CONFLICT (bank_code) DO UPDATE SET
  short_name = EXCLUDED.short_name,
  mbb_name = EXCLUDED.mbb_name,
  vib_name = EXCLUDED.vib_name,
  aliases = EXCLUDED.aliases;

DELETE FROM public.batch_export_bank_mappings WHERE bank_code = 'Techcombank';
DELETE FROM public.bank_mappings WHERE bank_code = 'Techcombank';

INSERT INTO public.batch_export_bank_mappings (export_bank_type, bank_code, display_name) VALUES
  ('MBB', 'TCB', 'Kỹ Thương (TCB)')
ON CONFLICT (export_bank_type, bank_code) DO UPDATE SET display_name = EXCLUDED.display_name;
