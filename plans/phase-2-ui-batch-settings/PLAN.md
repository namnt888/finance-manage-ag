# 📋 Kế Hoạch Triển Khai Phase 2: Fix Services Snapshot, Batch Excel 2-Way Auto-Paid & UI Autocomplete Toàn Hệ Thống

> **Trạng thái:** `READY FOR APPROVAL` (Chưa sửa code)

---

## Mục A — Fix `05-Services-Subscriptions.md` (đang hiện 0) & Nâng cấp `08-System-Settings.md`

### 1. Nguyên nhân `05-Services-Subscriptions.md` hiện toàn `0`
- File [05-Services-Subscriptions.md](../../dashboards/05-Services-Subscriptions.md) đọc `snap.services` và `snap.subscriptions` từ `dashboards/_data/neon_snapshot.json`.
- Khi tính năng **Live DB Refresh** trên Obsidian gọi `GET /api/snapshot` của Cloudflare Worker ([index.js](../../bridges/cloudflare-worker/src/index.js)), endpoint này chỉ trả `{ balances, people, recent_txns, cashback, debts }` mà **thiếu `services` và `subscriptions`**, dẫn đến ghi đè làm mất 2 mảng này trong snapshot.
- **Giải pháp:**
  1. Bổ sung query `services` và `subscriptions` (JOIN `services`, `people`, `accounts`) vào `GET /api/snapshot` trong [index.js](../../bridges/cloudflare-worker/src/index.js).
  2. Chạy lại `python3 scripts/neon_cli.py sync-snapshot` để khôi phục dữ liệu ngay trên máy local.

### 2. Nâng cấp [08-System-Settings.md](../../dashboards/08-System-Settings.md)
- Chuyển trường **Tài khoản nhận lương** (và TK nguồn/đích dịch vụ) từ `<input text>` sang **Searchable Autocomplete Dropdown có hiển thị logo/ảnh (`image_url`)** đọc từ `neon_snapshot.json` (tìm theo tên & chọn nhanh).

---

## Mục B — Quy Trình Batch Excel + Phân Phối 2 Chế Độ (`Wait Auto-Pay` vs `Direct Card Pay`)

### 1. Pre-fill Excel Batch từ dữ liệu đã nhập trên Telegram/Gemini
- Mở rộng [scripts/batch_xlsx.py](../../scripts/batch_xlsx.py) thêm tùy chọn `--from-autopay-month YYYY-MM`:
  - Tự động đọc các khoản `statement_amount > 0` từ `card_autopay_cycles` / `card_autopay_items` trên Turso Live DB.
  - Tự động map sang đúng thông tin nhận (`receiver_name`, `bank_number`, `bank_code`) của từng thẻ/bank và xuất ra đúng template Excel của ngân hàng (`batches/templates/mbb.xlsx`, `vib.xlsx`, ...).

### 2. Luồng 2 chế độ sau khi chuyển Batch
1. **Nạp vốn vào Bank phân phối (VD `VPBank` → `MBB Bank` `20tr`):**
   - Ghi nhận 1 cặp `Internal Transfer` (`VPBank` out → `MBB Bank` in, ghi chú `Nạp vốn chờ phân phối Batch YYYY-MM`).
