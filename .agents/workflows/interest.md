---
description: "Quản lý Hũ Sinh Lời (Vpbank Premier, MSB Saving, Shinhan Premier) & đối chiếu lãi"
---

# /interest — Quản lý Hũ Sinh Lời (Vpbank Premier, MSB Saving, Shinhan Premier) & đối chiếu lãi

> 📚 **Skill gốc:** `skills/banking/yield-interest/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc `skills/banking/yield-interest/SKILL.md` và các file trong `accounts/yield-pockets/`.
2. Kiểm tra số dư riêng (`own_balance`) và số dư hợp nhất (`available_balance`) của các TK có Hũ Sinh Lời:
```bash
python3 scripts/neon_cli.py balances --type bank
```

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
