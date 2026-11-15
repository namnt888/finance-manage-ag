---
doc_type: master_plan
project: finance-manage-ag
repo_url: https://github.com/namnt888/finance-manage-ag
updated_at: 2026-11-15
status: in_progress
overall_progress: 82%
---

# 🗺️ MASTER PLAN & TIMELINE: `finance-manage-ag` (Zero-Code / Agent-First)

> [!IMPORTANT] Mục tiêu tối thượng
> Chuyển đổi hoàn toàn hệ thống `money-gemini` (Next.js + Supabase + Edge Functions) sang kiến trúc **Zero-Code / Agent-First** tại repo độc lập **[namnt888/finance-manage-ag](https://github.com/namnt888/finance-manage-ag)**:
> - **Database & Deterministic Math:** **Neon Serverless PostgreSQL (`neondb`)** + **TablePro** (Native Mac/iPad GUI).
> - **Local & Mobile Dashboard:** **Obsidian Vault + DataviewJS** (chạy mượt trên cả **macOS & iPadOS** qua Neon HTTP SQL `fetch`).
> - **Universal Batch Excel Engine:** `scripts/batch_xlsx.py` đọc trực tiếp file mẫu `mbb.xlsx`, `vib.xlsx` và **tự động thích ứng với bất kỳ mẫu Excel ngân hàng mới nào** có cấu trúc khác hoàn toàn.
> - **Zero-VPS Online Agent & Vision OCR (Giai đoạn tiếp theo):** **Mistral (`mistral-small` + `pixtral-12b`)** + **Cloudflare Worker** + **Telegram / Samsung Modes & Routines** + **Google Apps Script (`Code.js` v25)**.

---

## 🔥 1. HEATMAP TIẾN ĐỘ TỔNG THỂ (PROGRESS HEATMAP)

| Milestone | Hạng mục chính | Tiến độ (Heatmap) | % | Trạng thái |
|---|---|---|---|---|
| **M0: Discovery & Architecture** | Audit 25 bảng DB, 22 docs nghiệp vụ, chốt kiến trúc Neon + Obsidian + Mistral | `██████████` | **100%** | 🟢 **DONE** |
| **M1: Repo & Skeletons** | Tạo repo `finance-manage-ag`, push Git, sinh tự động 24 file `.md` thẻ, 16 file nợ, 3 hũ sinh lời | `██████████` | **100%** | 🟢 **DONE** |
| **M2: Neon DB & SQL Views** | Tạo 25 bảng, 5 Views, 2 RPC (`submit_agent_txn`), migrate 3,020 rows, đối soát 0đ lệch, nối TablePro | `██████████` | **100%** | 🟢 **DONE** |
| **M3: Core Agent Skills & Batch** | 9 `SKILL.md`, `neon_cli.py`, `batch_xlsx.py` (`mbb.xlsx`, `vib.xlsx` + auto-inspect mẫu mới), `README.md` | `██████████` | **100%** | 🟢 **DONE** |
| **M4: Obsidian & Online Bridge** | `M4-S1` 4 Dashboard Obsidian (Mac + iPad) **DONE**; `M4-S2` Cloudflare Worker + Mistral/Samsung OCR | `█████░░░░░` | **50%** | 🟡 **NEXT** |
| **M5: Deep Rules & Cutover** | Điền chi tiết tier/MCC cho 24 thẻ khi bạn gửi link ngân hàng & nghiệm thu Cutover | `██░░░░░░░░` | **20%** | ⚪ **TODO** |

**Tổng tiến độ dự án:** `████████░░` **82% (9 / 11 Sprints Completed)**

---

## 📅 2. MILESTONE TIMELINE & SPRINT ROADMAP

```mermaid
flowchart LR
  M0["🟢 M0: Discovery\n& Architecture\n(DONE)"] --> M1["🟢 M1: Repo Scaffold\n& 45+ MD Skeletons\n(DONE)"]
  M1 --> M2["🟢 M2: Neon DB Migration\n& 5 Deterministic Views\n(DONE)"]
  M2 --> M3["🟢 M3: 9 Core Skills\n& Universal Batch Engine\n(DONE)"]
  M3 --> M4["🟡 M4: Obsidian Mac/iPad (DONE)\n& Mistral/Samsung Bridge (NEXT)"]
  M4 --> M5["⚪ M5: Pre-fill 24 Card\nDetails & Final Cutover"]
```

---

## 📋 3. CHI TIẾT TỪNG PHASE / SPRINT

### 🟢 Milestone 0: Discovery, Audit & Architecture Design (`DONE`)
- [x] **`M0-S1` — Full Repo & DB Audit:** Đọc toàn bộ 22 file `docs/knowledge/*.md`, `.claude/skills/`, `cashback.pure.ts`, `financial.service.ts`, `export-xlsx.py`, `Code.js`.
- [x] **`M0-S2` — Architecture Blueprint:** Thiết kế kiến trúc 4 tầng, giải quyết bài toán chống lệch số dư bằng SQL Views và kết nối Obsidian trên iPad qua Neon HTTP SQL API.

### 🟢 Milestone 1: Repo Initialization & Skeleton Generation (`DONE`)
- [x] **`M1-S1` — Khởi tạo `/Users/rei/Github/finance-manage-ag` & Push 1st Commit:** Đã push lên `https://github.com/namnt888/finance-manage-ag.git`.
- [x] **`M1-S2` — Auto-Generate Skeleton `.md` từ DB hiện tại:**
  - [x] 24 file thẻ tín dụng tại `accounts/cards/*.md` + `accounts/cards/_INDEX.md`.
  - [x] 3 file tài khoản sinh lời tại `accounts/yield-pockets/*.md` (`vpbank-premier.md`, `msb-saving.md`, `shinhan-premier.md`).
  - [x] Danh mục ngân hàng (`accounts/banks/_INDEX.md`) & Vàng/Đầu tư (`accounts/wealth/_INDEX.md`).
  - [x] 16 hồ sơ người nợ tại `people/*.md` + `people/_INDEX.md`.
  - [x] File cấu hình `config/subscriptions/active-subscriptions.md`, `config/bank-mappings/banks.md`, `config/mcc/mcc-dictionary.md`.

### 🟢 Milestone 2: Neon PostgreSQL Migration, SQL Views & TablePro (`DONE`)
- [x] **`M2-S1` — Schema & Deterministic Views Setup:**
  - [x] Tạo 25 bảng chuẩn tại `database/schema/01_tables.sql`.
  - [x] Tạo 5 Views tại `database/schema/02_views.sql`:
    1. `v_transactions_enriched`
    2. `v_account_available_balance` (tự động gộp hạn mức thẻ mẹ - thẻ con `parent_id` & số dư sinh lời)
    3. `v_person_cycle_debt` (tính chính xác `net_debt` từng người theo từng kỳ)
    4. `v_card_cycle_cashback` (tính `spent_amount`, `min_spend_needed`, `remaining_cb_cap`, `net_vol_profit`)
    5. `v_batch_pending_clear` (phân biệt rõ thẻ **Trả thẳng** vs **Chờ trích nợ từ TK liên kết**)
  - [x] Tạo 2 RPC Functions tại `database/functions/01_rpc.sql` (`compute_card_cycle_tag`, `submit_agent_txn`).
- [x] **`M2-S2` — Data Migration, Parity Check & TablePro:**
  - [x] Migrate toàn bộ **3,020 dòng dữ liệu** sang Neon PostgreSQL (`neondb`), bảo toàn 100% UUID.
  - [x] Đối soát chéo toàn bộ **59/59 tài khoản**: **0 lệch số dư (`0 VND diff`)**.
  - [x] Đã kết nối **TablePro** và cập nhật đầy đủ 46 mã ngân hàng chuẩn `vib_name` từ sheet `Hướng dẫn` của `vib.xlsx` vào bảng `bank_mappings`.

### 🟢 Milestone 3: Core Agent Skills & Universal Batch Excel Engine (`DONE`)
- [x] **`M3-S1` — 9 Core Skills (`skills/*/SKILL.md`), `neon_cli.py`, `AGENTS.md` & `README.md`:**
  - [x] `skills/submit-txn/SKILL.md` — Ghi giao dịch cá nhân, chia bill, thu/trả nợ qua `neon_cli.py submit-txn`.
  - [x] `skills/batch-transfer/SKILL.md` — Luồng `/batch` tự động điền mẫu Excel `MBB` / `VIB` / ngân hàng mới.
  - [x] `skills/yield-interest/SKILL.md` — Luồng `/interest` quản lý số dư sinh lời (VPBank, MSB, Shinhan).
  - [x] `skills/card-advisor/SKILL.md` — Luồng `/advisor` tra MCC + kiểm tra hạn mức cashback còn trống real-time.
  - [x] `skills/debt-rollover/SKILL.md` — Luồng đáo/chuyển kỳ nợ cá nhân.
  - [x] `skills/reconcile-statement/SKILL.md` — Luồng đối soát sao kê thẻ tín dụng.
  - [x] `skills/samsung-image-to-txn/SKILL.md` — Luồng bóc tách ảnh chụp màn hình ngân hàng / VietQR.
  - [x] `skills/wealth-gold/SKILL.md` — Luồng quản lý Vàng & Chứng chỉ tiền gửi/quỹ.
  - [x] `skills/monthly-report/SKILL.md` — Luồng `/report` xuất báo cáo phân tích tài chính & lợi nhuận cashback hàng tháng.
- [x] **`M3-S2` — Universal Batch Excel Inspector & Generator (`scripts/batch_xlsx.py`):**
  - [x] Tích hợp 2 file mẫu thật `batches/templates/mbb.xlsx` và `batches/templates/vib.xlsx`.
  - [x] Tự động xóa các dòng sample giả lập (`Nguyễn Văn A..J` ở dòng 5..14 trong `vib.xlsx`), điền dữ liệu thật giữ nguyên 100% style XML, merged cells, `customXml` và dropdown ngân hàng.
  - [x] Hỗ trợ lệnh `python3 scripts/batch_xlsx.py inspect <new_bank.xlsx>` để tự động nhận diện cấu trúc của **bất kỳ file mẫu ngân hàng mới nào** trong tương lai.

### 🟡 Milestone 4: Obsidian Dashboards (Mac + iPad) & Zero-VPS Online Bridge (`50% DONE`)
- [x] **`M4-S1` — 4 Dashboard Obsidian (`dashboards/*.md`) cho Mac & iPad (`DONE`):**
  - [x] `dashboards/00-Command-Center.md`
  - [x] `dashboards/01-Cards-Cashback-Cap.md`
  - [x] `dashboards/02-People-Debt-Matrix.md`
  - [x] `dashboards/03-Batch-And-Wealth.md`
- [ ] **`M4-S2` — Cloudflare Worker + Mistral + Telegram + Samsung Routine & GitHub Actions Cron (`NEXT`):**
  - [ ] Viết `bridges/cloudflare-worker/index.js` kết nối Telegram Bot + Samsung Screenshot Webhook -> Mistral (`mistral-small` / `pixtral-12b`) -> Neon `submit_agent_txn` RPC -> Google Sheet Sync (`Code.js`).
  - [ ] Tạo `.github/workflows/monthly-automation.yml` tự động sinh giao dịch trả góp/subscription đầu tháng và gửi báo cáo `/report`.

### ⚪ Milestone 5: Deep Card Rules Enrichment & Cutover (`TODO`)
- [ ] **`M5-S1` — Cập nhật chi tiết Rule 24 thẻ tín dụng:** Bạn gửi link/ảnh điều khoản từng thẻ -> Agent điền đầy đủ bảng MCC, tier hoàn tiền và điều kiện loại trừ vào `accounts/cards/*.md` + đồng bộ bảng `cashback_rules`.

---

## 👉 4. HƯỚNG DẪN BƯỚC TIẾP THEO (WHAT TO DO NEXT)

Hiện tại **Milestone 0, 1, 2, 3 và M4-S1 (82% toàn dự án)** đã hoàn tất! Bạn có thể trải nghiệm ngay:
1. **Mở kho Obsidian:** Mở app Obsidian -> *Open folder as vault* -> chọn `/Users/rei/Github/finance-manage-ag` -> bật plugin **Dataview** (bật *Enable JavaScript Queries*) -> mở `dashboards/00-Command-Center.md` và `01-Cards-Cashback-Cap.md` để xem số liệu live từ Neon DB!
2. **Thử nghiệm xuất Batch Excel (`/batch`):** Gõ trực tiếp trong chat với mình (hoặc chạy CLI) để tạo file batch MBB/VIB từ dữ liệu thật.
3. **Bước tiếp theo theo Plan (`M4-S2` & `M5-S1`):**
   - **Lựa chọn A (`M5-S1` - Điền chi tiết Rule 24 thẻ):** Bạn gửi dần link hoặc tài liệu điều khoản của các thẻ tín dụng để mình điền chi tiết rule hoàn tiền vào 24 file `accounts/cards/*.md` và bảng `cashback_rules`.
   - **Lựa chọn B (`M4-S2` - Thiết lập Online Bridge & Tự động hóa):** Mình tạo bộ code **Cloudflare Worker (Mistral + Telegram + Samsung Screenshot OCR)** và **GitHub Actions Cron** (tự động hóa đầu tháng).
