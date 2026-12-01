---
name: finance-os-testing
description: Kiểm thử kết nối và quyền Live DB.
---

# Finance OS — Kiểm thử kết nối và quyền Live DB

Bản gộp cho Gemini Knowledge, tạo từ các skill nguồn trong repo. Áp dụng quy tắc và approval của `name: finance-os-gemini-upload`.

## Nghiệp vụ `e2e-db-read-write`

# 🧪 Skill: Multi-Phase E2E DB Read/Write & Shared Connection Verification (`/e2e-test`)

Bộ kịch bản kiểm thử **nhiều Pha (Pha 0 → Pha 6)** dùng chung cho cả **Local Agent** (Antigravity / Claude Code qua `scripts/neon_cli.py` + `scripts/batch_xlsx.py`) và **Remote Agent** (Gemini / ChatGPT qua MCP `/mcp/read` & `/mcp/write`).

Mục tiêu:
1. Xác minh **kết nối dùng chung** vào đúng **1 Live DB duy nhất (Turso/libSQL `DB_BACKEND=turso`)** giữa Local CLI và Cloudflare Worker Bridge — không bị lệch sang D1 fallback hay Neon Postgres cũ.
2. Xác minh **đầy đủ quyền Read + Write + Update + Idempotency + Delete** trên Live DB.
3. Đảm bảo **Zero-Residual Data**: mọi giao dịch test đều được xoá sạch theo UUID thật và đối chiếu số dư về đúng mốc `before_balance` (`chênh lệch = 0 ₫`).

---

## 🔒 Nguyên Tắc An Toàn Bắt Buộc

1. **KHÔNG bao giờ in secrets:** Tuyệt đối không in, log hoặc echo giá trị `TURSO_AUTH_TOKEN`, `TURSO_DATABASE_URL`, `BRIDGE_API_TOKEN`, nội dung `.env.local`. Chỉ kiểm tra biến có tồn tại hay không (`SET` / `MISSING`).
2. **Fail-Closed khi Fallback:** Nếu `get_finance_database_status` báo `is_fallback_active = true` hoặc `active_database != "turso"` → **DỪNG NGAY** ở Pha 0, **KHÔNG** chạy các Pha Write (Pha 2–5).
3. **Preview trước khi ghi thật (MCP):** Mọi lệnh `finance_write` phải chạy `confirm: false` trước; chỉ gọi `confirm: true` khi đã xác nhận đúng payload.
4. **Không chạm giao dịch thật / đã chốt đối soát (`locked`):** Chỉ thao tác trên giao dịch test do chính phiên E2E tạo ra với prefix notes `[E2E-TEST]` và tài khoản test không bị khoá (mặc định dùng `Vcb Digi` hoặc tài khoản bank phụ).
5. **Bắt buộc Cleanup:** Dù Pha 3 hoặc Pha 4 có lỗi, vẫn phải chạy Pha 5 để xoá giao dịch test theo UUID nếu đã phát sinh.

---

## 📋 Danh Sách Test Cases (Pha 0 → Pha 6)

### Pha 0 — Shared Connection & Turso Backend Check (`TC-00`)
- **Mục tiêu:** Chứng minh Local CLI và Worker Bridge đang trỏ chung 1 Live DB Turso.
- **Local CLI thực hiện:**
  1. Kiểm tra `.env.local` có `DB_BACKEND=turso` (hoặc không ép `postgres`/`d1`), `TURSO_DATABASE_URL=SET`, `TURSO_AUTH_TOKEN=SET`, `BRIDGE_API_TOKEN=SET` (chỉ in `SET`/`MISSING`, không in giá trị).
  2. Chạy SQL đếm giao dịch qua CLI:
     ```bash
     python3 scripts/neon_cli.py sql "SELECT COUNT(*) AS cnt FROM public.transactions"
     ```
  3. Gọi Worker Bridge `get_finance_health` + `get_finance_database_status` (qua MCP `finance_read` hoặc HTTP `POST /mcp/read` với header `X-Bridge-Token` lấy từ env):
     - Kỳ vọng: `active_database === "turso"`, `is_fallback_active === false`, `schema_migration === "09_add_cashback_entry_mode"`.
  4. **Parity Check:** So sánh `cnt` từ Local CLI với `counts.transactions` (hoặc `total_count`) từ Bridge. Hai số phải **trùng khớp 100%**.
  5. *(Tùy chọn)* Kiểm tra 3 perf indexes trên Turso:
     ```bash
     python3 scripts/neon_cli.py sql "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_txn_status_account','idx_txn_status_person','idx_txn_status_cycle_account')"
     ```
     - Kỳ vọng: đủ **3 index**.

