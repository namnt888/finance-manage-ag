# Sprint 7 Plan — Batch Transfer Excel Engine (`MBB` & `VIB` First)

- **Branch:** `plan/sprint-7-batch-excel` *(mỗi Phase thực thi sẽ tách PR nhỏ từ `main` sau khi plan được duyệt)*
- **Trạng thái:** `DRAFT — CHỜ REVIEW` *(chưa sửa code runtime)*
- **Phạm vi v1:** Tập trung **MB Bank (`mbb.xlsx`)** và **VIB (`vib.xlsx`)** trước; kiến trúc data-driven để Sprint sau chỉ cần bỏ thêm `<bank>.xlsx` vào `batches/templates/` là chạy được ngay.

---

## 1. Luồng Tổng Thể (End-to-End Flow — Mermaid)

### A. Kiến trúc dữ liệu (Turso → Template Clone → File Bank)

```mermaid
flowchart LR
  subgraph Input["1. Nhập số liệu Batch"]
    U1["Gemini /mcp/os\n(upsert_card_autopay_batch)"]
    U2["Telegram /autopay\n(Wizard 0-token)"]
    U3["Local Agent CLI\n(create-period / --items-json)"]
  end

  subgraph DB["2. Source of Truth (Turso libSQL)"]
    T1[("card_autopay_cycles\n& card_autopay_items")]
    T2[("batches & batch_items\n(2-way clearing)")]
    T3[("bank_mappings\n(MBB / VIB dropdown codes)")]
  end

  subgraph Engine["3. Universal Excel Engine (batch_xlsx.py)"]
    E1["Resolve routing\n(Direct Card Pay vs Linked Bank)"]
    E2["Map bank code\n(MBB / VIB exact dropdown)"]
    E3["Clone XML template\n(batches/templates/mbb.xlsx | vib.xlsx)"]
  end

  subgraph Output["4. Giao file & Đối soát"]
    O1["File .xlsx chuẩn bank\n(batches/exports/*.xlsx)"]
    O2["Gửi file .xlsx về Telegram\n(dùng ngay trên iPhone/iPad/Mac)"]
    O3["Upload app/web MBB hoặc VIB\n-> Chuyển khoản lô"]
    O4["Auto-Pay 17:00 hoặc Agent\nhạch toán transfer vào Turso"]
  end

  U1 --> T1
  U2 --> T1
  U3 --> T2
  T1 --> E1
  T2 --> E1
  T3 --> E2
  E1 --> E2 --> E3
  E3 --> O1 --> O3 --> O4
  E3 --> O2 --> O3
```

### B. Luồng tương tác từng bước (Nhắn Agent → Preview → Xuất Excel → Chuyển khoản)

```mermaid
sequenceDiagram
  actor User as Bạn (Gemini / Telegram / Local)
  participant Agent as AI Agent (Gemini /mcp/os hoặc Local)
  participant Turso as Live DB (Turso)
  participant Xlsx as batch_xlsx.py (Local / GH Actions)
  participant Bank as App/Web MBB hoặc VIB

  User->>Agent: "Tạo batch VIB kỳ 2026-12: Vib Max 15tr, Super Card 8tr"
  Agent->>Turso: upsert_card_autopay_batch (confirm=false)
  Turso-->>Agent: Preview cụm thẻ, hạn TT, tổng tiền
  Agent-->>User: Hiển thị bảng Preview -> Hỏi xác nhận
  User->>Agent: "OK lưu"
  Agent->>Turso: upsert_card_autopay_batch (confirm=true)
  Turso-->>Agent: Saved cycle_id + item_ids

  User->>Agent: "Xuất file Excel batch VIB kỳ 2026-12"
  Agent->>Xlsx: Chạy generate --bank VIB --from-autopay-month 2026-12
  Xlsx->>Turso: Đọc card_autopay_items + accounts + bank_mappings
  Xlsx->>Xlsx: Clone vib.xlsx (giữ 100% XML style & dropdown mã bank)
  Xlsx-->>User: Trả bảng kiểm soát + file VIB_Batch_2026-12.xlsx (local / Telegram)

  User->>Bank: Upload file .xlsx -> Duyệt chuyển khoản lô
  Bank-->>User: Chuyển khoản thành công
  User->>Agent: "Đã chuyển xong batch VIB kỳ 2026-12" (hoặc Auto-Pay 17:00)
  Agent->>Turso: Ghi giao dịch transfer/repay (UUID receipt + cập nhật số dư)
```

---

## 2. Hiện trạng trong Repo & Khoảng trống cần xử lý ở Sprint 7

