INSERT INTO public.categories (id, code, name, type, is_active)
VALUES ('b1000000-0000-4000-8000-000000000001', 'balance_adjustment', 'Balance Adjustment', 'system', true)
ON CONFLICT(id) DO UPDATE SET
  code = EXCLUDED.code,
  name = EXCLUDED.name,
  type = EXCLUDED.type,
  is_active = true;
