# Sprint 7 Plan — Universal Batch Excel Export (MBB & VIB First) + Sheet Projection

- **Branch:** `plan/sprint-7-batch-excel` *(Draft Plan — chờ review trước khi code Phase 7A)*
- **Phạm vi ưu tiên:** **MB Bank (`MBB`)** và **VIB** trước (đã có sẵn template gốc `batches/templates/mbb.xlsx` & `batches/templates/vib.xlsx`). Các ngân hàng khác sẽ onboard bằng lệnh `batch_xlsx.py inspect` ở sprint sau.
- **Nguyên tắc kiến trúc (Zero-Code / Slim Bridge):**
  - **Turso là Source of Truth duy nhất** (`card_autopay_cycles`, `card_autopay_items`, `accounts`, `bank_mappings`).
  - **KHÔNG** nhét thư viện xử lý ZIP/XML Excel nặng vào Cloudflare Worker Bridge (giữ Bridge nhẹ sau Sprint 6).
  - **Google Sheet là Projection để xem & đối soát** (giống luồng `people`), **KHÔNG** dùng Google Sheets Download `.xlsx` để upload thẳng lên Internet Banking vì dễ mất `customXml` / Dropdown Validation của MBB & VIB. File `.xlsx` upload ngân hàng luôn được tạo bằng `scripts/batch_xlsx.py` (clone 100% XML gốc).

---

## 1. Kiến Trúc Tổng Thể (Mermaid Flowchart)

```mermaid
flowchart TD
  U["👤 User (Gemini /mcp/os · Telegram /autopay · Local CLI)"]

  subgraph Bridge["☁️ Cloudflare Worker Bridge (Nhẹ — chỉ Guardrail & Orchestration)"]
    MCP["MCP /mcp/os (finance_read + finance_write)"]
    TG["Telegram Bot (/autopay & Confirm)"]
    TRIG["Trigger Export (GitHub Actions dispatch)"]
    GAS_C["GAS Sync Client (ctx.waitUntil)"]
  end

  subgraph DB["🗄️ Turso / libSQL (Source of Truth)"]
    T1[("card_autopay_cycles\ncard_autopay_items")]
    T2[("accounts + bank_mappings\n(mbb_name, vib_name)")]
    T3[("transactions\n(Append-Only Ledger)")]
  end

  subgraph Engine["📦 Batch Excel Engine (Zero-Dep Python)"]
    PY["scripts/batch_xlsx.py\n(Local Mac hoặc GitHub Actions)"]
    TPL["batches/templates/\nmbb.xlsx · vib.xlsx"]
  end

  subgraph Outputs["📤 Đầu Ra Cho Người Dùng"]
    XLSX["📄 File MBB_*.xlsx / VIB_*.xlsx\n(100% nguyên bản XML + Dropdown)"]
    GS["📊 Google Sheet Batch Tab\n(Projection xem & đối soát)"]
    OBS["🧠 Obsidian Dashboard\n03-Batch-And-Wealth.md"]
  end

  U -->|"1. Nhắn tạo/lưu batch kỳ YYYY-MM"| MCP & TG
  MCP & TG -->|"upsert_card_autopay_batch\n(preview -> confirm=true)"| T1
  U -->|"2. Yêu cầu xuất file Excel MBB/VIB"| TRIG & PY
  TRIG -->|"workflow_dispatch (15s)"| PY
  PY -->|"Đọc items + bank_mappings"| T1 & T2
  TPL -->|"Clone 100% XML gốc"| PY
  PY -->|"Tạo file & gửi Telegram sendDocument"| XLSX
  U -->|"3. Upload .xlsx lên MBB/VIB chuyển tiền\n& báo 'Đã chuyển xong'"| MCP & TG
  MCP & TG -->|"4. Hạch toán atomic + mark paid"| T3 & T1
  MCP & TG -->|"5. Đẩy lại trạng thái PAID"| GAS_C
  GAS_C -->|"Code.js BATCH_SYNC"| GS
  T3 -.->|"Live DB / Snapshot"| OBS
```

---

