# ⚡ `finance-manage-ag` — Zero-Code / Agent-First Personal Finance & Cashback OS

Hệ thống quản lý tài chính cá nhân, 24 thẻ tín dụng (Cashback Rules & Shared Family Limits), công nợ theo kỳ (`People Debt` + Google Sheets sync), số dư sinh lời (`VPBank Premier / Super Sinh Lời`, `MSB Saving`, `Shinhan`), đầu tư Vàng/Chứng chỉ quỹ, và **Batch Transfer tự động (`MBB`, `VIB`, và bất kỳ ngân hàng nào)** theo kiến trúc **Zero-Code / Agent-First**.

> **Agent Local (Antigravity / Claude Code / Hermes / Cursor / Codex):** Dùng [LOCAL-AGENT.md](LOCAL-AGENT.md) làm prompt/index dùng chung — agent local có full quyền chạy trực tiếp `scripts/neon_cli.py`, không cần connect MCP và không cần dừng preview `confirm=false` khi user đã đưa rõ UUID + giá trị cụ thể.

> **Trạng thái 2026-12-01:** Phase 5D vẫn có phần recovery chưa hoàn tất (đọc [handover mục 10](HANDOVER-MEMORY.md#10-handover-2026-11-26--phase-5d-chưa-hoàn-tất)). Sprint 8A/8B Vision Router + Telegram draft intelligence đã live; production build `9c142808...`, Turso connected. Việc ưu tiên P0 trước 8C là [Phase 8Y Yield Pocket + migration 2 leg](plans/sprint-8-samsung-vision-router/PHASE-8Y-YIELD-POCKETS.md); sau đó mới chạy 8C balance snapshot + 8D E2E.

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
    B1["18 Domain Skills\n(skills/<domain>/<skill-name>/SKILL.md)"]
    B2["24 Card Rules & MCC\n(accounts/cards/*.md)"]
    B3["Universal Batch Engine\n(scripts/batch_xlsx.py)"]
  end

  subgraph Engine["🗄️ Deterministic Math Engine"]
    C1[("Turso libSQL\nSQLite Views + Append-Only Ledger")]
    C2["D1 Read Fallback\nMigration Emergency Only"]
    C3["Cloudflare Worker Bridge\nMCP + REST + Guarded Admin Tools"]
  end

  subgraph Outputs["📤 Đồng bộ & Xuất bản"]
    D1["Excel & Sheet Batch Chuẩn Bank\n(MBB / VIB / VPB)"]
    D2["Google Sheets Công Nợ & Batch\n(Code.js v38)"]
    D3["Monthly Executive Report\n(reports/YYYY-MM.md)"]
  end

  Touchpoints --> Brain --> Engine --> Outputs
  A2 <-->|"Live Snapshot + Compact Reads"| C3
  A3 <-->|"MCP / REST Bridge"| C3
  C3 <--> C1
  C3 -.->|"fallback"| C2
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
4. **Mẹo cho iPadOS:** Dùng snapshot trong repo hoặc bấm **Live DB** để fetch qua Worker Bridge bằng `BRIDGE_API_TOKEN`; tuyệt đối không lưu Turso auth token trong Obsidian/Web client.

### 2. Quản trị DB
- Primary: **Turso/libSQL** qua Bridge MCP/REST hoặc CLI. Secret chỉ nằm trong `.env.local`, Cloudflare Worker secrets và GitHub Actions secrets.
- D1 và Neon/Postgres chỉ là fallback/migration recovery, không dùng làm primary vận hành.
- Các views tính toán chuẩn: `v_account_available_balance`, `v_person_cycle_debt`, `v_card_cycle_cashback`, `v_batch_pending_clear`, `v_transactions_enriched`.

---

## 🛠️ Bộ Công Cụ Agent CLI

CLI `scripts/neon_cli.py` giữ tên lịch sử nhưng hiện route theo `DB_BACKEND=turso` và gọi Turso trực tiếp qua helper Node bundled trong repo, hoặc qua Bridge khi có `BRIDGE_API_TOKEN`. Không cần `psql`:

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
  # Xuất từ batch mới nhất trong Live DB (Turso)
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
- [AGENTS.md](AGENTS.md) & [CLAUDE.md](CLAUDE.md) — Quy tắc vận hành, Anti-Loop & Fast-Path dành cho AI Agent.
- `accounts/` — Hồ sơ `.md` của [26 thẻ tín dụng](accounts/cards/_INDEX.md), [Ngân hàng](accounts/banks/_INDEX.md), [Số dư sinh lời](accounts/yield-pockets/vpbank-premier.md), và [Vàng & Đầu tư](accounts/wealth/_INDEX.md).
- `people/` — Hồ sơ công nợ cá nhân ([_INDEX.md](people/_INDEX.md)).
- `config/` — Từ điển [MCC](config/mcc/mcc-dictionary.md), [Subscriptions](config/subscriptions/active-subscriptions.md), và [Bank Mappings](config/bank-mappings/banks.md).
- `skills/` — 18 Agent Skills phân nhóm theo domain ([skills/_INDEX.md](skills/_INDEX.md)): `transactions/`, `banking/` (`salary-flow/SKILL.md`, `services-cron/SKILL.md`, `batch-transfer/SKILL.md`, `autopay-settlement-stage/SKILL.md`, `yield-interest/SKILL.md`), `debt/`, `cards/`, `reports/`, `wealth/`, và `testing/` ([e2e-db-read-write/SKILL.md](skills/testing/e2e-db-read-write/SKILL.md) — bộ test E2E nhiều Pha kiểm tra kết nối Turso & full quyền read/write).
- Gemini: giữ nguyên tên file **`SKILL.md`** khi upload; mỗi skill có folder riêng `skills/<domain>/<skill-name>/`. [Bản tổng](skills/SKILL.md) vẫn có sẵn; link tới skill khác không tự upload nội dung của skill đó.
- `dashboards/` — 11 Obsidian DataviewJS Dashboards (`00` → `10`, gồm [09-Volunteer-Cashback.md](dashboards/09-Volunteer-Cashback.md) và [10-Batch-Excel-Exports.md](dashboards/10-Batch-Excel-Exports.md)) + View OOP (`_views/entity_txns.js`, `_views/accounts_cards.js`, `_views/volunteer_cashback.js`, `_views/batch_excel.js`) hỗ trợ **Live DB Sync** (`🔄 Live DB` → `⚡ Live DB (ON)`).
- `web/` — Obsidian Online Viewer trên Cloudflare Workers Assets (`https://finance-manage-ag.namnt05.workers.dev/`) bảo vệ bằng Auth Gate (`web/worker.js`, `BRIDGE_API_TOKEN`).
  - [Deploy Private Finance Viewer](.github/workflows/deploy-finance-viewer.yml) kiểm tra bundle trên PR và deploy từ `main`, dùng chung `BRIDGE_API_TOKEN` secret với Bridge. Smoke test bắt buộc từ chối truy cập không xác thực vào HTML/snapshot và xác minh master Gemini cùng ba trang Yield. Không bật GitHub Pages công khai hoặc thay privacy gate của [Pages workflow](.github/workflows/pages.yml).
- `bridges/cloudflare-worker/` — Online Bridge (`finance-manage-ag-bridge`) chạy **Turso/libSQL primary**, giữ **Cloudflare D1 read fallback** (`DB_BACKEND=turso|d1|postgres`), Telegram Bot và MCP Streamable HTTP với **47 tools**. Worker đã modular hóa theo `core/`, `infrastructure/`, `ledger/`, `finance/`, `analytics/`, `autopay/`, `mcp/`, `telegram/`, `http/routes/` và `samsung/`; `index.js` chỉ compose/dispatch. Analytics/read operations nằm trong `analytics/*`; Auto-Pay ở `autopay/*`; writes fail-closed qua idempotency + transaction audit. Có `/api/full-snapshot`, `/api/transactions`, guarded admin tools, Learn-by-Me (`agent_aliases`) và provider AI discovery được timeout/sanitize. Ba connector Gemini: Read, Write, Simulator; không dùng connector thứ 4.
  - Trong mã nguồn, snapshot lọc tài khoản ưu tiên ID/tên chính xác, sau đó alias, số tài khoản hoặc tên người nhận; kết quả mơ hồ yêu cầu ID. Obsidian upsert cần preview trước, giữ nguyên binding SHA/nội dung/message và xác nhận `confirm=true` ở cấp `finance_write`; lỗi GitHub chỉ trả trạng thái an toàn. Các thay đổi này chưa hàm ý đã deploy.
  - Tạo tài khoản chỉ commit khi danh mục tài khoản vẫn khớp snapshot đã kiểm tra trùng chuẩn hóa; nếu danh mục thay đổi đồng thời thì từ chối và yêu cầu preview lại. Guard này không ngăn hệ thống ghi trực tiếp ngoài Bridge tạo trùng về sau.
- `database/` — SQLite schema/views dùng chung cho Turso/D1 (`d1/01_schema.sql`) và legacy Postgres schema (`schema/`, `functions/`) chỉ để recovery.
- `scripts/` — `neon_cli.py` (tự route Turso/D1/Postgres), Turso export/SQL helpers trong `bridges/cloudflare-worker/scripts/`, `services_autopay.py`, `batch_xlsx.py`, và `sheet-sync/Code.js`.
- `logs/` — Log runtime cục bộ (`logs/obsidian-live.log`, gitignored).

---

## ⚡ Đồng Bộ Live & Tự Động Hóa (Cloudflare + GitHub Actions)

**Auto-Pay settlement:** Credit Pay mới ở thẻ mặc định chờ xác nhận paid; income lịch sử không tự chứng minh paid. Trước deploy phiên bản settlement phải backup, duyệt và chạy migration schema Turso/D1; schema gate chặn deploy nếu thiếu cột/audit trigger. Backfill theo từng UUID và evidence, không tự động áp dụng: xem [skill settlement](skills/banking/autopay-settlement-stage/SKILL.md).

1. **Obsidian ↔ Web ↔ Telegram Live DB:**
   - Endpoint `GET /api/full-snapshot` trên `finance-manage-ag-bridge` trả dữ liệu Turso live (header `Cache-Control: no-store`).
   - Trên Obsidian (`00-Command-Center`, Card Grid, trang chi tiết) và Web Online, bấm **`🔄 Live DB`** 1 lần để lưu `BRIDGE_API_TOKEN` → Account/Card view tự đồng bộ mỗi 5 phút; thao tác/CLI ưu tiên endpoint lọc hẹp và ghi cập nhật `dashboards/_data/neon_snapshot.json` trên đĩa.
2. **Services Monthly Tự Động 100% (GitHub Actions):**
   - `.github/workflows/services-autopay.yml` (07:10 VN mỗi ngày): chuyển holding `Vcb Salad → Vcb Digi` đầu tháng và tự ghi bill `Bills & Utilities` theo ngày (01 Google One, 18 iCloud, 20 YouTube).
   - `.github/workflows/services-member-split.yml` (07:15 VN ngày 01 hàng tháng): chạy `neon_cli.py run-services-cron --execute` chia công nợ slot cho các thành viên, sync Google Sheet và cập nhật `neon_snapshot.json`.
3. **Learn-by-Me (`public.agent_aliases`):**
   - Viết tắt dạy qua Telegram/Claude/Mistral (`save_learned_alias`) được lưu vĩnh viễn trong Turso và tự động nạp cho cả 3 kênh.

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
4. Sau khi sửa JS/DataviewJS, kiểm tra cú pháp bằng WebKit `jsc`; chỉ chạy `sync-snapshot` khi cần và sau khi bảo vệ snapshot local. Commit & push lên branch riêng; merge `main` chỉ sau user xác nhận.
```

### Prompt 2 — Finance Operator (Submit Txn / Repay / Refund / Batch / Sheet Sync)
```text
Bạn là Finance Operator cho repo `/Users/rei/Github/finance-manage-ag`.
Nhiệm vụ của chat này CHỈ xử lý nghiệp vụ tài chính trên Live DB (Turso) qua `python3 scripts/neon_cli.py` và `scripts/batch_xlsx.py`, KHÔNG chỉnh sửa UI Obsidian trừ khi được yêu cầu.
Đọc và tuân thủ các skill trong `skills/`:
- Giao dịch thường & Hũ sinh lời (`Vpbank Premier` ➔ `VPBank`): `skills/transactions/submit-txn/SKILL.md`
- Tất toán công nợ (`/repay`): `skills/debt/repay-debt/SKILL.md` (`repay-debt --person ... --cycle ...`)
- Hoàn tiền / Chờ hoàn (`/refund`): `skills/transactions/refund-flow/SKILL.md`
- Đảo nợ sang kỳ mới (`/rollover`): `skills/debt/debt-rollover/SKILL.md` (`rollover-debt`)
- Batch Excel: `skills/banking/batch-transfer/SKILL.md` (`scripts/batch_xlsx.py`)
- Cron dịch vụ dùng chung: `skills/banking/services-cron/SKILL.md` (`run-services-cron`)
Quy tắc bắt buộc:
1. Luôn đồng bộ Google Sheet (`sync-sheet`) cho người liên quan và làm mới `neon_snapshot.json` (`sync-snapshot`) sau mọi thay đổi DB.
2. Luôn in Live Balance Card sau khi submit/repay để đối soát số dư tức thời.
```
