INSERT INTO categories (id, code, name, type, is_active)
VALUES ('b1000000-0000-4000-8000-000000000001', 'balance_adjustment', 'Balance Adjustment', 'system', 1)
ON CONFLICT(id) DO UPDATE SET
  code = excluded.code,
  name = excluded.name,
  type = excluded.type,
  is_active = 1;
