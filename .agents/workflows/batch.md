---
description: "Chạy luồng Batch Transfer thanh toán thẻ tín dụng & xuất file Excel MBB / VIB"
---

# /batch — Chạy luồng Batch Transfer thanh toán thẻ tín dụng & xuất file Excel MBB / VIB

> 📚 **Skill gốc:** `skills/banking/batch-transfer/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc hướng dẫn tại `skills/banking/batch-transfer/SKILL.md`, `accounts/banks/_INDEX.md` và `batches/templates/_TEMPLATE_SCHEMAS.md`.
2. Kiểm tra danh sách thẻ đến hạn và các khoản chờ trích nợ tự động:
```bash
python3 scripts/neon_cli.py pending-batches
python3 scripts/neon_cli.py balances --type credit_card
```
3. Phân biệt rõ nhóm `LINKED_BANK_WAIT_DEBIT` (chuyển về TK Bank gốc chờ trích nợ) và `DIRECT_CARD_PAY` (trả thẳng thẻ).
4. Xuất file `.xlsx` theo đúng mẫu ngân hàng nguồn (`mbb.xlsx` hoặc `vib.xlsx`) qua `python3 scripts/batch_xlsx.py generate`.

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