## 2. Luồng Hoạt Động End-to-End (Mermaid Sequence)

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Agent as Gemini (/mcp/os) / Telegram
  participant Bridge as Cloudflare Worker Bridge
  participant Turso as Turso DB
  participant GHA as GitHub Actions / Local CLI (batch_xlsx.py)
  participant GAS as Google Apps Script (Sheet)

  User->>Agent: "Tạo batch trả thẻ kỳ 2026-12: VIB Max 15tr, Shinhan 8tr..."
  Agent->>Bridge: finance_write(upsert_card_autopay_batch, confirm=false)
  Bridge-->>Agent: Trả Preview (cụm thẻ, tổng tiền, làm tròn)
  Agent-->>User: Hiển thị bảng Preview xin xác nhận
  User->>Agent: "OK lưu đi"
  Agent->>Bridge: finance_write(upsert_card_autopay_batch, confirm=true)
  Bridge->>Turso: Lưu card_autopay_cycles + card_autopay_items
  Bridge-->>GAS: (Async) Đẩy bảng nháp lên Sheet tab Batch_2026-12 (status: PENDING)
  Bridge-->>User: ✅ Đã lưu DB + UUID/Cycle ID

  User->>Agent: "Xuất file Excel MBB / VIB kỳ 2026-12"
  alt Chạy Online (iPad / Điện thoại)
    Agent->>Bridge: Trigger export_batch_xlsx (bank=MBB|VIB, month=2026-12)
    Bridge->>GHA: workflow_dispatch (export-batch-xlsx.yml)
    GHA->>Turso: Đọc items + bank_mappings (mbb_name / vib_name)
    GHA->>GHA: Clone batches/templates/mbb.xlsx hoặc vib.xlsx
    GHA-->>User: Gửi file .xlsx thẳng qua Telegram sendDocument (và lưu Artifact)
  else Chạy Local trên Mac
    User->>GHA: python3 scripts/batch_xlsx.py generate --bank VIB --from-autopay-month 2026-12
    GHA-->>User: Xuất ngay batches/exports/VIB_2026-12.xlsx
  end

  User->>User: Upload file .xlsx lên Internet Banking MBB/VIB -> Bấm chuyển khoản

  User->>Agent: "Đã chuyển xong batch VIB kỳ 2026-12"
  Agent->>Bridge: Preview & confirm=true hạch toán trả thẻ (atomic batch)
  Bridge->>Turso: Ghi transactions + cập nhật card_autopay_cycles.status = 'completed'
  Bridge-->>GAS: (Async waitUntil) BATCH_SYNC cập nhật Sheet -> ✅ PAID + UUID
  Bridge-->>User: ✅ Đã hạch toán + số dư mới + Sheet đã sync PAID
