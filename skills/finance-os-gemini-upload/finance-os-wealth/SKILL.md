---
name: finance-os-wealth
description: Vàng, quỹ và tài sản.
---

# Finance OS — Vàng, quỹ và tài sản

Bản gộp cho Gemini Knowledge, tạo từ các skill nguồn trong repo. Áp dụng quy tắc và approval của `name: finance-os-gemini-upload`.

## Nghiệp vụ `wealth-gold`

# Skill: Gold & Wealth Portfolio (`wealth-gold`)

## 1. Reference Files & Tables
- Read `accounts/wealth/_INDEX.md`.
- Yield pocket có số dư riêng và tổng family chứa bank mẹ; không cộng tổng family với số dư từng hũ vì sẽ đếm trùng. Kiểm tra Live DB thay vì coi snapshot dashboard là hiện thời.
- Query investment accounts and latest gold prices from Live DB (Turso):
  ```bash
  python3 scripts/neon_cli.py balances --type investment
  python3 scripts/neon_cli.py sql "SELECT * FROM public.gold_prices ORDER BY updated_at DESC LIMIT 10"
  ```

## 2. Recording Gold Purchase / Sale or Price Update
- Update market gold price in `public.gold_prices` via `neon_cli.py sql`.
- Record buy/sell transaction via `neon_cli.py submit-txn` against the corresponding investment account.
