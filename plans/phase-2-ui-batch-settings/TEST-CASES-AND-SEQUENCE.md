# 🧪 Bộ Test Cases & Sequence Diagram — Phase 2 (Mục A, B, C)

> Tài liệu hướng dẫn kiểm thử từng bước (không gãy luồng) cho **Mục A** (Services Snapshot & Settings Autocomplete), **Mục B** (Batch Excel Pre-fill + 2 chế độ chuyển tiền `Wait Auto-Pay` vs `Direct Card Pay`), và **Mục C** (`02-People-Debt-Matrix` & Year↔Cycle Cascade).

---

## 1. Sơ Đồ Tuần Tự Chi Tiết — Mục B (Batch Excel + 2 Chế Độ Chuyển Tiền)

```mermaid
sequenceDiagram
    autonumber
    participant TG as 📱 Telegram / Gemini
    participant DB as 🗄️ Turso Live DB
    participant Local as 💻 Agent Local (batch_xlsx.py)
    participant Bank as 🏦 App Bank (VPBank / MBB)
    participant Cron as ⏰ CF Worker Cron (08h & 17h)

    Note over TG,DB: BƯỚC 1 — Nhập Batch Sao Kê Các Cụm Thẻ
    TG->>DB: Nhập Batch kỳ YYYY-MM (qua /autopay Wizard hoặc Gemini MCP)
    DB-->>TG: Lưu card_autopay_cycles & card_autopay_items (VD: Tổng 20tr)

    Note over Local,DB: BƯỚC 2 — Xuất File Excel Batch Chuẩn Từng Ngân Hàng
    Local->>DB: python3 scripts/batch_xlsx.py generate --bank MBB --from-autopay-month YYYY-MM
    DB-->>Local: Trả về danh sách các thẻ cần chuyển (status != 'paid', amount > 0)
    Local-->>Bank: Xuất batches/exports/MBB_Batch_YYYYMMDD.xlsx (giữ 100% style XML)

    Note over Bank,DB: BƯỚC 3 — Chuyển Vốn Vào Bank Phân Phối (VPBank -> MBB Bank)
    Bank->>DB: Ghi 1 cặp Internal Transfer: VPBank (-20tr) -> MBB Bank (+20tr)
    Note right of DB: MBB Bank đang giữ 20tr chờ chạy file Excel Batch

    Note over Bank,DB: BƯỚC 4 — Chạy File Batch Trên MBB Bank (Phân Phối 2 Loại Đích)
    par Loại 1: Chuyển sang Bank trung gian chờ Auto-Pay (VD Techcombank)
        Bank->>DB: MBB Bank (-24k) -> Techcombank (+24k) [Chờ ngày auto-debit]
        Note right of DB: Giả sử Batch yêu cầu 25k nhưng manual chuyển mới 24k (thiếu 1k)
    and Loại 2: Chuyển thẳng vào Thẻ Tín Dụng (DIRECT_CARD_PAY)
        Bank->>DB: MBB Bank (-5tr) -> Thẻ X (+5tr) [available_balance tăng ngay lập tức]
    end

    Note over Cron,TG: BƯỚC 5 — Cron 08:00 Sáng (Ngày T-1 & T-0) — Tự Động Phân Loại
    Cron->>DB: Quét card_autopay_cycles + transactions (income trong tháng) + own_balance Bank
    alt Loại 2 (DIRECT_CARD_PAY đã nhận income >= statement_amount)
        Cron-->>DB: Auto-Paid Detection -> Đánh dấu item = 'paid', cycle = 'completed'
        Cron->>TG: ✅ Thẻ X đã paid trực tiếp lúc chuyển batch — tắt nhắc hạn!
    else Loại 1 (Techcombank chờ Auto-Pay: Batch 25k vs Số dư 24k)
        Cron->>TG: ⚠️ [08:00 AM] Techcombank thiếu thực tế 1,000 ₫ (Gợi ý nạp: 10,000 ₫)
        Note over TG: User nạp bù 1k -> Bấm nút [✅ Đã đủ tiền ở TK thanh toán] -> status = 'funded_ready'
    end

    Note over Cron,TG: BƯỚC 6 — Cron 17:00 Chiều (Ngày T-0) — Chốt Sổ Auto-Pay
    Cron->>DB: Chỉ quét cụm Loại 1 đang ở trạng thái funded_ready / batch_ready (bỏ qua Loại 2 đã completed)
    Cron->>TG: 🕔 [17:00 PM] Thẻ Techcombank đã nhận auto-pay chưa? Tạo luồng Txn Repay chứ?
    TG->>DB: User bấm [✅ Đã trả xong — Tạo luồng Txn Repay]
    DB-->>TG: Tự sinh cặp Credit Pay / Internal Transfer: Techcombank (-25k) -> Thẻ Techcombank (+25k) + UUID Receipt
```

---

## 2. Bộ Test Cases Kiểm Thử Từng Bước (A → B → C)

### 🔹 Nhóm Test Mục A — Services Snapshot & `08-System-Settings`
- **TC-A1 (Fix `05-Services-Subscriptions.md`):**
  1. Mở `dashboards/05-Services-Subscriptions.md` trên Obsidian (hoặc bấm `🔄 Refresh` / Live DB).
  2. **Kỳ vọng:** Không còn hiện `0 gói / 0 / 0 slots`; hiển thị đầy đủ 3 gói dịch vụ (**Google One**, **YouTube**, **iCloud**), tổng chi phí và toàn bộ slots thành viên.
