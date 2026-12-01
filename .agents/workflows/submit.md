---
description: "Ghi nhận giao dịch tài chính (Chi tiêu, Thu nợ, Cho vay, Chuyển khoản, Rút Hũ Sinh Lời) + Tự động Sync Google Sheet"
---

# /submit — Ghi nhận giao dịch tài chính (Chi tiêu, Thu nợ, Cho vay, Chuyển khoản, Rút Hũ Sinh Lời) + Tự động Sync Google Sheet

> 📚 **Skill gốc:** `skills/transactions/submit-txn/SKILL.md`

## Quy trình thực thi chuẩn
1. Đọc hướng dẫn chi tiết tại `skills/transactions/submit-txn/SKILL.md` và `accounts/banks/_INDEX.md`.
2. Lưu ý quy tắc Hũ Sinh Lời (`Vpbank Premier`, `MSB Saving`, `Shinhan Premier`): Finance Bridge write path (`submit_finance_transaction` / CLI `submit-txn`) tự động rút hũ về TK gốc (`VPBank`, `MSB`, `Shinhan`) trước khi chuyển đi.
3. Thực thi lệnh qua CLI chuẩn (tự động đồng bộ Google Sheet & cập nhật Snapshot iPad):
```bash
python3 scripts/neon_cli.py submit-txn --amount <SO_TIEN> --type <expense|income|transfer> --account "<TEN_TK_HOAC_THE>" --person "<TEN_NGUOI>" --note "<GHI_CHU>" --shop "<SHOP_HOAC_BANK>"
```

Sau khi hoàn tất bất kỳ thay đổi dữ liệu nào trên DB, luôn đảm bảo chạy:
```bash
python3 scripts/neon_cli.py sync-snapshot
```
