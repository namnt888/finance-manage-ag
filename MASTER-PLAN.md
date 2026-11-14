---
title: "Master Execution Plan, Heatmap & Sprint Roadmap — finance-manage-ag"
created: 2026-11-14
updated: 2026-11-14
tags:
  - master-plan
  - roadmap
  - heatmap
  - neon-postgres
  - agent-first
status: Active (M0, M1, M2 Done -> Next: M3 Skills & /batch Excel)
---

# 🗺️ MASTER PLAN & SPRINT ROADMAP (`finance-manage-ag`)

> [!IMPORTANT] Kim Chỉ Nam Thực Thi (Anti-Drift Rules)
> 1. **Không làm lệch thứ tự Phase:** Hoàn thành tầng **Database (Neon) + Sườn `.md` (M1 & M2)** trước khi gắn **Skills/MCP (M3)** và **Tự động hóa/Dashboards (M4)**.
> 2. **Rule Thẻ Tín Dụng (`accounts/cards/*.md`):** Đã tạo sẵn bộ sườn `.md` từ dữ liệu DB hiện có để hệ thống chạy ngay; bạn có thể gửi link chi tiết từng thẻ để cập nhật/chuẩn hóa bất kỳ lúc nào mà **không chặn** tiến độ của DB hay các luồng khác.
> 3. **Zero-Hallucination Math:** Mọi phép tính số dư (`Available`), nợ (`Net Debt`), và hạn mức hoàn tiền (`Remaining Cap`) đều do **Neon Postgres Views & Functions** xử lý 100%.

---

## 1. 📊 Tiến Độ Tổng Thể & Heatmap (System Readiness Heatmap)

| Phân hệ (Module) | Hạng mục chi tiết | Sprint | Trạng thái | Độ phủ | Ghi chú |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **0. Discovery & Audit** | Đọc hiểu repo cũ, truy vết luồng, kiểm kê 59 accounts, 58 rules, 10 batches | `M0-S1` | 🟢 **DONE** | `▓▓▓▓▓▓▓▓▓▓ 100%` | Đã chụp snapshot toàn bộ DB thực tế |
| **0. Architecture RFC** | Chốt kiến trúc **Neon Postgres + Cloudflare Worker (Mistral) + Obsidian iPad + TablePro** | `M0-S2` | 🟢 **DONE** | `▓▓▓▓▓▓▓▓▓▓ 100%` | Chi tiết tại `ARCHITECTURE.md` |
| **1. Repo Scaffold** | Khởi tạo `/Users/rei/Github/finance-manage-ag`, phân chia 9 skills & cấu trúc thư mục, push 1st commit | `M1-S1` | 🟢 **DONE** | `▓▓▓▓▓▓▓▓▓▓ 100%` | Đã push lên `namnt888/finance-manage-ag` |
| **1. Markdown Skeletons** | Sinh tự động sườn `.md` cho 24 thẻ active, 25 bank, 3 túi sinh lời, 4 tài sản, 16 people (Pre-fill từ DB cũ) | `M1-S2` | 🟢 **DONE** | `▓▓▓▓▓▓▓▓▓▓ 100%` | Đã sinh toàn bộ file `.md` + `_INDEX.md` |
| **2. Neon DB Migration** | Tạo project Neon, bê nguyên 25 bảng (3,020 dòng) từ Supabase sang Neon, giữ nguyên 100% UUID | `M2-S1` | 🟢 **DONE** | `▓▓▓▓▓▓▓▓▓▓ 100%` | `01_tables.sql` + dữ liệu đã lên `neondb` |
| **2. Deterministic Views** | Viết 5 SQL Views (`v_account_available_balance`, `v_person_cycle_debt`, `v_card_cycle_cashback`...) & RPC | `M2-S2` | 🟢 **DONE** | `▓▓▓▓▓▓▓▓▓▓ 100%` | Parity Check 59 accounts: sai số = `0 VND` |
| **3. Core Agent Skills** | Viết 9 file `SKILL.md` (`/submit`, `/batch`, `/interest`, `/advisor`, `/reconcile`, `/rollover`, `/gold`, `/report`) | `M3-S1` | 🟡 **NEXT** | `░░░░░░░░░░ 0%` | Cho Antigravity / Claude / OpenCode |
| **3. Batch Excel Engine** | Đưa mẫu `.xlsx` vào `batches/templates/`, viết script điền tiền & tách **Trả thẳng vs. Chờ trả Linked Bank** | `M3-S2` | 🟡 **NEXT** | `░░░░░░░░░░ 0%` | Gõ `/batch` là ra file `.xlsx` + lưu DB |
| **4. Obsidian Dashboards** | Tạo 4 màn hình DataviewJS (`Command Center`, `Cards Cap`, `People Debt`, `Wealth`) chạy trên Mac & iPad | `M4-S1` | ⚪ **PENDING** | `░░░░░░░░░░ 0%` | Fetch trực tiếp qua Neon HTTP SQL API |
| **4. Zero-VPS Bridge** | Deploy Cloudflare Worker kết nối **Mistral (Text + Pixtral Vision)**, Telegram/Slack, Samsung & Google Sheet | `M4-S2` | ⚪ **PENDING** | `░░░░░░░░░░ 0%` | Tự động hóa ảnh chụp màn hình trừ tiền |
| **5. Monthly Cron & Report**| GitHub Actions ngày 01 hàng tháng (Subscriptions, Installments, Tab Sheet mới) & Skill `/report` | `M5-S1` | ⚪ **PENDING** | `░░░░░░░░░░ 0%` | Báo cáo phân tích tài chính cuối tháng |