```

---

## 3. Vai Trò Từng Thành Phần (Cách Work Mới)

| Thành phần | Làm gì? | KHÔNG làm gì? |
|---|---|---|
| **Gemini (`/mcp/os`) / Telegram** | Nhận lệnh tự nhiên, gọi preview → confirm lưu batch, kích hoạt xuất `.xlsx`, và xác nhận hạch toán sau khi bạn chuyển tiền xong | Không tự tính tổng tiền nhẩm, không tự sinh file Excel thô |
| **Cloudflare Worker Bridge** | Giữ các guardrail (`confirm`, `idempotency`, `lock`), lưu `card_autopay_cycles/items`, trigger GitHub Actions xuất `.xlsx`, và gọi GAS đồng bộ Sheet ở background (`ctx.waitUntil`) | Không nhét thư viện ZIP/XLSX nặng vào Worker bundle |
| **`scripts/batch_xlsx.py` (Local & GitHub Actions)** | Đọc Turso (`card_autopay_items` + `bank_mappings`), clone 100% XML từ `batches/templates/mbb.xlsx` hoặc `vib.xlsx`, xuất file chuẩn Internet Banking | Không ghi đè lịch sử giao dịch sổ cái |
| **Google Sheets (`scripts/sheet-sync/Code.js`)** | Nhận payload `BATCH_SYNC` từ Worker/CLI để hiển thị tab tổng hợp Batch (trạng thái `PENDING → FUNDED → PAID`, tổng tiền, UUID) giống cơ chế `people` | Không làm Source of Truth và không dùng để export `.xlsx` nộp bank |

---

## 4. Chia Phase Triển Khai (3 Phases Nhỏ)

### Phase 7A — DB `bank_mappings` + Hoàn Thiện `batch_xlsx.py` cho MBB & VIB
- **Migration additive (`database/d1/11_add_bank_mappings.sql`):** Tạo bảng `bank_mappings (bank_code, bank_name, mbb_name, vib_name)` trên Turso + seed dữ liệu chuẩn đọc trực tiếp từ `sheet2` của `mbb.xlsx` và `vib.xlsx`.
- **Nâng cấp `scripts/batch_xlsx.py`:**
  - Lọc `--from-autopay-month YYYY-MM` theo đúng `source_account_name` / `--bank MBB|VIB` (tránh trộn lệnh của MBB vào file VIB).
  - Xác thực tên ngân hàng thụ hưởng khớp 100% dropdown trong `sheet2` của template (cảnh báo ngay nếu thiếu `bank_number` hoặc sai `mbb_name`/`vib_name`).
  - Unit test mở lại file `.xlsx` xuất ra bằng `zipfile` + `xml.etree.ElementTree` xác nhận đúng cell, style ID, và tổng tiền khớp 100%.

### Phase 7B — Online Export (GitHub Actions + Telegram `sendDocument` + Trigger từ Bridge)
- Tạo workflow `.github/workflows/export-batch-xlsx.yml` (`workflow_dispatch` nhận `bank`, `month`, `source_mode`): chạy `scripts/batch_xlsx.py`, kiểm tra file hợp lệ, rồi gửi thẳng file `.xlsx` vào Telegram chat của bạn qua Bot API `sendDocument` + đính kèm Artifact private 7 ngày.
- Thêm action trigger mỏng trên Bridge để bạn có thể nhắn ngay trên Gemini/Telegram *"Xuất file batch VIB tháng 12"* từ iPad/điện thoại là 15 giây sau nhận file `.xlsx` trên Telegram!

### Phase 7C — Google Sheet Batch Projection (`BATCH_SYNC` trong `Code.js`)
- Mở rộng `scripts/sheet-sync/Code.js` thêm action `BATCH_SYNC` (cùng pattern `FULL_SYNC` của `people`):
  - Tự tạo/cập nhật tab `Batch_YYYY-MM` (hoặc theo bank `MBB_YYYY-MM` / `VIB_YYYY-MM`).
  - Ghi rõ: STT, Cụm thẻ, Thẻ/TK nhận, STK, Ngân hàng, Số tiền, Nội dung CK, Trạng thái (`PENDING` / `PAID`), UUID giao dịch.
- Nối `ctx.waitUntil()` từ Worker sau khi `upsert_card_autopay_batch` hoặc sau khi hạch toán trả thẻ để Sheet tự động cập nhật trạng thái mà không làm chậm phản hồi Gemini.

---

## 5. Điểm Cần Bạn Chốt Trước Khi Code Phase 7A

1. **Cách nhận file `.xlsx`:** Bạn muốn dùng **cả 2 đường** (Local CLI trên Mac + Online nhận thẳng file `.xlsx` qua **Telegram `sendDocument`** khi đang dùng iPad/điện thoại) đúng không?
2. **Tab Google Sheet Batch (Phase 7C):** Bạn muốn đẩy vào **1 file Google Sheet riêng cho Batch** (tạo tab theo tháng `2026-12`), hay đẩy vào **từng tab riêng theo bank** (`MBB_2026-12`, `VIB_2026-12`)?
3. **Nguồn dữ liệu Batch mặc định:** Ưu tiên lấy từ **`card_autopay_cycles` / `card_autopay_items`** (luồng `/autopay` hiện tại) làm nguồn chính, và vẫn giữ fallback `--latest-batch` / `--items-json` cho các khoản chuyển lẻ?
