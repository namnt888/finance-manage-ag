---
description: "Bóc tách ảnh chụp màn hình chuyển khoản / biến động số dư thành giao dịch Live DB (Turso)"
---

# /image-txn — Bóc tách ảnh chụp màn hình chuyển khoản / biến động số dư thành giao dịch Live DB (Turso)

> 📚 **Skill gốc:** `skills/transactions/samsung-image-to-txn/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc `skills/transactions/samsung-image-to-txn/SKILL.md`.
2. Trích xuất Số tiền, Tài khoản/Thẻ nguồn, Người nhận, Nội dung và gọi `python3 scripts/neon_cli.py submit-txn`.

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
