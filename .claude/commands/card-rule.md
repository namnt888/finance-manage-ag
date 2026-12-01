---
description: "Tự động tìm kiếm & cập nhật quy tắc Cashback thẻ tín dụng mới từ rcgv.vn"
---

# /card-rule — Tự động tìm kiếm & cập nhật quy tắc Cashback thẻ tín dụng mới từ rcgv.vn

> 📚 **Skill gốc:** `skills/cards/card-rule-fetcher/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc `skills/cards/card-rule-fetcher/SKILL.md`.
2. Chạy công cụ tự động tra cứu trên `rcgv.vn`:
```bash
python3 scripts/rcgv_card_rules.py fetch --card "<TEN_THE>"
```

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
