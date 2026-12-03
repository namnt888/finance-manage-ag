---
name: services-cron
description: Quy trình tự động 100% qua GitHub Actions cho tài khoản Vcb Digi (0441000804422) và các dịch vụ dùng chung hàng tháng (Google One, YouTube, iCloud) — nạp holding từ Vcb Salad, chia công nợ đều theo slot & sync Google Sheet ngày 01 hàng tháng, và ghi bill thanh toán thật theo ngày trừ tiền.
triggers:
  - /services-cron
  - vcb digi
  - paid service
  - youtube
  - icloud
  - google one
---

# 🔁 Skill: Luồng Tự Động `Vcb Digi` & Dịch Vụ Dùng Chung (`/services-cron`)

Toàn bộ vòng đời 3 bước của dịch vụ dùng chung (**Google One**, **YouTube**, **iCloud**) trên **Vcb Digi (`0441000804422`)** đã được **tự động hóa 100% trên GitHub Actions** (không cần chạy tay hàng tháng):

---

## 1. Lịch Chạy Tự Động (GitHub Actions)

| Bước | GitHub Action Workflow | Lịch chạy (Giờ VN) | Script / Lệnh | Tác vụ tự động |
|---|---|---|---|---|
| **Bước 1 & 3** | `Finance OS — Services Autopay (Vcb Digi)` ([services-autopay.yml](../../../.github/workflows/services-autopay.yml)) | **07:10 mỗi ngày** (`10 0 * * *` UTC) | `python3 scripts/services_autopay.py --execute` | • Đầu tháng tự chuyển `629,812 ₫` (`Internal Transfer`) từ `Vcb Salad` → `Vcb Digi` (chống trùng).<br>• Đến ngày cố định tự ghi `Bills & Utilities` trên `Vcb Digi`: **01** Google One (`145,456 ₫`), **18** iCloud (`308,900 ₫`), **20** YouTube (`175,456 ₫`). |
| **Bước 2** | `Finance OS — Services Member Split & Sheet Sync (1st Monthly)` ([services-member-split.yml](../../../.github/workflows/services-member-split.yml)) | **07:15 ngày 01 hàng tháng** (`15 0 1 * *` UTC) | `python3 scripts/neon_cli.py run-services-cron --execute` | • Quét `public.subscriptions` đang active (`prepaid_until` đã hết hoặc `NULL`).<br>• Chia đều `price_per_cycle / total_slots` thành giao dịch `lent` trên `SERVICE_PENDING` cho từng thành viên.<br>• Tịnh tiến `next_due +1 tháng`, đồng bộ Google Sheet cho tất cả thành viên và commit `neon_snapshot.json`. |

> **Lưu ý chống trùng (Idempotent):**
> - `services_autopay.py` kiểm tra `notes + YYYY-MM` trong DB trước khi ghi nên chạy hàng ngày không bao giờ ghi trùng.
> - `run-services-cron` chỉ xử lý slot có `next_due <= today` và sau khi ghi sẽ cộng `next_due + 1 month` ngay, nên chạy lại cũng không bị trùng.

### Worker hourly scheduler — Phase 5A

Luồng Worker đọc System Settings riêng với các GitHub Actions/CLI ở trên. Chỉ khi không có record mới dùng defaults; lỗi đọc, JSON hoặc kiểu cấu hình làm dừng automation với mã lỗi an toàn. Auto-transfer theo lịch dùng **một** `type=transfer` qua ledger, key `system:services-transfer:YYYY-MM`, hai vế commit/rollback cùng nhau. Retry cùng kỳ trả receipt gốc, không tạo thêm giao dịch hay gửi lại thông báo chuyển tiền. Thông báo chỉ dùng UUID và số dư primary từ receipt sau commit; thiếu summary hoặc mất acknowledgement phải đối soát key, không tự retry/repair. Giao dịch legacy khớp note trong tháng vẫn được bỏ qua để tránh ghi trùng; không tự vá vế còn thiếu.

---

## 2. Chạy Thủ Công / Kiểm Tra Khi Cần (CLI)
1. **Xem trước chia slot thành viên (Dry-Run):**
   ```bash
   python3 scripts/neon_cli.py run-services-cron
   # Hoặc mô phỏng ngày khác:
   python3 scripts/neon_cli.py run-services-cron --date 2026-12-01
   ```
2. **Chạy chia slot thật ngay lập tức:**
   ```bash
   python3 scripts/neon_cli.py run-services-cron --execute
   ```
   Khi phục hồi chu kỳ đã bị tịnh tiến sai nhưng chưa có giao dịch, truyền đúng ngày mốc:
   ```bash
   python3 scripts/neon_cli.py run-services-cron --execute --date 2026-12-01
   ```
3. **Xem trước Autopay `Vcb Salad -> Vcb Digi` + bill theo ngày:**
   ```bash
   python3 scripts/services_autopay.py --date 2026-12-20
   ```
