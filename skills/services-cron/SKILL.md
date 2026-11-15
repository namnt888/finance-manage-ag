---
name: services-cron
description: Kiểm tra và chạy định kỳ hàng tháng các dịch vụ dùng chung (Google One, YouTube, iCloud) trong bảng services & subscriptions, tự động bỏ qua các slot đã đóng trước (prepaid_until), tạo giao dịch chia tiền vào sổ nợ từng thành viên, tịnh tiến next_due +1 tháng, đồng bộ Google Sheet và cập nhật Snapshot.
---

# 🔁 Skill: Chạy Cron Dịch Vụ Dùng Chung Hàng Tháng (`/services-cron`)

Dùng skill này vào đầu tháng hoặc khi người dùng yêu cầu kiểm tra / chạy cron các gói dịch vụ dùng chung (`Google One`, `Youtube`, `iCloud`).

---

## 1. Lệnh Thực Thi
1. **Xem trước (Dry-Run — mặc định, chưa ghi DB):**
   ```bash
   python3 scripts/neon_cli.py run-services-cron
   ```
   *(Có thể truyền `--date 2026-12-01` để mô phỏng ngày đầu tháng kế tiếp.)*
2. **Chạy thật (`--execute`):**
   ```bash
   python3 scripts/neon_cli.py run-services-cron --execute
   ```
   - Chỉ xử lý các slot có `is_active = true` và `next_due <= CURRENT_DATE` và `(prepaid_until IS NULL OR prepaid_until <= CURRENT_DATE)`.
   - Tự động chia `price_per_cycle / total_slots` cho từng slot.
   - Tạo giao dịch qua `submit_agent_txn`, tịnh tiến `next_due = next_due + 1 month`, đồng bộ Google Sheet cho tất cả thành viên bị ảnh hưởng và làm mới `neon_snapshot.json`.

---

## 2. Cài Đặt Chạy Tự Động Trên macOS (`crontab`)
Để máy Mac tự chạy vào **09:00 sáng ngày 01 hàng tháng**:
```bash
0 9 1 * * cd /Users/rei/Github/finance-manage-ag && /usr/bin/python3 scripts/neon_cli.py run-services-cron --execute >> /tmp/finance_services_cron.log 2>&1
```
