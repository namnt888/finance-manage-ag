---
description: "Đối soát sao kê ngân hàng / thẻ tín dụng với sổ cái Live DB (Turso)"
---

# /reconcile — Đối soát sao kê ngân hàng / thẻ tín dụng với sổ cái Live DB (Turso)

> 📚 **Skill gốc:** `skills/reports/reconcile-statement/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc `skills/reports/reconcile-statement/SKILL.md`.
2. Truy vấn các giao dịch trong kỳ sao kê qua `python3 scripts/neon_cli.py sql` và đối chiếu chênh lệch.

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