2. **Phân phối Batch từ `MBB Bank` ra 2 loại đích:**
   - **Loại 1 — Bank trung gian chờ Auto-Pay (`LINKED_BANK_WAIT_DEBIT`, VD `Techcombank`, `MSB`, `Shinhan`):**
     - `MBB Bank` → `Techcombank`: số dư `Techcombank` tăng lên.
     - Vào `08:00` ngày `T-1` / `T-0`: hệ thống đối chiếu `statement_amount` trong Batch (VD `25k`) với `own_balance` thực tế của `Techcombank` (VD mới chuyển `24k`) → **phát hiện thiếu `1k`** → bắn cảnh báo Telegram nạp thêm.
     - Vào `17:00` ngày `T-0`: hỏi xác nhận *"Thẻ đã auto-pay xong chưa?"* → bấm Confirm → tạo cặp `Internal Transfer` / `Credit Pay` từ `Techcombank` → Thẻ tương ứng.
   - **Loại 2 — Chuyển thẳng vào Thẻ tín dụng (`DIRECT_CARD_PAY`, không qua trung gian):**
     - Ngay lúc chuyển từ `MBB Bank` vào thẳng thẻ → `available_balance` của thẻ tăng lên và dư nợ giảm xuống ngay lập tức.
     - **Cơ chế Auto-Paid Detection (bổ sung vào `autopay_cycle.mjs`):** trước khi bắn nhắc `T-1` / `T-0` và `17:00`, hệ thống kiểm tra trong `public.transactions` xem thẻ đó trong kỳ `YYYY-MM` đã có giao dịch `income` (`Internal Transfer` / `Credit Pay`) với tổng `>= statement_amount` chưa. Nếu đã đủ → **tự động đánh dấu `item.status = 'paid'`** (nếu cả cụm đều paid thì `cycle.status = 'completed'`) và thông báo *"✅ Thẻ đã paid trực tiếp lúc chuyển batch — tắt nhắc trước hạn"*.

---

## Mục C — Enhance UI `02-People-Debt-Matrix.md` & Component Autocomplete + Year↔Cycle Cascade Toàn Cục

### 1. Component dùng chung `dashboards/_views/ui_components.js`
- Xây dựng **Searchable Autocomplete Dropdown** dùng chung cho toàn bộ Obsidian Dashboards:
  - Gõ từ khoá lọc realtime (hỗ trợ tiếng Việt không dấu), hiển thị **ảnh đại diện / logo (`image_url`)** + badge phụ, chọn nhanh bằng click hoặc phím `Enter`.
- Áp dụng đồng bộ thay thế dropdown thường tại:
  - [02-People-Debt-Matrix.md](../../dashboards/02-People-Debt-Matrix.md)
  - [08-System-Settings.md](../../dashboards/08-System-Settings.md)
  - [entity_txns.js](../../dashboards/_views/entity_txns.js) (tất cả trang Account, Card, Yield Pocket, Person).

### 2. Nâng cấp chi tiết [02-People-Debt-Matrix.md](../../dashboards/02-People-Debt-Matrix.md)
- **Ô Search nhanh:** lọc theo tên người, biệt danh (`person_label`), kỳ nợ, số tiền.
- **Hiển thị Avatar người (`image_url`):** hình tròn nhỏ sắc nét bên cạnh tên từng người (có chữ cái fallback nếu chưa có ảnh).
- **Bộ lọc nâng cao (dùng Autocomplete):**
  - **Người nợ** (có avatar + search)
  - **Thao tác / Trạng thái** (`🔥 Còn nợ / Cần Repay`, `✅ Đã trả hết`, `📄 Có Google Sheet`, `Tất cả`)
  - **Năm (`Year` Autocomplete: `ALL` | `2026` | `2025`...)**
  - **Kỳ nợ (`Cycle` Autocomplete — cascade theo Năm đã chọn)**
  - **Nút nhanh `♾️ Entire All`**
- **Quy tắc Cascade Năm ↔ Kỳ nhất quán 100% (Zero-Conflict):**
  - Chọn `Year = 2026` → dropdown `Cycle` chỉ hiện các kỳ `2026-xx`; nếu `Cycle` hiện tại không thuộc năm `2026` thì tự reset `Cycle = ALL` (nghĩa là xem trọn năm `2026`).
  - Chọn `Cycle = 2025-10` → tự động cập nhật `Year = 2025`.
  - Bấm **`♾️ Entire All`** (hoặc chọn `Year = ALL`) → **cả `Year` lẫn `Cycle` đồng bộ về `ALL`**.
- **Sort mặc định & Icon Sort mọi cột số:**
  - Mặc định luôn sort **Còn nợ (`net_debt > 0`) & Dư nợ lớn nhất lên trên đầu** (`net_debt DESC`).
  - Bấm trực tiếp vào tiêu đề các cột số (`Tổng gốc ↕`, `Cashback ↕`, `Phải trả ↕`, `Đã trả ↕`, `Còn nợ ↕`) để đảo chiều tăng/giảm (`↑ / ↓`).
