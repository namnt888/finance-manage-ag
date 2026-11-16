# ⚡ `finance-manage-ag` — Zero-Code / Agent-First Personal Finance & Cashback OS

Hệ thống quản lý tài chính cá nhân, 24 thẻ tín dụng (Cashback Rules & Shared Family Limits), công nợ theo kỳ (`People Debt` + Google Sheets sync), số dư sinh lời (`VPBank Premier / Super Sinh Lời`, `MSB Saving`, `Shinhan`), đầu tư Vàng/Chứng chỉ quỹ, và **Batch Transfer tự động (`MBB`, `VIB`, và bất kỳ ngân hàng nào)** theo kiến trúc **Zero-Code / Agent-First**.

---

## 🏗️ Kiến Trúc Tổng Thể (4 Tầng)

```mermaid
flowchart LR
  subgraph Touchpoints["📱 Điểm chạm đa nền tảng"]
    A1["AI Agent Local\n(Antigravity / Claude / Hermes)"]
    A2["Obsidian Vault\n(macOS & iPadOS)"]
    A3["TablePro Native GUI\n(macOS / iPadOS)"]
    A4["Telegram / Samsung Auto\n(Multi-AI + Inline Confirm)"]
  end

  subgraph Brain["🧠 Markdown Knowledge & Skills"]
    B1["9 Core Skills\n(skills/*/SKILL.md)"]
    B2["24 Card Rules & MCC\n(accounts/cards/*.md)"]
    B3["Universal Batch Engine\n(scripts/batch_xlsx.py)"]
  end

  subgraph Engine["🗄️ Deterministic Math Engine (Neon PG)"]
    C1[("Neon PostgreSQL 18\n25 Tables / 3,020+ Rows")]
    C2["5 Deterministic Views\nv_account_available_balance\nv_person_cycle_debt\nv_card_cycle_cashback\nv_batch_pending_clear"]
    C3["Atomic RPC\nsubmit_agent_txn()"]
  end

  subgraph Outputs["📤 Đồng bộ & Xuất bản"]
    D1["Excel Batch Chuẩn Bank\n(mbb.xlsx / vib.xlsx)"]
    D2["Google Sheets Công Nợ\n(Code.js v25)"]
    D3["Monthly Executive Report\n(reports/YYYY-MM.md)"]
  end

  Touchpoints --> Brain --> Engine --> Outputs
  A2 <-->|"HTTP SQL fetch()"| C2
  A3 <-->|"Direct Postgres"| C1
```

---

## 🚀 Hướng Dẫn Sử Dụng Nhanh (Quick Start)

### 1. Mở bằng Obsidian (Trên cả Mac & iPad)
1. Mở ứng dụng **Obsidian** -> **Open folder as vault** -> Chọn thư mục `/Users/rei/Github/finance-manage-ag`.
2. Cài đặt community plugin **Dataview** và bật `Enable JavaScript Queries` + `Enable Inline JavaScript Queries`.
3. Mở ngay 4 bảng điều khiển thời gian thực trong `dashboards/`:
   - [00-Command-Center.md](dashboards/00-Command-Center.md) — Tổng thanh khoản ngân hàng, số dư sinh lời & 20 giao dịch mới nhất.
   - [01-Cards-Cashback-Cap.md](dashboards/01-Cards-Cashback-Cap.md) — Hạn mức khả dụng 24 thẻ tín dụng, tiến độ `Min-Spend`, `Remaining Cap` và `Vol/Profit`.
   - [02-People-Debt-Matrix.md](dashboards/02-People-Debt-Matrix.md) — Ma trận công nợ 16 người theo từng kỳ (`debt_cycle_tag`) + link Google Sheet.
   - [03-Batch-And-Wealth.md](dashboards/03-Batch-And-Wealth.md) — Trạng thái Batch Transfer (`Trả thẳng thẻ` vs `Chờ trích nợ TK liên kết`) & Danh mục Đầu tư/Vàng.
4. **Tính năng trên từng trang Account & People (`dashboards/_views/entity_txns.js`):** Nút chuyển ngôn ngữ `🇻🇳 VI ↔ 🇺🇸 EN`, bộ lọc từng cột (blank/contains/`><=`/date picker), phân trang 50 dòng, biểu đồ Bar / Column / Donut SVG, floating tooltip và nút Repay copy prompt nhanh. Bật Core Plugin **Web viewer** trong Obsidian để mở link Google Sheet ngay bên trong app.
5. **Sync lên iPad & iPhone:** Có thể đồng bộ toàn bộ vault qua **Git** (dùng plugin **Obsidian Git** hoặc app **Working Copy** trên iOS/iPadOS trỏ về repo này) thay cho Remotely Save — dữ liệu `neon_snapshot.json` và UI `entity_txns.js` luôn tự động cập nhật khi pull. (Hoặc tạo `config/neon-connection.local.md` nếu muốn query trực tiếp).