| Hạng mục | Đã có sẵn | Cần hoàn thiện ở Sprint 7 |
|---|---|---|
| **Templates XML** | `batches/templates/mbb.xlsx`, `batches/templates/vib.xlsx` | Giữ nguyên 100%, không tự tạo `.xlsx` từ đầu (Rule 4) |
| **Generator CLI** | `scripts/batch_xlsx.py` đã migrate sang Turso (`db_query`), có `inspect`, `generate`, `create-period` | Fix bug import `from scripts.neon_cli import run_sql` ở nhánh `--from-autopay-month` (lỗi khi chạy trực tiếp); bổ sung filter `--cluster` / `--due-window` và `--dry-run` preview bảng kiểm soát |
| **Bank Dropdown Mapping** | `config/bank-mappings/banks.md` có bảng mã bank | Turso chưa có bảng `bank_mappings` (hiện fallback raw string → dễ bị app MBB/VIB báo sai tên ngân hàng dropdown!). Cần **1 nguồn chuẩn `bank_mappings`** (JSON config / bảng Turso) map chính xác tên dropdown của **MBB** và **VIB** (VD: `310 - Techcombank`, `616 - Shinhan`, `309 - VPBank`...) |
| **Validation trước khi xuất** | Chưa kiểm tra thiếu STK / sai mã bank / số tiền `<= 0` / vượt giới hạn ký tự nội dung | Thêm pre-flight validator chặn xuất file hỏng (báo rõ dòng nào thiếu `account_number`, `receiver_name`, hoặc chưa map được mã bank MBB/VIB) |
| **Giao file cho Mobile/Gemini** | Mới xuất file local `batches/exports/*.xlsx` | Thêm workflow GitHub Actions `export-batch-xlsx.yml` (`workflow_dispatch`) nhận `bank` + `cycle_month` → sinh `.xlsx` từ Turso + upload artifact & gửi thẳng file `.xlsx` qua Telegram Bot (không cần mở máy Mac) |

---

## 3. Kế hoạch chia Phase (3 Phases nhỏ gọn — Test từng Phase)

### Phase 7A — Chuẩn hoá `bank_mappings` (MBB & VIB) + Fix `batch_xlsx.py` & Pre-flight Validator
- **Phạm vi:**
  - Fix bug `from scripts.neon_cli import run_sql` trong nhánh `--from-autopay-month` của `scripts/batch_xlsx.py` (dùng `db_query()` chuẩn).
  - Bổ sung từ điển chuẩn `config/bank-mappings/bank_codes.json` (map `bank_code` / tên ngân hàng → đúng chuỗi dropdown **MBB** `mbb_name` và **VIB** `vib_name` trích trực tiếp từ sheet danh mục bên trong `mbb.xlsx` & `vib.xlsx`!).
  - Bổ sung cờ `--dry-run` (in bảng Preview Markdown kiểm tra STK, người nhận, mã bank dropdown, số tiền, nội dung, tổng tiền trước khi ghi file `.xlsx`) và `--cluster` (lọc theo cụm/bank cụ thể).
  - Thêm pre-flight validator (kiểm tra STK rỗng, tên không dấu viết hoa chuẩn bank, số tiền nguyên dương, độ dài nội dung, mã bank khớp 100% danh sách dropdown trong template).
- **Verify:** Unit tests trên `scripts/test_batch_xlsx_turso.py` verify file `.xlsx` sinh ra cho cả **MBB** và **VIB** (đọc lại XML kiểm tra đúng cell, đúng dropdown bank, không còn dòng sample `Nguyễn Văn A..J` của VIB).

### Phase 7B — Tích hợp luồng Auto-Pay (`card_autopay_items`) ↔ Batch Excel & Skill `/batch`
- **Phạm vi:**
  - Hỗ trợ `batch_xlsx.py generate --from-autopay-month YYYY-MM --bank VIB|MBB` tự phân biệt:
    - `DIRECT_CARD_PAY` → điền STK thẻ / số thẻ + tên ngân hàng phát hành thẻ.
    - `LINKED_BANK_WAIT_DEBIT` → điền STK ngân hàng liên kết (`payment_bank`) để chờ trích nợ tự động.
  - Cập nhật `skills/banking/batch-transfer.md` và `skills/SKILL.md` với quy trình 2 bước chuẩn (Bước 1: lưu/duyệt batch trên Turso → Bước 2: preview bảng & xuất `.xlsx` chuẩn MBB/VIB).
- **Verify:** Test thực tế trên Local Agent (Hermes/Claude) với dữ liệu thật kỳ gần nhất ở chế độ `--dry-run` và xuất thử `batches/exports/TEST_MBB.xlsx` + `TEST_VIB.xlsx` mở kiểm tra trực tiếp trên Excel/Numbers.

### Phase 7C — Xuất file từ xa qua GitHub Actions + Gửi `.xlsx` thẳng về Telegram (Optional / Mobile-first)
- **Phạm vi:**
  - Thêm `.github/workflows/export-batch-xlsx.yml` (`workflow_dispatch`: inputs `bank=MBB|VIB`, `cycle_month=YYYY-MM`, `source=autopay|latest_batch`).
  - Workflow chạy `batch_xlsx.py` đọc Turso → kiểm tra validator → upload `.xlsx` artifact (private retention 7 ngày) + gửi thẳng file `.xlsx` qua Telegram Bot `sendDocument` để bạn tải ngay trên điện thoại/iPad upload lên app MBB/VIB.
- **Verify:** Trigger thử `workflow_dispatch` và xác nhận nhận đúng file `.xlsx` mở không lỗi trên iOS/macOS.

---

## 4. Điểm cần bạn chốt trước khi code Phase 7A

1. **Nguồn dữ liệu ưu tiên khi xuất Excel:** Xuất chủ yếu từ **`card_autopay_cycles` / `card_autopay_items`** (nhập qua Gemini `/mcp/os` hoặc Telegram `/autopay`), hay vẫn giữ song song **`batches` / `batch_items`** (`create-period`)? *(Đề xuất: hỗ trợ cả 2, ưu tiên `--from-autopay-month` làm mặc định.)*
2. **Giao file `.xlsx`:** Bạn muốn chỉ cần chạy **Local Agent** (lưu vào `batches/exports/*.xlsx` trên Mac) trước ở 7A–7B, hay muốn làm luôn **7C (gửi thẳng `.xlsx` vào Telegram qua GitHub Actions)** để dùng được từ iPhone/iPad?