---

## 2. 🗓️ Milestone Timeline & Chia Nhỏ Từng Sprint (Roadmap)

```mermaid
flowchart LR
    M0["🟢 M0: Discovery & Architecture<br/>(M0-S1, M0-S2 — DONE)"] --> M1["🟢 M1: Scaffold & MD Skeletons<br/>(M1-S1, M1-S2 — DONE)"]
    M1 --> M2["🟢 M2: Neon Postgres & Views<br/>(M2-S1, M2-S2 — DONE)"]
    M2 --> M3["🟡 M3: 9 Skills & /batch Excel<br/>(M3-S1, M3-S2 — NEXT)"]
    M3 --> M4["⚪ M4: Obsidian iPad & Mistral Bridge<br/>(M4-S1 Dashboards, M4-S2 Worker)"]
    M4 --> M5["⚪ M5: Cron & Monthly Report<br/>(M5-S1 Automation & Analytics)"]
```

### 🏁 Milestone 0: Khảo Sát Nghiệp Vụ & Chốt Kiến Trúc — `🟢 COMPLETED`
- [x] **`M0-S1` — Mandatory Discovery & DB Audit:** Đọc toàn bộ `docs/knowledge/`, `cashback.pure.ts`, `financial.service.ts`, `Code.js` v25; kiểm kê 59 tài khoản, 26 thẻ, 9 cụm Linked Bank, 3 túi sinh lời, 16 người nợ.
- [x] **`M0-S2` — Architecture Blueprint:** Chốt kiến trúc **Neon Postgres + Cloudflare Worker (Mistral) + Obsidian (Mac/iPad) + TablePro**.

---

### 🏗️ Milestone 1: Khởi Tạo Repo & Bộ Sườn Markdown (`.md` Skeletons) — `🟢 COMPLETED`
- [x] **`M1-S1` — Scaffold Directory & 1st Commit (`🟢 DONE`):**
  - Tạo thư mục `/Users/rei/Github/finance-manage-ag` độc lập, phân chia rõ `accounts/`, `batches/`, `config/`, `skills/`, `dashboards/`, `database/`, `workers/`.
  - Push `1st commit` lên `https://github.com/namnt888/finance-manage-ag`.
- [x] **`M1-S2` — Auto-Generate `.md` Skeletons (`🟢 DONE`):**
  - Đã sinh tự động **24 file sườn `.md`** cho toàn bộ thẻ active trong `accounts/cards/` kèm `accounts/cards/_INDEX.md`.
  - Đã sinh tự động `accounts/banks/_INDEX.md`, `accounts/yield-pockets/*.md` (`Vpbank Premier`, `MSB Saving`, `Shinhan Premier`), `accounts/wealth/_INDEX.md`, và `people/*.md` (16 hồ sơ kèm `sheet_url`).
  - Đã tạo `config/mcc/mcc-dictionary.md`, `config/subscriptions/active-subscriptions.md`, `config/bank-mappings/banks.md`.

---

### 🐘 Milestone 2: Di Trú Sang Neon Postgres & Xây Dựng Deterministic Engine — `🟢 COMPLETED`
- [x] **`M2-S1` — Neon Postgres Setup & Full Data Migration (`🟢 DONE`):**
  - Đã kết nối tới Neon Postgres (`neondb` — PostgreSQL 18.7 tại `ap-southeast-1`) qua `.env.local` bảo mật.
  - Đã di trú **25 bảng (3,020 bản ghi: 996 transactions, 1,224 events, 59 accounts, 58 rules...)** sang Neon, giữ nguyên 100% UUID.