### 2. Quản trị bảng trực tiếp trên TablePro
- Kết nối [TablePro](https://tablepro.app) bằng chuỗi `NEON_DATABASE_URL` trong `.env.local`.
- Xem trực tiếp 25 bảng gốc và **5 Views tính toán sẵn** (`v_account_available_balance`, `v_person_cycle_debt`, `v_card_cycle_cashback`, `v_batch_pending_clear`, `v_transactions_enriched`).

---

## 🛠️ Bộ Công Cụ Agent CLI (Zero-Dependency Python)

Không cần cài `node`, `psql`, hay `pip install openpyxl`. Mọi thao tác chạy trực tiếp bằng Python chuẩn của hệ điều hành:

```bash
# 1. Xem số dư khả dụng (Bank / Thẻ tín dụng / Đầu tư)
python3 scripts/neon_cli.py balances --type credit_card
python3 scripts/neon_cli.py balances --type bank

# 2. Kiểm tra hạn mức Cashback còn lại & Min-Spend của các thẻ
python3 scripts/neon_cli.py cashback --card "Shinhan Supreme"

# 3. Kiểm tra công nợ cá nhân theo kỳ
python3 scripts/neon_cli.py debts --person "Tuấn"

# 4. Ghi nhận giao dịch mới (tự động tính persisted_cycle_tag, debt_cycle_tag, final_price)
python3 scripts/neon_cli.py submit-txn \
  --amount 30000000 \
  --type expense \
  --account "Shinhan Supreme" \
  --person "Tuấn" \
  --note "Cọc fpt"
```

---

## 📦 Universal Batch Excel Engine (`MBB`, `VIB` & Bất Kỳ Ngân Hàng Mới Nào)

Hệ thống hỗ trợ xuất file Excel Batch giữ nguyên **100% định dạng XML gốc, cell styles, merged cells, `customXml` và danh sách mã ngân hàng (Dropdown Validation)** của ngân hàng:

- **Mẫu có sẵn trong `batches/templates/`:**
  - `batches/templates/mbb.xlsx` (`eMB_BulkPayment`, điền từ dòng 3, tự map `mbb_name`).
  - `batches/templates/vib.xlsx` (`Danh sách chuyển tiền`, tự động xóa 10 dòng sample `Nguyễn Văn A..J` ở dòng 5..14, điền dữ liệu thật từ dòng 5, tự map mã ngân hàng chuẩn VIB `310 - Techcombank`, `616 - Shinhan`, `309 - VPBank`...).
- **Lệnh xuất file Batch:**
  ```bash
  # Xuất từ batch mới nhất trên Neon DB
  python3 scripts/batch_xlsx.py generate --bank MBB --latest-batch
  python3 scripts/batch_xlsx.py generate --bank VIB --latest-batch

  # Hoặc truyền danh sách khoản chuyển trực tiếp khi gọi /batch
  python3 scripts/batch_xlsx.py generate \
    --bank VIB \
    --items-json '[{"receiver_name":"NGUYEN THANH NAM","bank_number":"0389191959","bank_code":"SHBVN","amount":15000000,"note":"Thanh toan the Shinhan Supreme"}]' \
    --output batches/exports/VIB_Batch.xlsx
  ```
- **Thêm mẫu Excel ngân hàng mới bất kỳ (Cấu trúc khác hoàn toàn):**
  Chỉ cần bỏ file `.xlsx` mới vào `batches/templates/<bank>.xlsx` và chạy:
  ```bash
  python3 scripts/batch_xlsx.py inspect batches/templates/<bank>.xlsx
  ```
  Script sẽ tự động bóc tách các sheet, tìm dòng tiêu đề (`header_row`), dòng bắt đầu dữ liệu (`start_row`), các dòng sample cần xóa, tọa độ từng cột và style ID. Chi tiết xem tại [_TEMPLATE_SCHEMAS.md](batches/templates/_TEMPLATE_SCHEMAS.md).

---

## 📂 Cấu Trúc Thư Mục

- [MASTER-PLAN.md](MASTER-PLAN.md) — Roadmap, Heatmap tiến độ các Phase/Sprint & Hướng dẫn bước tiếp theo.
- [ARCHITECTURE.md](ARCHITECTURE.md) — Tài liệu thiết kế kiến trúc Zero-Code / Agent-First.
- [AGENTS.md](AGENTS.md) — Quy tắc vận hành dành cho AI Agent.
- `accounts/` — Hồ sơ `.md` của [24 thẻ tín dụng](accounts/cards/_INDEX.md), [Ngân hàng](accounts/banks/_INDEX.md), [Số dư sinh lời](accounts/yield-pockets/vpbank-premier.md), và [Vàng & Đầu tư](accounts/wealth/_INDEX.md).
- `people/` — Hồ sơ công nợ 16 cá nhân ([_INDEX.md](people/_INDEX.md)).
- `config/` — Từ điển [MCC](config/mcc/mcc-dictionary.md), [Subscriptions](config/subscriptions/active-subscriptions.md), và [Bank Mappings](config/bank-mappings/banks.md).
- `skills/` — 9 Agent Skills chuẩn hóa (`submit-txn`, `batch-transfer`, `yield-interest`, `card-advisor`, `debt-rollover`, `reconcile-statement`, `samsung-image-to-txn`, `wealth-gold`, `monthly-report`).
- `dashboards/` — 4 Obsidian DataviewJS Dashboards chạy trực tiếp trên Mac & iPad.
- `database/` — Schema SQL (`01_tables.sql`, `02_views.sql`) và RPC (`01_rpc.sql`) trên Neon PostgreSQL.
- `scripts/` — `neon_cli.py`, `batch_xlsx.py`, và `sheet-sync/Code.js`.

---

## 🤖 Prompts Khởi Tạo Chat Mới (Tách Luồng Công Việc)

### Prompt 1 — Obsidian UI & Dashboard Engineer (Chỉ sửa UI / DataviewJS / Markdown)
```text
Bạn là Obsidian UI & Dashboard Engineer cho repo `/Users/rei/Github/finance-manage-ag`.
Nhiệm vụ của chat này CHỈ làm việc với giao diện Obsidian (`dashboards/_views/*.js`, `dashboards/*.md`, `accounts/**/*.md`, `people/*.md`) và cấu trúc dữ liệu đọc từ `dashboards/_data/neon_snapshot.json` (tạo bởi `scripts/neon_cli.py sync-snapshot`).
Quy tắc bắt buộc:
1. KHÔNG tự ý submit/sửa giao dịch DB trừ khi được yêu cầu rõ ràng.
2. KHÔNG hardcode tên ngân hàng, tên thẻ, tỷ lệ cashback hay danh sách người nợ trong `.js` — mọi thứ 100% dynamic theo OOP (`EntityPageView`) từ `neon_snapshot.json`.
3. Giữ tương thích 100% macOS & iPadOS (không `node`, không `require`, không `đ` ở số tiền, label gọn không dùng `/`).
4. Sau khi sửa JS/DataviewJS, luôn kiểm tra cú pháp bằng WebKit `jsc`, chạy `sync-snapshot` nếu đổi schema snapshot, rồi commit & push lên `main`.
```

### Prompt 2 — Finance Operator (Submit Txn / Repay / Refund / Batch / Sheet Sync)
```text
Bạn là Finance Operator cho repo `/Users/rei/Github/finance-manage-ag`.
Nhiệm vụ của chat này CHỈ xử lý nghiệp vụ tài chính trên Neon DB qua `python3 scripts/neon_cli.py` và `scripts/batch_xlsx.py`, KHÔNG chỉnh sửa UI Obsidian trừ khi được yêu cầu.
Đọc và tuân thủ các skill trong `skills/`:
- Giao dịch thường & Hũ sinh lời (`Vpbank Premier` ➔ `VPBank`): `skills/submit-txn/SKILL.md`
- Tất toán công nợ (`/repay`): `skills/repay-debt/SKILL.md` (`repay-debt --person ... --cycle ...`)
- Hoàn tiền / Chờ hoàn (`/refund`): `skills/refund-flow/SKILL.md`
- Đảo nợ sang kỳ mới (`/rollover`): `skills/debt-rollover/SKILL.md` (`rollover-debt`)
- Batch Excel: `skills/batch-transfer/SKILL.md` (`scripts/batch_xlsx.py`)
- Cron dịch vụ dùng chung: `skills/services-cron/SKILL.md` (`run-services-cron`)
Quy tắc bắt buộc:
1. Luôn đồng bộ Google Sheet (`sync-sheet`) cho người liên quan và làm mới `neon_snapshot.json` (`sync-snapshot`) sau mọi thay đổi DB.
2. Luôn in Live Balance Card sau khi submit/repay để đối soát số dư tức thời.
```
