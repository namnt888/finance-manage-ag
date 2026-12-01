---
description: "Chốt sổ công nợ cuối tháng, tạo bút toán Rollover sang kỳ mới & Sync Google Sheet"
---

# /rollover — Chốt sổ công nợ cuối tháng, tạo bút toán Rollover sang kỳ mới & Sync Google Sheet

> 📚 **Skill gốc:** `skills/debt/debt-rollover/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc `skills/debt/debt-rollover/SKILL.md`.
2. Kiểm tra công nợ theo người và kỳ tại Live DB (Turso):
```bash
python3 scripts/neon_cli.py debts
```
3. Sau khi tất toán / chuyển kỳ, đồng bộ lại Google Sheet bằng `python3 scripts/neon_cli.py sync-sheet --person "<TEN>" --cycle "<YYYY-MM>"`.

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
