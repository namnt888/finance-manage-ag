---
description: "Tạo báo cáo phân tích tài chính, dòng tiền In/Out, lợi nhuận Cashback & nợ hàng tháng"
---

# /report — Tạo báo cáo phân tích tài chính, dòng tiền In/Out, lợi nhuận Cashback & nợ hàng tháng

> 📚 **Skill gốc:** `skills/reports/monthly-report/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc `skills/reports/monthly-report/SKILL.md`.
2. Tổng hợp dữ liệu từ `v_account_available_balance`, `v_card_cycle_cashback`, `v_person_cycle_debt` và xuất báo cáo vào `reports/YYYY-MM-summary.md`.

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