- [x] **`M2-S2` — Deterministic SQL Views & Stored Functions (`🟢 DONE`):**
  - Đã khởi tạo 5 SQL Views trên Neon (`database/schema/02_views.sql`): `v_transactions_enriched`, `v_account_available_balance`, `v_person_cycle_debt`, `v_card_cycle_cashback`, `v_batch_pending_clear`.
  - Đã khởi tạo hàm RPC `submit_agent_txn(...)` và `compute_card_cycle_tag(...)` (`database/functions/01_rpc.sql`).
  - **Parity Check:** Kiểm tra đối chiếu toàn bộ 59 tài khoản giữa Neon View và thuật toán `financial.service.ts` đạt **0 lệch (0 VND diff)**.

---

### 🧠 Milestone 3: Hệ Thống 9 Agent Skills & Luồng `/batch` Excel Mới — `⚪ UPCOMING`
- [ ] **`M3-S1` — Xây dựng các Skills cốt lõi (`skills/*/SKILL.md`):**
  - `skills/submit-txn/SKILL.md`: Ghi nhận giao dịch cá nhân (lương `Salad`, điện `Power`, nước `Water`, phí ngoại tệ `FX Fee`), giao dịch nợ, và đồng bộ Google Sheet.
  - `skills/yield-interest/SKILL.md`: Ghi nhận lãi ngày (`VPBank Premier` 11,709đ/ngày, `MSB Saving` 2,000đ/ngày, `Shinhan Premier` 2,000đ/ngày).
  - `skills/card-advisor/SKILL.md`: Tra cứu MCC + đọc `accounts/cards/*.md` + query `v_card_cycle_cashback` để gợi ý thẻ tối ưu.
  - `skills/debt-rollover/SKILL.md` & `skills/reconcile-statement/SKILL.md` & `skills/wealth-gold/SKILL.md`.
- [ ] **`M3-S2` — Xây dựng Skill `/batch` Mới (Template Excel $\rightarrow$ Auto Fill $\rightarrow$ DB Linked/Direct):**
  - Bạn bỏ các file Excel mẫu (`MBB-Before-05.xlsx`, `MBB-After-15.xlsx`...) vào `batches/templates/`.
  - Viết script Python/Node nhẹ đi kèm skill `skills/batch-transfer/` để khi gõ `/batch`, Agent tự điền số tiền vào đúng dòng của file mẫu, xuất ra `batches/exports/YYYY-MM-*.xlsx`, đồng thời tạo giao dịch `BATCH_CLEARING` và phân loại tự động khoản nào **Trả thẳng vào thẻ (`Direct`)**, khoản nào **Chờ trả ở tài khoản ngân hàng liên kết (`Linked Bank`)**.

---

### 📱 Milestone 4: Obsidian Dashboards (Mac + iPad) & Zero-VPS Mistral Bridge — `⚪ UPCOMING`
- [ ] **`M4-S1` — Obsidian DataviewJS Dashboards (Tương thích 100% iPad & Mac):**
  - `dashboards/00-Command-Center.md`: Tổng quan tài sản, túi sinh lời, số dư ngân hàng và các khoản Batch đang chờ cắt nợ.
  - `dashboards/01-Cards-Cashback.md`: Bảng hạn mức khả dụng & Remaining Cashback Cap của 26 thẻ.
  - `dashboards/02-People-Debt.md`: Ma trận công nợ từng người theo kỳ + trạng thái đồng bộ Google Sheet.
  - `dashboards/03-Wealth-Gold.md`: Bảng nắm giữ Vàng (`SJC/DOJI/PNJ`), giá vốn, giá thị trường live và Lãi/Lỗ.
- [ ] **`M4-S2` — Cloudflare Worker Gateway (Mistral Text/Vision + Telegram/Slack + Samsung):**
  - Deploy 1 Cloudflare Worker miễn phí kết nối **Mistral API (`mistral-small` + `pixtral-12b` Vision)**, **Neon HTTP SQL**, và **Google Apps Script (`Code.js`)**.
  - Kết nối Bot Telegram / Slack và thiết lập luồng **Samsung Screenshot / Notification $\rightarrow$ Auto Transaction**.

---

