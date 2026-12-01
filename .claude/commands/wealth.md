---
description: "Quản lý danh mục Vàng, Quỹ, Tiết kiệm & Tài sản ròng (Net Worth)"
---

# /wealth — Quản lý danh mục Vàng, Quỹ, Tiết kiệm & Tài sản ròng (Net Worth)

> 📚 **Skill gốc:** `skills/wealth/wealth-gold/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc `skills/wealth/wealth-gold/SKILL.md` và `wealth/gold-ledger.md`.
2. Kiểm tra số dư các tài khoản `investment` và `savings` qua `python3 scripts/neon_cli.py balances`.

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
