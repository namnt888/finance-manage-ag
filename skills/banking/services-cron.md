---
name: services-cron
description: Quy trình 3 bước vận hành tài khoản Vcb Digi (0441000804422) và các dịch vụ dùng chung hàng tháng (Google One, YouTube, iCloud) — nạp holding vào Vcb Digi, chạy cron chia nợ theo slot, và ghi nhận bill thanh toán thật cho nhà cung cấp.
triggers:
  - /services-cron
  - vcb digi
  - paid service
  - youtube
  - icloud
  - google one
---

# 🔁 Skill: Luồng `Vcb Digi` & Dịch Vụ Dùng Chung Hàng Tháng (`/services-cron`)

Dùng skill này cho toàn bộ vòng đời thanh toán các gói dịch vụ dùng chung (**Google One**, **Youtube**, **iCloud**) qua tài khoản trung gian **Vcb Digi (`0441000804422`)**.

---

## 1. Kiến Trúc & Nguyên Tắc Tách Biệt
Trên Neon DB, mỗi gói dịch vụ dùng chung có **3 luồng giao dịch tách biệt** trên `Vcb Digi` (không được gộp nhầm với nhau):

1. **Bước 1 — Nạp tiền giữ chỗ (`Holding`) vào `Vcb Digi`:** chuyển tiền từ `Vcb Salad` hoặc `VPBank` sang `Vcb Digi` (`Internal Transfer`).
2. **Bước 2 — Chia công nợ cho từng thành viên đầu tháng (`run-services-cron`):** tự động tạo các giao dịch `expense` (`subtype = lent`, `person_name = <thành viên>`) trên `Vcb Digi`, bỏ qua các slot đã đóng trước (`prepaid_until`), tịnh tiến `next_due +1 tháng` và đồng bộ Google Sheet.
3. **Bước 3 — Ghi nhận thanh toán thật cho Apple / Google (`Bills & Utilities`):** khi `Vcb Digi` thực sự bị trừ tiền trên sao kê bank, ghi `expense` (`person = NULL`, `category = Bills & Utilities`) để số dư `Vcb Digi` khớp 100% với app Vietcombank.

> **Chi tiết DB:** Bảng `public.services` để `account_id = SERVICE_PENDING`, nhưng toàn bộ slot trong `public.subscriptions` trỏ `account_id = Vcb Digi`, nên `run-services-cron` ưu tiên lấy `Vcb Digi` (`COALESCE(a_sub.name, a_srv.name)`).

---

## 2. Bước 1 — Nạp Tiền Holding Vào `Vcb Digi`
Tổng chi phí hiện tại của 3 gói active (6 slot/gói):
- **Google One:** `133,000 ₫`
- **Youtube:** `175,456 ₫`
- **iCloud:** `299,000 ₫` *(hoặc `258,900 ₫` tuỳ chu kỳ cũ)*

Khi chuyển tiền từ `VPBank` (hoặc `Vcb Salad`) sang `Vcb Digi`, ghi **cặp 2 vế `Internal Transfer`**:
```bash
python3 scripts/neon_cli.py submit-batch --json '[
  {"amount": 500000, "type": "expense", "account": "VPBank",   "category": "Internal Transfer", "note": "Chuyển VPBank -> Vcb Digi (holding chờ paid service)"},
  {"amount": 500000, "type": "income",  "account": "Vcb Digi", "category": "Internal Transfer", "note": "Từ VPBank chuyển sang (holding chờ paid service)"}
]'
```

---

## 3. Bước 2 — Chạy Cron Chia Công Nợ Theo Slot (`run-services-cron`)
Chạy vào **ngày 01 hàng tháng** (hoặc khi cần kiểm tra slot đến hạn):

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
   - Tạo giao dịch `lent` qua `submit_agent_txn` trên `Vcb Digi`, tịnh tiến `next_due = next_due + 1 month`, đồng bộ Google Sheet cho tất cả thành viên bị ảnh hưởng và làm mới `neon_snapshot.json`.

---

## 4. Bước 3 — Ghi Bill Thanh Toán Thực Tế (`Bills & Utilities`)
Khi Apple / Google trừ tiền thật trên tài khoản `Vcb Digi`:
- **Type:** `expense`
- **Account:** `Vcb Digi`
- **Category:** `Bills & Utilities`
- **Person:** `NULL` *(KHÔNG gắn `person`, vì nợ đã chia ở Bước 2)*
- **Notes:** `"Thanh toán YouTube"` / `"Thanh toán iCloud"` / `"Thanh toán Google One"`

```bash
python3 scripts/neon_cli.py submit-txn \
  --amount 175456 \
  --type expense \
  --account "Vcb Digi" \
  --category "Bills & Utilities" \
  --note "Thanh toán YouTube"
```

---

## 5. Cài Đặt Chạy Tự Động Trên macOS (`crontab`)
Để máy Mac tự chạy Bước 2 vào **09:00 sáng ngày 01 hàng tháng**:
```bash
0 9 1 * * cd /Users/rei/Github/finance-manage-ag && /usr/bin/python3 scripts/neon_cli.py run-services-cron --execute >> /tmp/finance_services_cron.log 2>&1
```