### 📈 Milestone 5: Báo Cáo Phân Tích Hàng Tháng (`/report`) & Cron Tự Động — `⚪ UPCOMING`
- [ ] **`M5-S1` — Skill `/report` & GitHub Actions Cron:**
  - Hoàn thiện `skills/monthly-report/SKILL.md` để xuất báo cáo phân tích tài chính chuyên sâu mỗi cuối tháng vào `reports/YYYY-MM.md`.
  - Thiết lập `.github/workflows/monthly-cron.yml` tự động sinh giao dịch `Subscriptions` (Youtube, iCloud) & `Installments` vào ngày 01 hàng tháng.
- [ ] **`M5-S2` — Tinh gọn & Cập nhật Chi tiết Rule 26 Thẻ:**
  - Cập nhật chi tiết từng file `accounts/cards/*.md` khi bạn gửi link điều khoản/rule của từng ngân hàng.

---

## 3. 🧭 Hướng Dẫn Từng Bước: Tiếp Theo Bạn Và Tôi Cần Làm Gì? (Next Action Steps)

Để **không bao giờ đi lệch Plan**, ngay sau bước `M1-S1` (hôm nay), chúng ta sẽ đi tuần tự qua **3 bước thực hành cực gọn** dưới đây:

### 👉 BƯỚC TIẾP THEO SỐ 1 (`Sprint M1-S2`): Tạo Sườn `.md` Tự Động Từ DB Hiện Tại (Không cần chờ Rule thẻ mới)
- **Tôi sẽ làm gì?** Dùng bản snapshot vừa lấy từ DB hiện tại để sinh tự động toàn bộ **sườn file `.md` (Skeleton)** cho 26 thẻ (`accounts/cards/*.md`), 25 ngân hàng (`accounts/banks/*.md`), 3 túi sinh lời (`accounts/yield-pockets/*.md`), và 16 người nợ (`people/*.md`).
- **Tại sao làm vậy trước?** Mỗi file thẻ `.md` sẽ có sẵn chuẩn xác `account_id`, `name`, `credit_limit`, `billing_day`, `linked_bank`, `family_parent_id` và rule sơ bộ đang có trong DB. Hôm nào rảnh bạn gửi link rule thẻ nào (vd Shinhan, VPB, VIB...), tôi chỉ cần mở đúng file `.md` của thẻ đó ra cập nhật lại phần `tiers / rates / excluded_mccs` — cực kỳ nhàn và không ảnh hưởng tới tiến độ chung!

### 👉 BƯỚC TIẾP THEO SỐ 2 (`Sprint M2-S1`): Tạo Neon Postgres Free & Chuyển Toàn Bộ DB Sang Neon (5 phút)
- **Bạn cần làm gì?**
  1. Đăng nhập vào **[https://neon.tech](https://neon.tech)** (bằng tài khoản GitHub/Google — hoàn toàn Free).
  2. Bấm **Create Project** $\rightarrow$ Đặt tên `finance-manage-ag` $\rightarrow$ Chọn Region **AWS Asia Pacific (Singapore - `ap-southeast-1`)**.
  3. Copy chuỗi **Connection String** (`postgresql://neondb_owner:...@ep-...ap-southeast-1.aws.neon.tech/neondb?sslmode=require`) gửi cho tôi (hoặc dán vào `.env` local).
- **Tôi sẽ làm gì ngay khi có Connection String?**
  1. Tự động chạy script di trú toàn bộ bảng + dữ liệu từ Supabase hiện tại sang **Neon Postgres** (giữ nguyên 100% UUID để Google Sheet của Tuấn không bị lệch bất kỳ dòng nào).
  2. Khởi tạo luôn **5 SQL Views tính Balance / Debt / Cashback / Batch Pending** trên Neon (`Sprint M2-S2`).
  3. Hướng dẫn bạn dán đúng 1 dòng Connection String đó vào **[TablePro](https://tablepro.app)** trên Mac và **Obsidian** trên iPad để thấy ngay dữ liệu thật hiện lên!

### 👉 BƯỚC TIẾP THEO SỐ 3 (`Sprint M3-S1 & M3-S2`): Kết Nối Agent Local + Bỏ File Mẫu Excel `/batch`
- Sau khi Neon DB và Sườn `.md` đã lên sóng:
  1. Tôi cấu hình **MCP Postgres / Neon** ngay trên máy bạn để **Antigravity (tôi)** hoặc **Claude / OpenCode** có thể đọc file `.md` trong `/Users/rei/Github/finance-manage-ag` và ghi/đọc trực tiếp từ Neon DB + đồng bộ Google Sheet.
  2. Bạn chép file Excel mẫu chuyển khoản theo lô (MBB / VIB) của bạn vào thư mục `/Users/rei/Github/finance-manage-ag/batches/templates/` để tôi kích hoạt lệnh `/batch`.
