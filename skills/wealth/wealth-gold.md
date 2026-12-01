---
name: wealth-gold
description: Track Gold holdings (SJC, Nhẫn 9999), Certificates of Deposit (Chứng chỉ tiền gửi MBB), and Investment Funds (Chứng chỉ quỹ ABBank) with live PnL valuation.
triggers:
  - /wealth
  - /gold
  - mua vàng
  - giá vàng
  - đầu tư
---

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