### Pha 1 — Read-Only Context, Snapshot & Analytics (`TC-01` → `TC-03`)
- **`TC-01` (Context):**
  - Local CLI: `python3 scripts/neon_cli.py context`
  - MCP: `finance_read` → `get_finance_context`
  - Kỳ vọng: trả đủ `accounts`, `people`, `categories`, `shops`.
- **`TC-02` (Filtered Snapshot — Baseline Balance):**
  - Local CLI: `python3 scripts/neon_cli.py balances --type bank` & `python3 scripts/neon_cli.py cashback`
  - MCP: `finance_read` → `get_finance_snapshot` với filter hẹp (`account_names: ["Vcb Digi"]`, `include_debts: false`, `cashback_cycles: 1`).
  - Ghi nhận `before_balance` của tài khoản test (ví dụ `Vcb Digi`) làm mốc đối chiếu cho Pha 3–5.
- **`TC-03` (Cashback & Volunteer Null-Safety + Recent Txns):**
  - MCP: `finance_read` → `get_finance_cashback_summary` (`months: 3`) + `get_finance_transactions` (`account_name: "Vcb Digi"`, `limit: 5`).
  - Local CLI: `python3 scripts/neon_cli.py sql "SELECT id, amount, type, notes FROM public.transactions WHERE status='posted' ORDER BY occurred_at DESC LIMIT 5"`
  - Kỳ vọng: trả dữ liệu hợp lệ; với Volunteer Cashback, các trường thiếu evidence (`real_cashback_earned`, `savings_interest_offset`) giữ nguyên `null`, **không** bị ép thành `0`.

### Pha 2 — Guarded Write Preview / Dry-Run (`TC-04`)
- **`TC-04` (Preview không ghi DB):**
  - Payload chuẩn:
    - `account_name`: `"Vcb Digi"`
    - `type`: `"expense"`
    - `amount`: `1000`
    - `category_name`: `"Uncategorized"` *(lưu ý: Live DB dùng `"Uncategorized"`, không có `"Other"`)*
    - `notes`: `"[E2E-TEST] smoke write"`
    - `idempotency_key`: `"e2e-smoke-<YYYYMMDD>-01"`
  - MCP: gọi `finance_write` (`operation: "submit_finance_transaction"`, `confirm: false`).
  - Local CLI: nếu chạy qua CLI không có `--dry-run`, in rõ kế hoạch payload trước khi sang Pha 3 (hoặc test preview qua HTTP `/mcp/write` với `confirm: false`).
  - Kỳ vọng: trả `status: "confirmation_required"` / preview, **KHÔNG** phát sinh UUID mới, số dư không đổi.

### Pha 3 — Live Write + Idempotency / Duplicate Guard (`TC-05` → `TC-06`)
- **`TC-05` (Ghi thật + UUID Receipt + Balance Delta):**
  - MCP: gọi lại đúng payload + cùng `idempotency_key` với `confirm: true`.
  - Local CLI:
    ```bash
    python3 scripts/neon_cli.py submit-txn \
      --amount 1000 --type expense --account "Vcb Digi" \
      --category "Other" --note "[E2E-TEST] smoke write"
    ```
  - Kỳ vọng:
    1. Trả về **UUID `id` thật** từ Turso (lưu lại thành `<TEST_UUID>`).
    2. Số dư khả dụng mới = `before_balance - 1.000 ₫`.
