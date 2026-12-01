---
description: "Tư vấn chọn thẻ quẹt tối ưu Cashback & kiểm tra hạn mức Min-Spend / Cap còn lại"
---

# /advisor — Tư vấn chọn thẻ quẹt tối ưu Cashback & kiểm tra hạn mức Min-Spend / Cap còn lại

> 📚 **Skill gốc:** `skills/cards/card-advisor/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc `skills/cards/card-advisor/SKILL.md` và `accounts/cards/_INDEX.md`.
2. Chạy lệnh kiểm tra tiến độ chi tiêu & Cap hoàn tiền thực tế của các thẻ trong kỳ:
```bash
python3 scripts/neon_cli.py cashback
```
3. Đối chiếu MCC / ngành hàng trong `accounts/cards/<slug>.md` để đề xuất thẻ có tỷ lệ hoàn cao nhất và còn Cap.

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