- **TC-A2 (Autocomplete + Logo trên `08-System-Settings.md`):**
  1. Mở `dashboards/08-System-Settings.md`.
  2. Bấm vào dropdown **Tài khoản nhận lương** (và **TK Nguồn / Đích dịch vụ**).
  3. Gõ `vcb` vào ô search trong dropdown.
  4. **Kỳ vọng:** Hiện danh sách lọc realtime kèm **logo ngân hàng (`image_url`)** (`Vcb Salad`, `Vcb Digi`). Chọn đổi, tắt thử toggle **YouTube**, bấm **`💾 Lưu Settings lên Live DB`** → tổng tiền tự đổi từ `629,812 ₫` sang `454,356 ₫`, reload trang vẫn giữ nguyên. *(Nhớ bật lại YouTube sau khi test!)*

---

### 🔹 Nhóm Test Mục B — Batch Excel + 2 Chế Độ Chuyển Tiền (Không Gãy Bước)
- **TC-B1 (Nhập Batch trên Telegram không đứt mạch):**
  1. Gõ `/autopay` trên Telegram → Bấm vào **1 cụm có Bank trung gian** (VD `Techcombank Everyday #Rei` hoặc `Cụm 4 thẻ VIB`) → Bấm **`✏️ Nhập / Sửa Batch`**.
  2. Nhập số tiền test (VD `25000` cho thẻ 1, `0` cho các thẻ khác nếu có) → Bot tự lưu vào `card_autopay_cycles` (`status = 'batch_ready'`).
- **TC-B2 (Pre-fill File Excel Batch từ Turso DB bằng Agent Local):**
  1. Chạy lệnh ở máy Mac:
     ```bash
     python3 scripts/batch_xlsx.py generate --bank MBB --from-autopay-month 2026-11
     ```
  2. **Kỳ vọng:** Tự đọc đúng các item `statement_amount > 0` từ `card_autopay_items`, xuất ra file `batches/exports/MBB_Batch_*.xlsx` giữ nguyên 100% style mẫu MBB.
- **TC-B3 (Loại 1 — Chuyển thiếu vào Bank trung gian → Bắt lệch số dư):**
  1. Giả sử Batch cần `25,000 ₫` trên `Techcombank - Nam`, số dư thực chỉ có `24,000 ₫` (thiếu `1,000 ₫`).
  2. Mở `/autopay` → Bấm vào cụm đó (hoặc gọi `get_card_autopay_cycles`).
  3. **Kỳ vọng:** Hiện rõ **`Thiếu thực tế: 1.000 ₫` → `Nạp tròn: 10.000 ₫`**.
  4. Bấm **`✅ Đủ tiền TK`** → trạng thái đổi sang **`✅ Đã đủ tiền (chờ 17h)`**.
  5. Bấm **`💳 Đã trả xong — Tạo luồng Txn Repay`** → tự sinh 2 UUID (`Bank Out` + `Card In` với `Internal Transfer`) + nút **`📎 Copy ID`**.
- **TC-B4 (Loại 2 — Chuyển thẳng vào Thẻ `DIRECT_CARD_PAY` → Tự động nhận diện Đã Paid):**
  1. Chọn 1 thẻ đã có giao dịch `income` trong tháng `2026-11` (VD `VPBank Diamond World` đã có `income = 10,157,743` ngày `11/11`).
  2. Nhập Batch cho thẻ đó với số tiền `<= 10,157,743` (VD `5,000,000`).
  3. Mở `/autopay` → xem lại cụm thẻ đó.
  4. **Kỳ vọng:** Thẻ tự động hiện **`✅ (Đã paid trực tiếp — không nhắc lại)`**, `remaining_unpaid_amount = 0`, `status = completed`, không còn hiện cảnh báo thiếu tiền ở 08:00 hay hỏi ở 17:00.

---

### 🔹 Nhóm Test Mục C — `02-People-Debt-Matrix.md` & Year↔Cycle Cascade
- **TC-C1 (Avatar, Search & Sort mặc định):**
  1. Mở `dashboards/02-People-Debt-Matrix.md`.
  2. **Kỳ vọng:**
     - Mặc định lọc **`🔥 Còn nợ (Cần Repay)`** và sort **dư nợ lớn nhất ở trên đầu** (`Còn nợ ↓`).
     - Tên từng người có **ảnh Avatar tròn** (hoặc chữ cái fallback).
     - Gõ tên/biệt danh vào ô **`🔍 Tìm tên người...`** → lọc tức thì.
- **TC-C2 (Sort mọi cột số):**
  1. Bấm lần lượt tiêu đề cột **`Tổng gốc ↕`**, **`Cashback ↕`**, **`Phải trả ↕`**, **`Đã trả ↕`**, **`Còn nợ ↕`** (ở cả 2 chế độ Gộp theo Người & Chi tiết theo Kỳ).
  2. **Kỳ vọng:** Đảo chiều mũi tên `↓ / ↑` và sắp xếp chính xác theo giá trị số.
- **TC-C3 (Autocomplete + Cascade Năm ↔ Kỳ nhất quán 100%):**
  1. Mở Autocomplete **Năm** → gõ `2026` → chọn `Năm 2026` → mở Autocomplete **Kỳ nợ**: **chỉ thấy các kỳ `2026-xx`** (không lẫn `2025-xx`).
  2. Mở Autocomplete **Năm** → chọn `Tất cả năm` → mở **Kỳ nợ** → chọn `Kỳ 2025-xx` (nếu có) → **Kỳ vọng:** dropdown **Năm** tự đồng bộ về `Năm 2025`!
  3. Bấm nút **`♾️ Entire Year / All`** → **Kỳ vọng:** Cả **Năm** và **Kỳ nợ** cùng switch về `ALL`, không mâu thuẫn nhau.