- **`TC-06` (Idempotency / Duplicate Guard):**
  - Gửi lại đúng cùng request `TC-05` (cùng `idempotency_key` hoặc cùng payload trong cửa sổ 10 phút).
  - Kỳ vọng:
    - MCP trả lại kết quả cũ (`replayed` / cùng `<TEST_UUID>`) hoặc `warning_code = DUPLICATE_TRANSACTION_SKIPPED`.
    - Số lượng giao dịch có notes `"[E2E-TEST] smoke write"` trong DB chỉ là **1** (không tạo trùng).

### Pha 4 — Live Update Verification (`TC-07`)
- **`TC-07` (Cập nhật giao dịch theo UUID):**
  - MCP: `finance_write` → `update_finance_transaction` (`txn_id: "<TEST_UUID>"`, `amount: 2000`, `notes: "[E2E-TEST] smoke updated"`, preview `confirm: false` → commit `confirm: true`).
  - Local CLI: cập nhật `amount = 2000`, `notes = '[E2E-TEST] smoke updated'` theo `id = '<TEST_UUID>'` và query lại `v_account_available_balance`.
  - Kỳ vọng:
    1. UUID `<TEST_UUID>` giữ nguyên.
    2. Số dư khả dụng mới = `before_balance - 2.000 ₫`.

### Pha 5 — Cleanup & Zero-Residual Verification (`TC-08` → `TC-09`)
- **`TC-08` (Xoá giao dịch test):**
  - MCP: `finance_write` → `delete_finance_transaction` (`txn_id: "<TEST_UUID>"`, `confirm: false` → `confirm: true`).
  - Local CLI: xoá đúng dòng `id = '<TEST_UUID>'` (không đụng bất kỳ dòng nào khác).
- **`TC-09` (Zero-Residual Parity):**
  - Query lại DB:
    1. `SELECT id FROM public.transactions WHERE id = '<TEST_UUID>'` → **0 dòng**.
    2. Đọc lại `available_balance` của tài khoản test (`Vcb Digi`) → phải bằng chính xác `before_balance` (**lệch = `0 ₫`**).

### Pha 6 — Local Runtime & Batch Excel Readiness (`TC-10` — Local Agent)
- **`TC-10` (Unit Tests & Batch Template Inspect):**
  ```bash
  PYTHONPATH=scripts python3 -m unittest scripts/test_neon_cli_snapshot.py
  python3 scripts/batch_xlsx.py inspect batches/templates/vib.xlsx
  python3 scripts/batch_xlsx.py inspect batches/templates/mbb.xlsx
  ```
  *(Nếu đang ở branch đã có `scripts/test_batch_xlsx_turso.py`, chạy kèm file đó luôn.)*
  - Kỳ vọng: unit test **OK** và `inspect` đọc đúng schema `vib.xlsx` / `mbb.xlsx` mà không lỗi dependency.

---

## 📊 Mẫu Bảng Báo Cáo Kết Quả (Agent Bắt Buộc Xuất Cuối Lượt)

| Pha | TC | Nội dung | Trạng thái | Bằng chứng (UUID / Số dư / Parity) |
|---|---|---|---|---|
| Pha 0 | TC-00 | Shared Connection (CLI ↔ Bridge Turso) | PASS/FAIL | `active_database=turso`, `cnt=...`, 3/3 indexes |
| Pha 1 | TC-01..03 | Context, Snapshot, Cashback & Txns | PASS/FAIL | `before_balance=... ₫`, null-safety OK |
| Pha 2 | TC-04 | Guarded Write Preview (`confirm=false`) | PASS/FAIL | Không tạo UUID, số dư giữ nguyên |
| Pha 3 | TC-05..06 | Live Write + Idempotency Guard | PASS/FAIL | `UUID=...`, `delta=-1.000 ₫`, không trùng |
| Pha 4 | TC-07 | Live Update (`1.000 → 2.000 ₫`) | PASS/FAIL | `delta=-2.000 ₫` |
| Pha 5 | TC-08..09 | Cleanup & Zero-Residual Check | PASS/FAIL | `0 rows`, `after_balance === before_balance` |
| Pha 6 | TC-10 | Local Tests & Batch Excel Inspect | PASS/FAIL | `unittest OK`, `mbb.xlsx` + `vib.xlsx` OK |
