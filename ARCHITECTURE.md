---
title: "Money-Gemini: Zero-Code / Agent-First Architecture & Migration Plan"
created: 2026-11-14
tags:
  - architecture
  - agent-first
  - mcp
  - obsidian
  - financial-ledger
status: Historical RFC — Current Production Override at top
---

# Kiến Trúc Zero-Code / Agent-First (`money-gemini` vNext)

> [!IMPORTANT] Current Production Architecture — updated 2026-11-19
> - **Primary database:** Turso/libSQL (`DB_BACKEND=turso`), with the existing SQLite schema/views.
> - **Bridge:** Cloudflare Worker MCP/REST/Telegram reads and writes Turso through `@libsql/client/web`.
> - **Fallbacks:** Cloudflare D1 only for emergency/read-write fallback; Neon/Postgres is legacy recovery only. Supabase is not the active runtime backend.
> - **Backup:** Daily GitHub Actions SQL export to a private artifact with 14-day retention; Turso keepalive runs every 3 days.
> - **UI:** Obsidian/Web use compact Bridge endpoints and snapshots; saved Account/Card views refresh every 5 minutes rather than every 30 seconds.
> - Các phần dưới đây là lịch sử RFC/decision record; không dùng các kết luận cũ về Neon/Supabase làm source of truth vận hành hiện tại.

> [!IMPORTANT] Mục tiêu Tái cấu trúc
> Chuyển đổi `money-gemini` từ stack Full-stack nặng nề (**Next.js 19 + Supabase 15+ bảng + Edge Functions + pg_net + GAS Webhook**) sang kiến trúc **Zero-Code / Agent-First**:
> - **Source of Truth (Rules & Workflows):** 100% Markdown (`.md`) với YAML Frontmatter chuẩn hóa trong Obsidian Vault / Git Repo.
> - **Source of Truth (Ledger Data):** **Hybrid Append-Only Ledger** (SQLite/CSV/Markdown Ledger локаl + Google Sheets Master/People Sync qua MCP) — nơi **AI Agent tuyệt đối KHÔNG tự cộng trừ số dư**, mà ủy quyền 100% phép tính tổng cho **Deterministic Calculation Engine** (SQLite Views / DuckDB / DataviewJS / Google Sheets `ARRAYFORMULA` + `SUMIFS`).

---

## 1. Phân Tích Hiện Trạng & Case Study Thực Tế (Phase 1)

### 1.1. Truy vết Case Study trên hệ thống cũ
**Câu lệnh:**
> `"Submit txn cho Tuấn: 'Cọc fpt' 30tr thẻ shinhan supreme hôm qua"`

Để xử lý 1 câu lệnh này, hệ thống `money-gemini` hiện tại phải đi qua **11 bước liên hoàn** qua 4 môi trường thực thi (Agent CLI $\rightarrow$ Next.js Node Runtime $\rightarrow$ Supabase Postgres $\rightarrow$ Deno Edge Function $\rightarrow$ Google Apps Script V8):

1. **Agent Pre-flight (`docs/agent-workflow-submit-txn.md`):** Agent đọc tài liệu, phân tích ngữ nghĩa (`amount = 30000000`, `type = "expense"`, `person_name = "Tuấn"`, `account_name = "Shinhan Supreme"`, `occurred_at = yesterday`, `notes = "Cọc fpt"`).
2. **HTTP Call (`POST /api/agent/submit-txn`):** Gửi JSON qua Next.js API route kèm `x-agent-token` (`src/app/api/agent/submit-txn/route.ts`).
3. **Validation & Normalization (`src/domain/agent-submit.ts`):** Chạy `validateAgentSubmitTxnPayload()` và `normalizeAgentSubmitTxnPayload()`, tính `final_price`, gán `persisted_cycle_tag` và `debt_cycle_tag`. *(Lưu ý: `submit-txn` hiện tại mặc định `persisted_cycle_tag = occurredAt.slice(0,7)` nếu agent không truyền — dễ lệch nếu chưa tra `billing_day` của thẻ!)*.
4. **DB Lookups (3 round-trips tới Supabase):**
   - Query `accounts` (`ILIKE 'Shinhan Supreme'`, `is_active = true`).
   - Query `people` (`ILIKE 'Tuấn'` trên `name` rồi fallback sang `label`).
   - Query `categories` (nếu `repayment`).
5. **DB Insert (`transactions`):** Ghi 1 dòng vào bảng `transactions` với `status = 'posted'`, `is_sync_sheet = true`.
6. **Async Side-Effect 1 — Cashback Engine (`src/lib/services/cashback.service.ts`):**
   - Trong `route.ts` dòng 219-221: gọi chuỗi promise `updateCashbackCycle()` $\rightarrow$ `calculateTransactionCashback()` $\rightarrow$ `updateCashbackCycle()` (**chạy lặp `recalculateCycleCashback` tới 3 lần liên tiếp!**).
   - Mỗi lần chạy lại query `accounts`, `cashback_rules`, `transactions` (cả kỳ), `cashback_type_configs`, `cashback_cycles` $\rightarrow$ `DELETE` toàn bộ `cashback_entries` (`mode='virtual'`) của kỳ đó $\rightarrow$ `INSERT` lại từ đầu $\rightarrow$ `UPDATE cashback_cycles`.
7. **Async Side-Effect 2 — Postgres Trigger (`notify_sheet_sync`):**
   - Trigger `AFTER INSERT ON transactions` bắn `net.http_post` (fire-and-forget qua `pg_net`) tới Supabase Edge Function `sync-to-sheets`.
8. **Edge Function (`sync-to-sheets`):** Đọc `deploy_configs` / `people.sheet_url`, biến đổi `record.cycle_tag = debt_cycle_tag || persisted_cycle_tag`, gọi HTTP POST tới Google Apps Script Web App (`exec`).
9. **Google Apps Script (`scripts/sheet-sync/Code.js` v25):**
   - Xin `LockService.getScriptLock().tryLock(30000)`.
   - Chạy `ensureSetup(sheet)`: kiểm tra/migrate layout cột `A..Q`, xóa `M1:O5`, ghi lại toàn bộ header, format cột, conditional formatting, summary formulas (`O2:O5`).
   - Ghi dòng mới vào `A..K` và `P..Q` (`Src`, `SortKey`), chạy `applyAllFormatting()`, `applyArrayFormulas()` (`D1`, `I1`, `J1`), rồi đọc lại toàn bộ sheet để `sortDataRows(sheet)` và ghi đè lại.
10. **Realtime UI Refresh:** Supabase Realtime bắn websocket về trình duyệt (`useRealtimeTransactions.ts` $\rightarrow$ `router.refresh()`).
11. **Family Card Balance Resolution (khi đọc):** Vì `Shinhan Supreme` là thẻ con (`parent_id` trỏ về `Shinhan Cashback 365` theo `docs/knowledge/15-account-profit-sharing.md`), khi xem số dư phải chạy `getAccountBalance()` query ngược lên thẻ cha + toàn bộ thẻ con để trừ chung vào `parent.credit_limit`.

#### Tại sao luồng cũ chậm và dễ lệch dữ liệu?
- **Triple Recalculation & N+1 Queries:** Riêng bước Cashback gọi `recalculateCycleCashback` 3 lần liên tiếp (~18 queries DB cho 1 giao dịch).
- **Fire-and-Forget Blindness:** `pg_net` bắn sang Edge Function và GAS hoàn toàn bất đồng bộ. Nếu GAS bị lock timeout 30s hoặc lỗi `ARRAYFORMULA #REF!`, DB vẫn báo `200 OK`, dẫn tới **DB có giao dịch nhưng Sheet của Tuấn bị thiếu dòng**.
- **Update Anomaly:** `UPDATE` qua REST không có trigger sync sheet (phải nhớ gọi `sync-full-sheet` bằng tay).
- **Chu kỳ kép dễ nhầm (`persisted_cycle_tag` vs `debt_cycle_tag`):** Nếu Agent không tra `billing_day` của thẻ Shinhan trước khi gọi API, `persisted_cycle_tag` sẽ bị gán sai tháng lịch thay vì kỳ sao kê thật.

---

### 1.2. Bảng So Sánh Hệ Thống Cũ vs. Hệ Thống Mới (Zero-Code / Agent-First)

| Tiêu chí | Hệ thống Cũ (Next.js + Supabase + GAS) | Hệ thống Mới (Zero-Code / Agent-First + MCP + Obsidian) |
| :--- | :--- | :--- |
| **Luồng xử lý 1 giao dịch** | 11 bước qua 5 tầng (Agent $\rightarrow$ Next API $\rightarrow$ Postgres $\rightarrow$ `pg_net` $\rightarrow$ Edge Fn $\rightarrow$ GAS). | **3 bước trực tiếp:** Agent đọc Rule `.md` $\rightarrow$ Gọi MCP Tool `append_ledger_txn` (SQLite/CSV + Sheet) $\rightarrow$ Deterministic View tự cập nhật. |
| **Tốc độ phản hồi (Latency)** | **3.5s – 12s** (Cold start Vercel/Edge Fn + 18 DB queries cashback + GAS `ensureSetup` & re-sort). | **< 1.5s** cho ghi nhận Ledger; sync Google Sheet trực tiếp qua Google Sheets MCP API (chỉ `spreadsheets.values.append`, ~300ms). |
| **Độ phức tạp bảo trì** | Rất cao: ~25,000+ LOC TypeScript, 30+ SQL migrations, React 19 RSC rules, `clasp push` GAS v25. | **Zero App Code:** Chỉ gồm ~30 file `.md` (Skills, Card Rules, Workflows) + 1 file schema SQLite/DuckDB + 3 blocks DataviewJS trong Obsidian. |
| **Cơ chế tính Balance & Debt** | Nửa lưu DB (`cashback_cycles`, `cashback_entries`), nửa tính runtime (`getAccountBalance`, `getPersonDebt`). Dễ lệch khi quên chạy `recalculate`. | **100% Deterministic Read-Time Views:** Ledger chỉ `APPEND`. Số dư thẻ, hạn mức Family Card, nợ Tuấn, và Remaining Cashback Cap được tính tự động qua SQL View / DataviewJS / Sheet Formulas. |
| **Quản lý 20 thẻ & Cashback Rules** | Phân mảnh trong 3 bảng DB (`accounts`, `cashback_rules`, `cashback_type_configs`). Sửa rule phải viết SQL migration. | Mỗi thẻ (hoặc Family thẻ) là **1 file Markdown có YAML Frontmatter chuẩn** trong `cards/*.md`. Sửa rule = sửa text trong Obsidian. |
| **Khả năng truy vết lỗi (Observability)** | Phải soi log ở 4 nơi: Vercel Logs, Supabase Postgres Logs, Edge Function Logs, tab `Flow Logs` trên Sheet. | **1 nơi duy nhất:** Mọi tool call của Agent đều trả kết quả đồng bộ (Synchronous MCP Response) + Git/JSONL Audit Log ngay trong Vault. |

---

### 1.3. Phân Tích Các Phụ Thuộc Của Hệ Thống Mới (New System Dependencies & Fallbacks)

Khi loại bỏ Next.js và Supabase, hệ thống mới chuyển sự phụ thuộc sang **6 thành phần cốt lõi** sau:

| Thành phần phụ thuộc | Vai trò trong kiến trúc mới | Rủi ro tiềm ẩn (Failure Modes) | Cơ chế Giảm thiểu & Fallback (Mitigation) |
| :--- | :--- | :--- | :--- |
| **1. LLM & Tool Calling Reliability** | Bóc tách ngôn ngữ tự nhiên ("30tr", "hôm qua", "-3%"), chọn đúng skill `.md`, truyền đúng tham số vào MCP. | Truyền sai đơn vị (`30000` thay vì `30000000`), quên tách `persisted_cycle_tag` và `debt_cycle_tag`, hoặc hallucinate tên thẻ. | **JSON Schema Validation ở tầng MCP / Script:** Không cho LLM ghi tự do vào file; bắt buộc đi qua 1 MCP Tool (hoặc CLI script nhẹ) kiểm tra enum `accounts`, `people`, ép số nguyên VND và tự tính `persisted_cycle_tag` từ `billing_day`. |
| **2. Context Window & Token Cost** | Đọc rules của 20 thẻ + danh mục MCC + lịch sử giao dịch trong kỳ. | Nếu nạp cả 20 file thẻ + hàng nghìn dòng giao dịch vào prompt sẽ tốn token và gây "lost-in-the-middle". | **Progressive Disclosure (2-Tier Index):** Agent chỉ đọc file `cards/_INDEX.md` (~80 dòng tóm tắt 20 thẻ) + truy vấn SQLite View `v_card_cycle_remaining_cap` (trả về đúng 20 dòng tổng hợp) thay vì đọc raw txns. |
| **3. MCP Servers (SQLite / Filesystem / Google Sheets)** | Giao thức kết nối Agent với dữ liệu local và Google Sheets của Tuấn. | MCP Server bị treo, hết hạn OAuth token của Google Workspace, hoặc lỗi mạng khi đẩy lên Google Sheets. | **Local-First Queue (`sync_status`):** Ghi vào Local SQLite/JSONL trước (`sync_status = 'pending'`). Nếu Google Sheets API lỗi, đánh dấu `failed` để cron/lần chạy sau retry idempotent theo `txn_id`. |
| **4. Google Workspace / Sheets API (thay thế GAS Webhook)** | Đồng bộ công nợ sang Sheet của từng người (Tuấn, Lâm, Chị Ánh...) và hiển thị QR/Summary. | Xung đột khi người dùng đang gõ cột `K (Recon)` trên Sheet cùng lúc Agent ghi đè. | Giữ nguyên công thức `ARRAYFORMULA` (`D1`, `I1`, `J1`) và Summary (`M1:O5`) trên Sheet; Agent chỉ gọi `values.append` / `values.update` theo ID ở cột `A` và thực hiện **Pull-first Recon** (đọc cột `K` về trước khi sync). |
| **5. Obsidian + DataviewJS Plugin** | Giao diện Dashboard local xem Balance 20 thẻ, Vol/Profit, và công nợ People. | DataviewJS chỉ chạy khi mở app Obsidian; nếu file CSV/MD quá lớn (>50,000 dòng) render sẽ chậm. | Lưu trữ theo năm/kỳ (`ledger/2026-11.jsonl` hoặc đọc trực tiếp từ `ledger.sqlite` qua bridge nhẹ), archive các kỳ đã đóng (`status = 'settled'`). |
| **6. GitHub Actions + Git Sync** | Chạy cron tự động đầu tháng (Subscriptions, Installments, tạo tab Sheet mới) & đồng bộ đa thiết bị. | Merge conflict khi vừa submit từ Telegram (trên GitHub/Cloud) vừa mở Obsidian trên Mac. | **Append-Only Monthly Sharding + Single Writer:** Mọi giao dịch từ Telegram/Web/CLI đều commit qua Git (hoặc ghi vào Google Sheets Master tab `Inbox` rồi pull về local), tránh sửa giữa file. |

---

## 2. Giải Quyết 3 Bài Toán Kiến Trúc Cốt Lõi (Phase 2)

### 2.1. Cơ Chế Tính Toán Balance & Chống Sai Lệch Số Liệu 100% (Data Integrity)

> [!CAUTION] Nguyên tắc Bất Biến (Zero-Hallucination Math Rule)
> **AI Agent bị CẤM TUYỆT ĐỐI việc tự nhẩm tính và ghi đè các con số tổng hợp** (`available_balance`, `net_debt`, `spent_amount`, `remaining_cashback_cap`).
> - **Việc của AI Agent:** Bóc tách ngữ nghĩa $\rightarrow$ Tra cứu `billing_day` / `mcc` $\rightarrow$ Ghi **1 bản ghi sự kiện bất biến (Immutable Event)** vào Sổ cái (`transactions` / `transaction_events`).
> - **Việc của Deterministic Engine:** Tự động tính toán lại toàn bộ số dư tại thời điểm đọc (Read-Time Computation).

#### Kiến trúc Phân Tách "Write-Append" vs. "Read-Compute"

1. **Tầng Ghi (Immutable Append-Only Ledger):**
   - Dùng **SQLite (`ledger.db`)** nằm ngay trong Obsidian Vault (hoặc đồng bộ song song ra `ledger/YYYY-MM.csv` để git diff rõ ràng).
   - Khi có thay đổi trạng thái (Cancel, Refund, Rollover, Recon), không xóa giao dịch gốc mà ghi vào `transaction_events` và cập nhật trường trạng thái (`cancelled_at`, `recon`, `debt_cycle_tag`) thông qua **1 MCP Tool xác định (`ledger_ tool`)**.
   - **Tự động hóa `persisted_cycle_tag` vs `debt_cycle_tag` ngay tại tầng Tool:**
     - `persisted_cycle_tag`: Hàm deterministic tính từ `occurred_at` và `account.billing_day` (nếu `day >= billing_day` $\rightarrow$ tháng kế tiếp; hỗ trợ `Move Cycle` khi ngân hàng hạch toán trễ).
     - `debt_cycle_tag`: Mặc định `occurred_at.slice(0, 7)` (hoặc kỳ nợ mục tiêu khi `subtype = 'repayment'` / `[Debt Rollover]`).

2. **Tầng Tính Toán Xác Định (Deterministic SQL Views & Sheet Formulas):**
   Toàn bộ các công thức phức tạp nhất của `money-gemini` được đóng gói thành **4 SQL Views trong SQLite** (Agent chỉ việc `SELECT * FROM v_...`, không bao giờ tính nhẩm):

   - **`v_account_available_balance` (Kế thừa `09-available-balance-convention.md` & `15-account-profit-sharing.md`):**
     - Gom nhóm theo `family_root_id = COALESCE(parent_id, id)` (xử lý hoàn hảo cặp `Shinhan Cashback 365` + `Shinhan Supreme`, `MSB` + `MSB Saving`).
     - Loại trừ `status != 'posted'`, `cancelled_at IS NOT NULL`, và **`not_calculate_balance = 1`** (các kỳ trả góp con sinh tự động để không bị trừ 2 lần vào hạn mức thẻ).
     - Công thức:
       $$\text{Available (Credit Card Family)} = \text{Parent Credit Limit} - \sum \text{Family Expense} + \sum \text{Family Income}$$
       $$\text{Available (Bank/Cash/Pocket)} = \sum \text{Initial Balance} + \sum \text{Income} - \sum \text{Expense}$$

   - **`v_person_cycle_debt` (Kế thừa `06-person-debt-formulas.md` & `17-people-debt-rollover.md`):**
     - Group theo `person_id` và `effective_debt_cycle = COALESCE(debt_cycle_tag, persisted_cycle_tag, substr(occurred_at, 1, 7))`.
     - Bao gồm cả các cặp giao dịch trên tài khoản ảo `SERVICE_PENDING` (`77777777-8888-8888-8888-777777777777`) mang tiền tố `[Debt Rollover]`.
     - Công thức:
       $$\text{Original} = \sum_{\text{expense, non-repay}} \text{amount}$$
       $$\text{Sum Back} = \sum_{\text{expense, non-repay}} \left(\text{ROUND}\left(\frac{\text{amount} \times \text{share\_percent}}{100}\right) + \text{share\_fixed}\right)$$
       $$\text{Final Price} = \text{Original} - \text{Sum Back}$$
       $$\text{Received} = \sum_{\text{subtype='repayment' OR type='income'}} \text{final\_price}$$
       $$\text{Net Debt} = \text{Final Price} - \text{Received}$$

   - **`v_card_cycle_cashback` (Kế thừa `02-cashback-engine.md`, `07-volprofit-cashback.md` & `cashback.pure.ts`):**
     - Chạy qua Window Function (`SUM(...) OVER (PARTITION BY account_id, persisted_cycle_tag ORDER BY occurred_at, id)`) hoặc script deterministic 50 dòng tích hợp trong MCP server để xử lý:
       - Loại trừ `EXCLUDED_NOTE_PATTERNS` (`create initial`, `rollover`, `fund batch`, `hoàn tiền`...) và `is_excluded` categories (`Bills & Utilities`).
       - Kiểm tra ngưỡng `min_spend` của kỳ (vd Shinhan 365: 3,000,000đ) và `tier_thresholds` (rate thấp vs rate cao).
       - Áp dụng **Sub-cap theo danh mục (`sub_caps`)** lồng trong **Global Cap (`max_budget` / `global_cap`)** của kỳ.
       - Tính chính xác `Remaining Cap = max_budget - cumulative_estimated_cashback` và `Vol/Profit = Est. CB - Shared`.

---

### 2.2. Kiến Trúc Repo "Zero-Code / Markdown-Only" & Quản Lý 20 Thẻ Bằng `.md`

#### Đánh giá tính khả thi của "Pure Markdown" vs "Markdown + Thin Deterministic MCP"
- **100% Markdown thuần (không có SQLite/Script, chỉ dùng LLM đọc `.md` và tính nhẩm):** **KHÔNG KHẢ THI** với quy mô 20 thẻ tín dụng (có Tiered Thresholds, Sub-caps, Family shared limit, Rollover nợ, Split bill). LLM sẽ tính sai luỹ kế (`cumulativeCashback`) ngay khi một kỳ có trên 15 giao dịch.
- **Zero-App-Code (95% Markdown Knowledge/Skills/Workflows + 5% Deterministic SQLite/MCP Engine):** **KHẢ THI 100% VÀ TỐI ƯU NHẤT**. Bạn xóa bỏ hoàn toàn Next.js, React UI, Supabase Cloud, Edge Functions; chỉ giữ lại một kho Obsidian Markdown và 1 local SQLite database được truy vấn qua MCP.

#### Thiết kế cấu trúc file `.md` cho 20 Thẻ & Rule Cashback (Tiết kiệm 90% Token)

Thay vì nhét toàn bộ 20 thẻ vào 1 file khổng lồ hay bắt Agent đọc 20 file mỗi lần chat, ta dùng kiến trúc **2 tầng (Two-Tier Progressive Disclosure)**:

1. **Tầng 1 — `cards/_INDEX.md` (Bảng định tuyến siêu gọn ~60 dòng, luôn nằm trong Context):**
   Chứa bảng tóm tắt 20 thẻ theo nhóm ngành chính (Ăn uống, Siêu thị, Online, Bảo hiểm, Điện/Nước, All-spend) để Agent lọc ra **Top 2-3 thẻ ứng viên** chỉ trong 1 bước.
2. **Tầng 2 — `cards/<bank>-<card-slug>.md` (File chi tiết từng thẻ với YAML Frontmatter chuẩn hóa):**
   Agent chỉ đọc file chi tiết của 2-3 thẻ ứng viên hoặc dùng công cụ parse YAML trực tiếp.

**Ví dụ mẫu file `cards/shinhan-supreme.md` & `cards/jcb-ultimate.md`:**

```markdown
---
account_id: "435a79c3-7476-4789-acbc-284cbfd4e55b"
name: "Shinhan Supreme"
type: "credit_card"
family_parent_id: "e0000000-0000-0000-0000-000000000102" # Chung hạn mức với Shinhan Cashback 365
shared_credit_limit: 100000000
billing_day: 20
payment_due_day: 10
engine_type: "tiered" # standard | tiered
min_cycle_spend: 3000000
min_txn_amount: 0
global_cap: 400000
base_rate: 0.003
excluded_categories: ["bills", "transfer", "system"]
excluded_mccs: ["4900", "6011", "6012"]
tiers:
  - min_spend: 3000000
    cap: 400000
    rates:
      food_drink: 0.10
      supermarket: 0.10
  - min_spend: 15000000
    cap: 800000
    rates:
      food_drink: 0.12
      supermarket: 0.12
---
# Shinhan Supreme (Child of Shinhan Cashback 365)

## Ghi chú vận hành & Edge Cases
- Dùng chung hạn mức tín dụng 100tr với thẻ mẹ `[[shinhan-cashback-365]]`.
- Kỳ sao kê chốt ngày **20 hàng tháng** (`day >= 20` tính sang `persisted_cycle_tag` tháng sau).
- Không tính hoàn tiền và không tính vào `min_cycle_spend` cho các giao dịch Thanh toán hóa đơn (Điện/Nước - MCC 4900) hoặc trả góp (`not_calculate_balance = true`).
```

#### Thiết kế Luồng Tư Vấn Thẻ Real-Time (*"Mai đi ăn Manwah thẻ gì?"*)

1. **Bước 1 — Tra cứu MCC Local (`reference/mcc-merchant-map.md`):**
   - Agent grep nhanh từ khóa `"Manwah"` hoặc `"Golden Gate"` trong file `reference/mcc-merchant-map.md` $\rightarrow$ Xác định `MCC: 5812 (Eating Places & Restaurants)` $\rightarrow$ `category_code: food_drink`.
2. **Bước 2 — Lọc thẻ ứng viên từ `cards/_INDEX.md`:**
   - Agent thấy nhóm `food_drink` có các thẻ hoàn cao: `JCB Ultimate` (10%-20% ăn uống cuối tuần/trong tuần), `Shinhan Supreme` (10%-12%), `VPBank` (5% cuối tuần), `MBB` (1.5%).
3. **Bước 3 — Kiểm tra Hạn mức Cashback & Min Spend thực tế trong kỳ (`v_card_cycle_cashback`):**
   - Agent gọi MCP query `SELECT account_name, cycle_tag, spent_amount, min_spend, remaining_cap, current_tier_rate FROM v_card_cycle_cashback WHERE category_code = 'food_drink'`.
   - Kết quả deterministic trả về:
     - `JCB Ultimate` (kỳ `2026-12`): Đã đạt min spend, `remaining_cap = 240,000đ` (trên cap 300,000đ), rate 10%.
     - `Shinhan Supreme` (kỳ `2026-11`): `remaining_cap = 45,000đ` (sắp kịch trần).
4. **Bước 4 — Trả lời tư vấn thông minh:**
   - *"Ngày mai (Chủ Nhật 15/11) đi ăn Manwah (MCC 5812 - Ăn uống), dùng thẻ **JCB Ultimate** tối ưu nhất: được hoàn **10%**, hạn mức hoàn tiền kỳ 2026-12 còn trống **240,000đ** (tương đương quẹt tối đa 2.4tr vẫn full 10%). Nếu hóa đơn trên 2.4tr, phần dư có thể quẹt thêm qua **VPBank** (hoàn 5% cuối tuần, còn trống 200k)."*

---

### 2.3. Lưu Trữ Dữ Liệu (Storage), Submit Mọi Nơi & Tự Động Hóa Hàng Tháng

#### Bảng Đánh Giá 3 Phương Án Storage & Tính Toán Balance

| Tiêu chí | Phương án A: Google Sheets làm DB Chính (Pure Cloud Sheet) | Phương án B: Obsidian Markdown / CSV thuần làm DB Chính | Phương án C (KHUYẾN NGHỊ): Hybrid Local-First SQLite + Obsidian + Google Sheets Sync |
| :--- | :--- | :--- | :--- |
| **1. Submit từ mọi nơi** (Điện thoại, Telegram, Web, CLI) | ✅ **Rất dễ:** Mọi nơi gọi Google Sheets API / Webhook. | ❌ **Khó:** Điện thoại/Telegram không thể ghi trực tiếp vào ổ cứng Mac khi máy tắt. | ✅ **Hoàn hảo:** Trên máy dùng MCP ghi thẳng SQLite + Sheet; trên Điện thoại/Telegram gửi vào **Google Sheet tab `Inbox`** (hoặc GitHub Action dispatch) $\rightarrow$ tự động merge về SQLite. |
| **2. Chống lệch Balance & Debt** | ⚠️ **Trung bình:** Công thức Sheet dễ bị `#REF!` khi xóa/sort dòng (như bug `ensureSetup` xóa mất cột `P2:P5` ở GAS v23). | ⚠️ **Rủi ro cao nếu thiếu SQL:** DataviewJS tính được nhưng Agent CLI bên ngoài Obsidian không đọc được kết quả của DataviewJS! | ✅ **Tuyệt đối (100% Deterministic):** SQLite Views (`v_account_available_balance`, `v_card_cycle_cashback`, `v_person_cycle_debt`) dùng chung cho cả Agent CLI, MCP lẫn Obsidian Dashboard. |
| **3. Quản lý 20 thẻ & Cashback phức tạp** (Tiered, Sub-caps, Family limit, Split-bill) | ❌ **Rất khó:** Viết công thức Google Sheets cho 20 thẻ khác `billing_day`, tiered rate và family limit là cơn ác mộng bảo trì. | ⚠️ **Trung bình:** Phải viết lại toàn bộ logic `cashback.pure.ts` vào từng block DataviewJS. | ✅ **Tối ưu nhất:** Rules nằm ở `cards/*.md`; MCP Server đọc YAML + chạy hàm pure tính toán chính xác 100% trên SQLite. |
| **4. Sync Sheet riêng từng người nợ** (Tuấn, Lâm, Chị Ánh...) | ✅ Sẵn trên Google Sheets (nhưng phải dùng `IMPORTRANGE` dễ lộ dữ liệu hoặc chậm). | ❌ Phải chạy script thủ công trên máy local mới đẩy lên Sheet của Tuấn được. | ✅ **2-Way Sync tức thì:** MCP Tool ghi SQLite xong gọi thẳng Google Sheets API cập nhật tab `YYYY-MM` của Tuấn, hỗ trợ luôn **Pull-first Recon cột K**. |
| **5. Tốc độ & Offline Access** | ❌ Phụ thuộc mạng 100%, latency 2–5s/lệnh. | ✅ Nhanh (<50ms), hoạt động offline 100%. | ✅ **Siêu nhanh (<100ms local)** + vẫn có bản sao real-time trên Google Sheets cho người nợ xem mọi lúc. |

> [!TIP] Kết luận Kiến trúc Lưu trữ
> Chọn **Phương án C (Hybrid Local-First SQLite + Obsidian Markdown Rules + Google Sheets People Sync)**:
> - **`cards/*.md`, `people/*.md`, `subscriptions/*.md`, `skills/*.md`:** Lưu dưới dạng Markdown thuần trong Obsidian Vault (Git-backed).
> - **`ledger/money.sqlite` (+ bản dump tự động `ledger/YYYY-MM.csv`):** Lưu toàn bộ giao dịch (`transactions`, `transaction_events`) và các SQL Views tính toán.
> - **Google Sheets của từng Person (Tuấn, Lâm...):** Đóng vai trò **Client View & 2-Way Recon Portal** (giữ nguyên layout cột `A..Q`, `ARRAYFORMULA` ở `D1, I1, J1`, Summary `M1:O5` và QR ở `M7:O18`).
> - **Mobile / Telegram Submit khi không mở Mac:** Bot Telegram hoặc iOS Shortcut đẩy thẳng dòng giao dịch vào tab `Inbox` trên Google Sheet cá nhân (hoặc gọi GitHub Actions `workflow_dispatch`) $\rightarrow$ GitHub Action / MCP tự động pull vào `money.sqlite` và sync sang Sheet của Tuấn!

#### Tự Động Hóa Định Kỳ (Zero-Touch Monthly Automation)
Không cần `pg_cron` hay Supabase Edge Functions, toàn bộ luồng định kỳ được chuyển sang **GitHub Actions Cron (`.github/workflows/monthly-ledger-cron.yml`)** chạy ngày 01 hàng tháng (hoặc mỗi 6h):
1. **Tự động sinh Subscriptions (`subscriptions/*.md`):**
   - Quét các file/dòng cấu hình trong `config/subscriptions.md` (Youtube 175,456đ/slot, iCloud 258,900đ/slot).
   - Kiểm tra điều kiện `is_active == true`, `next_due <= today` và `(prepaid_until == null || prepaid_until < today)` (kế thừa chính xác `22-subscriptions-prepaid-flow.md`).
   - Tự động append giao dịch với format chuẩn `Youtube 2026-11 [175,456/6] slot 1`, tăng `next_due` lên 1 tháng.
2. **Tự động sinh Installments (`config/installments.md`):**
   - Kế thừa `14-auto-installment-gen.md`: lấy các kỳ trả góp có `cycle_tag == current_month`, sinh giao dịch ngày `YYYY-MM-01` với cờ `not_calculate_balance = true` (để chỉ tính vào công nợ người vay/sao kê tháng mà không trừ đúp hạn mức thẻ).
3. **Tự động khởi tạo Tab Google Sheet tháng mới (`YYYY-MM`):**
   - Ngay khi có giao dịch đầu tiên của kỳ `YYYY-MM` (hoặc vào ngày 01 đầu tháng), MCP Tool / GitHub Action kiểm tra Google Sheet của từng Person: nếu chưa có tab `YYYY-MM`, tự động nhân bản từ tab `_TEMPLATE` (đã cài sẵn header `A1:K1`, `ARRAYFORMULA` ở `D1, I1, J1`, Summary `M1:O5`, Bank Info `M6`, QR `M7:O18`, ẩn cột `A, P, Q`) $\rightarrow$ Không bao giờ phải tạo tab bằng tay hay chạy lại `ensureSetup()` nặng nề!

---

## 3. Sơ Đồ Kiến Trúc & Luồng Xử Lý (Phase 3)

### 3.1. Sơ Đồ Tuần Tự 1: Luồng Submit Giao Dịch Phức Tạp
*Câu lệnh: `"Submit txn cho Tuấn: 'Cọc fpt' 30tr thẻ shinhan supreme hôm qua"`*

```mermaid
sequenceDiagram
    autonumber
    actor User as User (Chat / Telegram / CLI)
    participant Agent as AI Agent (Antigravity / Claude)
    participant Skills as Markdown Knowledge (.md)<br/>skills/ & cards/ & people/
    participant MCP as Finance Ledger MCP<br/>(Deterministic Engine)
    participant DB as Local SQLite Ledger<br/>(transactions + Views)
    participant GSheet as Google Sheets API<br/>(Sheet của Tuấn)

    User->>Agent: "Submit txn cho Tuấn: 'Cọc fpt' 30tr<br/>thẻ shinhan supreme hôm qua"
    
    rect rgb(240, 248, 255)
    Note over Agent,Skills: Bước 1: Semantic Parsing & Context Lookup (.md)
    Agent->>Skills: Đọc skills/submit-transaction/SKILL.md
    Agent->>Skills: Đọc cards/shinhan-supreme.md & people/tuan.md
    Skills-->>Agent: account_id="435a...", billing_day=20, parent="Shinhan 365"<br/>person_id="3189...", sheet_id="1kB4Fyie..."
    end

    rect rgb(245, 255, 245)
    Note over Agent,DB: Bước 2: Deterministic Validation & Append-Only Write
    Agent->>MCP: call_tool("record_transaction", {<br/>amount: 30000000, type: "expense",<br/>account: "Shinhan Supreme", person: "Tuấn",<br/>occurred_at: "2026-11-13", notes: "Cọc fpt"})
    Note right of MCP: Deterministic Logic:<br/>1. Validate VND integer (30,000,000)<br/>2. occurred_at=13/11 < billing_day(20)<br/>   => persisted_cycle_tag = "2026-11"<br/>3. debt_cycle_tag = "2026-11"<br/>4. final_price = 30,000,000
    MCP->>DB: INSERT INTO transactions (...)
    MCP->>DB: SELECT * FROM v_account_available_balance WHERE id='435a...'
    MCP->>DB: SELECT * FROM v_card_cycle_cashback WHERE id='435a...' AND cycle='2026-11'
    MCP->>DB: SELECT * FROM v_person_cycle_debt WHERE person='Tuấn' AND cycle='2026-11'
    DB-->>MCP: { family_available: 62500000, est_cashback: 90000,<br/>remaining_cap: 310000, tuan_net_debt: 45200000 }
    end

    rect rgb(255, 248, 240)
    Note over MCP,GSheet: Bước 3: Direct Google Sheets Sync (Không qua Edge Fn)
    MCP->>GSheet: Kiểm tra tab "2026-11" (clone từ _TEMPLATE nếu chưa có)
    MCP->>GSheet: Append/Upsert Row [id, "Out", "13-11", "", "Cọc fpt", 30000000, ...]<br/>& Sort theo Date (C) + SortKey (Q)
    GSheet-->>MCP: 200 OK (Formula O5 Remains & QR tự động cập nhật)
    end

    MCP-->>Agent: Kết quả giao dịch + Số dư Deterministic mới nhất
    Agent-->>User: ✅ Đã ghi nhận: Cọc fpt 30,000,000đ (Shinhan Supreme -> Tuấn)<br/>• Kỳ thẻ & Kỳ nợ: 2026-11 | Đã sync Sheet Tuấn<br/>• Hạn mức khả dụng (Family Shinhan): 62,500,000đ<br/>• Dư nợ Tuấn kỳ 2026-11: 45,200,000đ
```

---

### 3.2. Sơ Đồ Tuần Tự 2: Luồng Hỏi Đáp Tối Ưu Thẻ Real-Time
*Câu lệnh: `"Mai đi ăn Manwah thẻ gì?"`*

```mermaid
sequenceDiagram
    autonumber
    actor User as User
    participant Agent as AI Agent
    participant MCC as reference/mcc-merchant-map.md
    participant Index as cards/_INDEX.md & cards/*.md
    participant MCP as Finance Ledger MCP
    participant DB as SQLite Views<br/>(v_card_cycle_cashback & v_account_available_balance)

    User->>Agent: "Mai đi ăn Manwah thẻ gì?"
    
    rect rgb(240, 248, 255)
    Note over Agent,MCC: Bước 1: Tra cứu MCC & Nhóm ngành
    Agent->>MCC: Grep "Manwah" / "Golden Gate"
    MCC-->>Agent: Merchant: Manwah Taiwanese Hotpot<br/>MCC: 5812 | Category: food_drink (Ăn uống)
    end

    rect rgb(255, 250, 240)
    Note over Agent,Index: Bước 2: Quét nhanh Index 20 thẻ & Đọc Rule ứng viên
    Agent->>Index: Đọc cards/_INDEX.md (Lọc category = food_drink & day = Chủ Nhật)
    Index-->>Agent: Top Candidates:<br/>1. jcb-ultimate.md (10%-20% Dining)<br/>2. shinhan-supreme.md (10%-12% Dining/Supermarket)<br/>3. vpbank-stepup.md (5% Weekend)<br/>4. mbb-jcb.md (1.5% Food)
    Agent->>Index: Đọc chi tiết YAML của 4 thẻ ứng viên
    end

    rect rgb(245, 255, 245)
    Note over Agent,DB: Bước 3: Kiểm tra Remaining Cap & Min Spend thực tế trong kỳ
    Agent->>MCP: call_tool("check_cards_for_spend", {<br/>category: "food_drink", mcc: "5812", date: "2026-11-15"})
    MCP->>DB: Query v_card_cycle_cashback + v_account_available_balance<br/>cho 4 thẻ ứng viên tại kỳ sao kê hiện hành
    DB-->>MCP: 1. JCB Ultimate (cycle 2026-12): Rate 10%, Rem Cap: 240k, Avail: 85tr<br/>2. Shinhan Supreme (cycle 2026-11): Rate 10%, Rem Cap: 45k (sắp hết cap)<br/>3. VPBank (cycle 2026-11): Rate 5% (Chủ Nhật), Rem Cap: 200k
    MCP-->>Agent: Bảng xếp hạng thẻ theo Net Cashback thực nhận
    end

    Agent-->>User: 💡 Gợi ý quẹt tại Manwah (MCC 5812 - Ăn uống, Chủ Nhật 15/11):<br/>🥇 1. **JCB Ultimate**: Hoàn **10%** — Còn trống **240,000đ** hạn mức hoàn (quẹt tối đa 2.4tr).<br/>🥈 2. **VPBank**: Hoàn **5%** cuối tuần — Còn trống **200,000đ** hạn mức (dùng nếu bill > 2.4tr).<br/>⚠️ **Shinhan Supreme**: Dù hoàn 10% nhưng kỳ 2026-11 chỉ còn trống **45,000đ** cap.
```

---

### 3.3. Sơ Đồ Tư Duy (Mindmap): Cấu Trúc Thư Mục & Kiến Trúc Repo Mới

```mermaid
mindmap
  root((money-gemini<br/>Zero-Code Vault))
    AGENTS.md & CLAUDE.md
      Quy tắc bất biến (Zero-Hallucination Math)
      Bảng định tuyến Skills & Workflows
      Quy ước Cycle kép (persisted vs debt)
    cards/ (20 Files Thẻ .md)
      _INDEX.md (Bảng routing nhanh 20 thẻ)
      shinhan-cashback-365.md (Parent)
      shinhan-supreme.md (Child - Tiered)
      jcb-ultimate.md
      acb-platinum-mom.md
      vib-super-card.md
      bidv-cashback.md
    people/ (Hồ sơ & Config Sheet .md)
      _INDEX.md
      tuan.md (sheet_id, qr_config, bank_info)
      lam.md
      ashley-chi-anh.md
      kannie-ngoc.md
    config/ (Dữ liệu cấu hình tĩnh .md)
      subscriptions.md (Youtube, iCloud, prepaid_until)
      installments.md (Các khoản trả góp đang chạy)
      bank-mappings.md (Mã ngân hàng & Batch template)
      mcc-merchant-map.md (Từ điển MCC & Chuỗi cửa hàng)
    skills/ (Kỹ năng cho AI Agent)
      submit-transaction/SKILL.md
      optimize-card-advisor/SKILL.md
      reconcile-statement/SKILL.md
      debt-rollover-and-repay/SKILL.md
      batch-transfer-export/SKILL.md
    ledger/ (Deterministic Data Layer)
      money.sqlite (Source of Truth: txns + events + Views)
      snapshots/2026-11.csv (Git-friendly backup)
      reconcile/active/ (File sao kê .md đối soát)
    dashboards/ (Obsidian DataviewJS UI)
      00-Command-Center.md (Tổng quan tài sản & Nợ)
      01-Cards-Cashback-Cap.md (6 KPI Cards & Vol/Profit)
      02-People-Debt-Matrix.md (Theo dõi nợ & Rollover)
    mcp-ledger-server/ (Thin Deterministic Engine ~300 LOC)
      record_transaction & cancel_or_refund
      rollover_person_debt
      check_cards_for_spend
      sync_person_google_sheet (2-way Recon K)
    .github/workflows/ (Zero-Touch Automation)
      monthly-subscriptions-cron.yml (Ngày 01 hàng tháng)
      mobile-inbox-sync.yml (Pull từ Sheet Inbox về Vault)
```

---

## 4. Lộ Trình Chuyển Đổi Thực Thi (Step-by-Step Migration Plan)

Để chuyển đổi từ repo `money-gemini` hiện tại sang kiến trúc mới **an toàn 100%, không mất bất kỳ giao dịch hay công thức tài chính nào**, lộ trình gồm **5 Giai đoạn (Phases)**:

### Phase M1: Đóng Băng & Trích Xuất Tri Thức sang Markdown (`cards/`, `people/`, `config/`)
1. **Export dữ liệu cấu hình từ Supabase ra Markdown có YAML Frontmatter:**
   - Chạy 1 script trích xuất 1 lần từ các bảng `accounts`, `cashback_rules`, `cashback_type_configs` $\rightarrow$ sinh ra 20 file trong `cards/*.md` và bảng tổng hợp `cards/_INDEX.md`.
   - Kiểm tra kỹ quan hệ cha-con (`parent_id`): `Shinhan Cashback 365` $\leftrightarrow$ `Shinhan Supreme`, `MSB` $\leftrightarrow$ `MSB Saving`, `Shinhan` $\leftrightarrow$ `Shinhan Saving`, cùng các tài khoản hệ thống (`BATCH_CLEARING`, `SERVICE_PENDING`).
   - Trích xuất bảng `people` + `deploy_configs` $\rightarrow$ `people/*.md` (lưu giữ nguyên `sheet_id`, `sheet_bank_info`, `sheet_full_img` QR).
   - Trích xuất `services` + `subscriptions` $\rightarrow$ `config/subscriptions.md` (giữ nguyên `prepaid_until` và `next_due`).
   - Xây dựng `config/mcc-merchant-map.md` từ bảng `shops`, `categories`, `category_keywords` kết hợp danh mục MCC chuẩn tại Việt Nam (Golden Gate, Highlands, Shopee, TikTok, Grab, EVN, Bảo hiểm...).

### Phase M2: Khởi Tạo Sổ Cái Local-First (`ledger/money.sqlite`) & Deterministic SQL Views
1. **Di trú bảng `transactions` và `transaction_events` về `ledger/money.sqlite`:**
   - Giữ nguyên 100% UUID của các giao dịch cũ để **cột A (`ID`) trên Google Sheets của Tuấn, Lâm... khớp tuyệt đối**, không gây nhân đôi dòng khi sync.
   - Giữ nguyên các cột nghiệp vụ quan trọng: `persisted_cycle_tag`, `debt_cycle_tag`, `cashback_share_percent`, `cashback_share_fixed`, `final_price`, `split_group_key`, `display_notes`, `recon`, `not_calculate_balance`, `cancelled_at`.
2. **Tạo 4 Deterministic SQL Views trong SQLite:**
   - `v_account_available_balance` (tính Available theo công thức Credit Card / Family / Bank).
   - `v_person_cycle_debt` (tính `Original`, `Sum Back`, `Final Price`, `Received`, `Net Debt`).
   - `v_card_cycle_cashback` (tính `spent_amount`, `min_spend_met`, `est_cashback`, `remaining_cap`, `vol_profit`).
   - `v_reconcile_candidates` (hỗ trợ đối soát sao kê ngân hàng $\pm 3$ ngày + gom nhóm `split_group_key`).
3. **Kiểm thử đối chiếu (Parity Check):**
   - Chạy câu lệnh so sánh kết quả của 4 SQL Views mới với kết quả trả về từ `financial.service.ts` và `cashback.pure.ts` trên dữ liệu thật của kỳ `2026-08` đến `2026-11`. Chỉ chuyển bước khi sai số bằng `0 VND`.

### Phase M3: Xây Dựng Thin MCP Server (`mcp-ledger`) & Thay Thế GAS Webhook Phức Tạp
1. **Đóng gói logic xác định vào 1 Local MCP Server gọn nhẹ (~300 dòng TypeScript/Python):**
   - Tái sử dụng trực tiếp hàm thuần `computeEstimatedCashbackForCycle` từ `src/lib/services/cashback.pure.ts` và `normalizeAgentSubmitTxnPayload` từ `src/domain/agent-submit.ts` (đây là 2 file pure code giá trị nhất của repo hiện tại, đã có unit test đầy đủ).
   - Cung cấp 5 MCP Tools cho Agent:
     1. `record_transaction`: Validate, tự tính `persisted_cycle_tag` theo `billing_day`, ghi SQLite + đẩy lên Google Sheet.
     2. `mutate_transaction_state`: Xử lý Cancel, Refund (`waiting_refund` $\rightarrow$ `refunded`), Move Cycle, và ghi `transaction_events` nguyên tử (atomic).
     3. `rollover_person_debt`: Tạo cặp giao dịch `[Debt Rollover]` trên `SERVICE_PENDING` và sync cả 2 kỳ trên Sheet.
     4. `check_cards_for_spend`: Nhận tên quán / MCC / số tiền dự kiến $\rightarrow$ trả về bảng xếp hạng thẻ tối ưu kèm `remaining_cap`.
     5. `sync_person_sheet`: Thực hiện **Pull-first Recon cột K** từ Google Sheet về SQLite, sau đó đẩy dữ liệu chuẩn lên tab `YYYY-MM` (tự clone từ tab `_TEMPLATE` nếu sang tháng mới).

### Phase M4: Thiết Lập Obsidian Dashboards (DataviewJS) & Mobile/Telegram Inbox
1. **Tạo 3 trang Dashboard trong `dashboards/` để mở bằng Obsidian:**
   - `00-Command-Center.md`: Hiển thị tổng số dư khả dụng của các tài khoản ngân hàng & hạn mức còn lại của 20 thẻ tín dụng.
   - `01-Cards-Cashback-Cap.md`: Hiển thị thanh tiến trình `Min Spend` và `Remaining Cashback Cap` của từng thẻ trong kỳ sao kê hiện tại.
   - `02-People-Debt-Matrix.md`: Bảng tổng hợp công nợ của Tuấn, Lâm, Chị Ánh, Kannie theo từng `debt_cycle_tag` kèm link mở nhanh Google Sheet.
2. **Thiết lập Cổng Submit Di Động (Mobile / Telegram) + GitHub Actions:**
   - Tạo `.github/workflows/monthly-ledger-cron.yml` để chạy tự động Subscriptions + Installments + tạo tab Sheet tháng mới vào 00:05 ngày 01 hàng tháng.
   - Cấu hình Telegram Bot / iOS Shortcut ghi vào tab `Inbox` (hoặc gọi API Agent) để submit giao dịch khi đang ở ngoài đường.

### Phase M5: Dọn Dẹp & Tinh Gọn Repo (Decommission Next.js & Supabase Cloud)
1. **Archive toàn bộ code Web Full-stack cũ theo đúng Invariant Rule #14:**
   - Di chuyển `src/app/`, `src/components/`, `supabase/functions/`, `.e2e/` vào nhánh lưu trữ `archive/nextjs-supabase-v1` (hoặc `.archive/`).
   - Tắt Supabase Cloud project (sau khi đã backup toàn bộ `.sql` và `.sqlite` về local + Git private repo) để tiết kiệm chi phí và loại bỏ hoàn toàn độ trễ mạng / lỗi `pg_net` rơi rớt.
2. **Cập nhật `AGENTS.md` và `README.md` mới:**
   - Biến repo `money-gemini` thành một **Agent-First Financial Vault** thuần khiết: mở bằng Obsidian để xem Dashboard & sửa Rule `.md`, mở bằng Antigravity / Claude CLI / Telegram để giao tiếp và vận hành toàn bộ sổ cái.

---

## 5. Giải Pháp Thay Thế Supabase Free Tier (DB + TablePro + Obsidian DataviewJS)

Khi hết slot tạo project trên **Supabase Free Tier** (giới hạn 2 active projects và bị pause sau 7 ngày không hoạt động), dưới đây là **4 phương án miễn phí tốt nhất** đáp ứng trọn vẹn: **Tính toán Balance chuẩn xác (SQL Views) + Xem/Sửa dạng bảng trên [TablePro](https://tablepro.app) + Fetch trực tiếp vào Obsidian qua DataviewJS + Hỗ trợ MCP Agent**.

### 5.1. Bảng So Sánh Các Dịch Vụ Thay Thế Supabase (100% Free)

| Giải pháp | Giới hạn Free Tier | Mở bằng TablePro (`tablepro.app`) | Fetch vào Obsidian (DataviewJS) | Tính Balance / Cashback | Khi nào nên chọn? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Local-All (`SQLite` / `DuckDB` trong Vault + Git/iCloud)** | **Vô hạn (100% Free)** — Lưu ngay tại `ledger/money.sqlite` trong repo/Vault. | ✅ **Tốt nhất:** Mở trực tiếp file `.sqlite` local trên Mac, tốc độ 0ms, sửa cell như Excel. | ✅ **Siêu nhanh (~2ms):** Dùng `child_process.execSync('sqlite3 -json ...')` có sẵn trên macOS. | ✅ **SQL Views** (`v_account_available_balance`, `v_person_cycle_debt`). | Khi bạn làm việc chính trên Mac, muốn đơn giản tuyệt đối, không bao giờ lo sập mạng hay hết quota. |
| **2. Turso.tech (Cloud libSQL / Distributed SQLite)** | **100+ DBs miễn phí**, 5GB–9GB storage, 500M rows read/tháng, **không bao giờ sleep/pause**. | ✅ Mở file replica `.sqlite` local bằng TablePro, tự động sync 2 chiều lên Turso Cloud. | ✅ Đọc file `.sqlite` local **HOẶC** gọi `fetch()` thẳng tới Turso HTTP API (chạy được cả trên Obsidian Mobile!). | ✅ **SQLite Views** + Embedded Replica. | **Tốt nhất cho Hybrid (Local + Mobile/Telegram):** Vừa có file `.sqlite` trên Mac cho TablePro, vừa có Cloud HTTP API cho điện thoại. |
| **3. Neon.tech (Serverless Postgres)** | **10–20 Projects miễn phí**, 0.5GB/project, tự wake-up sau ~300ms (không bị khóa sau 7 ngày như Supabase). | ✅ Kết nối trực tiếp qua Postgres URL (`postgresql://...`) trên TablePro. | ✅ Gọi thẳng **Neon HTTP SQL API** (`fetch("https://<host>/sql")`) trong DataviewJS mà không cần cài thư viện. | ✅ **Giữ nguyên 100% Postgres Migrations & Views** hiện có của `money-gemini`. | Khi muốn bê nguyên toàn bộ schema Postgres (`supabase/migrations/`) sang nhà mới trong 5 phút mà không cần sửa SQL. |
| **4. Cloudflare D1 (Serverless SQLite) + Workers** | **Hàng chục DBs**, 5M reads/ngày, 100k writes/ngày miễn phí vĩnh viễn, 0ms cold start. | ⚠️ Phải qua HTTP proxy / D1 Console (không mở trực tiếp mượt như file local hay Neon). | ✅ Gọi `fetch()` tới Cloudflare Worker endpoint. | ✅ SQLite Views + gắn thẳng Telegram Bot webhook miễn phí trên Worker. | Khi muốn làm Bot Telegram serverless 100% miễn phí trên hạ tầng Cloudflare. |

---

### 5.2. Nếu chọn "Local-All" thì File DB lưu ở đâu và Backup thế nào?

Nếu bạn chọn hướng **Local-All (hoặc Local-First với Turso Replica)**:
1. **Nơi lưu trữ vật lý:**
   - Toàn bộ Database chỉ là **1 file duy nhất**: `/Users/rei/Github/money-gemini/ledger/money.sqlite` (dung lượng cho 10 năm giao dịch cá nhân chỉ khoảng **5MB – 15MB**).
2. **Cách xem & chỉnh sửa dạng bảng (Table GUI):**
   - Mở **[TablePro](https://tablepro.app)** trên macOS $\rightarrow$ Chọn `Open SQLite File` $\rightarrow$ Trỏ tới `/Users/rei/Github/money-gemini/ledger/money.sqlite`.
   - Trong TablePro, bạn vừa thấy các bảng gốc (`transactions`, `accounts`, `people`, `cashback_rules`), vừa click xem được ngay các **SQL Views tính sẵn số dư** (`v_account_available_balance`, `v_person_cycle_debt`, `v_card_cycle_cashback`) dưới dạng bảng trực quan.
3. **Lưu/Backup đi đâu để không bao giờ mất dữ liệu & vẫn dùng được đa thiết bị?**
   - **Tầng 1 — Git Text Dump tự động (`ledger/dump.sql` & `ledger/transactions.csv`):** Mỗi khi MCP Agent ghi giao dịch mới vào `money.sqlite`, một hook 3 dòng lệnh tự động xuất ra file `ledger/transactions.csv`. Khi `git push` lên GitHub Private Repo, bạn xem được lịch sử thay đổi (diff) từng giao dịch và không sợ hỏng file binary.
   - **Tầng 2 — Đồng bộ đám mây tự động:** Đặt thư mục Vault/Repo trong **iCloud Drive / Google Drive / Syncthing**, hoặc gắn **Turso Remote Sync** (miễn phí) để đẩy bản sao lên cloud.
   - **Tầng 3 — Google Sheets của từng người nợ (Tuấn, Lâm...):** Vẫn được cập nhật tức thì qua Google Sheets API mỗi khi ghi giao dịch.

---

### 5.3. Code Mẫu: Fetch Dữ Liệu Từ DB Về Obsidian Bằng DataviewJS

#### Cách 1: DataviewJS đọc trực tiếp từ Local `money.sqlite` (0ms, không cần Internet, dùng chung file với TablePro)
Chỉ cần dán đoạn code này vào bất kỳ file `.md` nào trong Obsidian:

````markdown
```dataviewjs
const { execSync } = require("child_process");
const dbPath = "/Users/rei/Github/money-gemini/ledger/money.sqlite";

// Query trực tiếp SQL View tính sẵn Available Balance (đã xử lý Family Card & Installment)
const sql = `
  SELECT account_name, type, credit_limit, available_balance, cycle_spent, remaining_cb_cap
  FROM v_account_available_balance
  ORDER BY available_balance DESC;
`;

const raw = execSync(`sqlite3 -json "${dbPath}" "${sql}"`, { encoding: "utf-8" });
const rows = JSON.parse(raw || "[]");

dv.table(
  ["Thẻ / Tài khoản", "Loại", "Hạn mức", "Số dư khả dụng (Available)", "Đã tiêu kỳ này", "Hạn mức CB còn lại"],
  rows.map(r => [
    `**${r.account_name}**`,
    r.type,
    r.credit_limit ? r.credit_limit.toLocaleString("vi-VN") + " đ" : "—",
    `**${Number(r.available_balance).toLocaleString("vi-VN")} đ**`,
    Number(r.cycle_spent || 0).toLocaleString("vi-VN") + " đ",
    Number(r.remaining_cb_cap || 0).toLocaleString("vi-VN") + " đ"
  ])
);
```
````

#### Cách 2: DataviewJS fetch trực tiếp từ Cloud DB (Neon Postgres HTTP hoặc Turso HTTP — chạy được cả trên Điện thoại!)
Nếu bạn host DB trên **Neon.tech** hoặc **Turso**, bạn không cần backend Next.js mà gọi thẳng HTTP SQL endpoint ngay trong DataviewJS:

````markdown
```dataviewjs
// Ví dụ gọi thẳng Neon Serverless HTTP API (hoặc Turso HTTP Pipeline API)
const NEON_HTTP_URL = "https://ep-cool-darkness-123456.ap-southeast-1.aws.neon.tech/sql";
const NEON_CONN_STR = "postgresql://user:pass@ep-cool-darkness-123456.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";

const response = await fetch(NEON_HTTP_URL, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Neon-Connection-String": NEON_CONN_STR
  },
  body: JSON.stringify({
    query: `
      SELECT person_label, debt_cycle_tag, total_original, total_cashback, total_repaid, net_debt
      FROM v_person_cycle_debt
      WHERE net_debt != 0
      ORDER BY debt_cycle_tag DESC, net_debt DESC
    `
  })
});

const { rows } = await response.json();

dv.table(
  ["Người nợ", "Kỳ nợ", "Gốc (Original)", "Hoàn (Sum Back)", "Đã trả (Received)", "Còn nợ (Net Debt)"],
  rows.map(r => [
    `**${r.person_label}**`,
    r.debt_cycle_tag,
    Number(r.total_original).toLocaleString("vi-VN") + " đ",
    Number(r.total_cashback).toLocaleString("vi-VN") + " đ",
    Number(r.total_repaid).toLocaleString("vi-VN") + " đ",
    `🔥 **${Number(r.net_debt).toLocaleString("vi-VN")} đ**`
  ])
);
```
````

---

## 6. Kiến Trúc Chốt Cuối Cùng: Neon Postgres + Zero-VPS Mistral + Samsung Vision + Obsidian iPad

Khi đặt thêm 4 yêu cầu thực tế: **(1) Mở Obsidian trên iPad xem được rows & balance, (2) Online Agent qua Mistral không cần thuê VPS, (3) Chat qua Telegram/Slack + dùng bất kỳ Agent local nào, và (4) Tự động hóa ảnh chụp màn hình trừ tiền trên Samsung**, dưới đây là lời giải tối ưu và bền vững nhất.

### 6.1. [HISTORICAL — SUPERSEDED] Tại sao kiến trúc cũ chọn Neon Postgres thắng Local SQLite / Turso?

> [!IMPORTANT] Chốt chọn: **Neon.tech (Serverless Postgres)** làm Database trung tâm
> Dù Local SQLite rất tốt nếu chỉ dùng trên 1 máy Mac, nhưng khi có **Obsidian trên iPad + Mistral Online không VPS + Samsung Automation**, **Neon Postgres** là lựa chọn số 1 về lâu dài vì 4 lý do kỹ thuật sau:

1. **Obsidian trên iPad không chạy được câu lệnh `sqlite3` local:**
   - Hệ điều hành iPadOS khóa chặt sandbox (không có Node.js `child_process` để đọc file `.sqlite`).
   - Ngược lại, **Neon có sẵn cổng HTTP SQL (`POST https://<host>/sql`)**. Đoạn code `await fetch()` trong **DataviewJS chạy giống hệt nhau 100% trên cả iPad, iPhone và Mac** để render bảng giao dịch, số dư 20 thẻ và công nợ.
2. **Đóng gói toàn bộ công thức tính toán vào trong Postgres Functions & Views:**
   - Khi bạn gọi từ Mistral hay điện thoại Samsung mà **không có VPS**, ai sẽ tính `persisted_cycle_tag` (theo `billing_day`), `final_price`, và kiểm tra hạn mức Family Card?
   - Với **Neon Postgres**, toàn bộ logic này nằm trong hàm SQL `submit_agent_txn(...)` và các SQL Views ngay trong DB. Dù bạn gọi từ Mistral, Telegram, Antigravity hay TablePro, kết quả tính toán luôn đồng nhất 100%.
3. **Di trú trong 2 phút, giữ nguyên 100% dữ liệu & công thức hiện tại:**
   - Toàn bộ 30+ file migrations trong `supabase/migrations/` của `money-gemini` là Postgres thuần. Bạn chỉ cần `pg_dump` từ Supabase sang Neon là chạy ngay, không phải viết lại SQL sang cú pháp SQLite.
4. **Mở trên Mac bằng [TablePro](https://tablepro.app) cực mượt & Không bao giờ bị khóa sau 7 ngày:**
   - TablePro kết nối trực tiếp vào Neon qua chuỗi `postgresql://...` để bạn xem/sửa từng dòng như Excel. Neon tự động sleep khi đóng máy và thức dậy trong `~300ms` khi bạn mở iPad.

---

### 6.2. Kiến Trúc "Zero-VPS" Với Mistral + Cloudflare Worker (100% Free)

Làm sao để **Mistral** đọc được Skill `.md` trong repo, ghi vào **Neon DB**, rồi **Sync sang Google Sheet** mà không cần thuê VPS?

Ta sử dụng **Cloudflare Workers (Free 100,000 requests/ngày, không bao giờ sleep)** làm một "Trạm trung chuyển siêu nhẹ" (~150 dòng code, deploy 1 lần rồi quên) kết nối tất cả các đầu mối:

```mermaid
flowchart TB
    subgraph Inputs["📱 Đa Điểm Chạm (Submit & Hỏi Đáp Mọi Nơi)"]
        Samsung["📸 Samsung Automation<br/>(Screenshot / Banking Notification)"]
        TeleSlack["💬 Telegram / Slack Bot<br/>(Chat text hoặc gửi ảnh bill)"]
        MistralUI["🤖 Mistral Le Chat / Agent<br/>(Web / Mobile App)"]
        LocalAgent["💻 Local AI Agents trên Mac<br/>(Antigravity, Claude, OpenCode)"]
    end

    subgraph Edge["☁️ Zero-VPS Serverless Bridge (100% Free)"]
        CF["⚡ Cloudflare Worker Gateway<br/>(Xử lý Webhook, gọi Mistral Vision/Text)"]
        GH["📘 GitHub Repo (Markdown Vault)<br/>skills/*.md | cards/*.md | people/*.md"]
    end

    subgraph Core["🗄️ Deterministic Data & Sync Layer"]
        Neon[("🐘 Neon Serverless Postgres<br/>Tables + SQL Views + RPC Function")]
        GAS["📊 Google Sheets (Tuấn, Lâm...)<br/>Apps Script Code.js v25"]
    end

    subgraph Views["🖥️ Hiển Thị & Quản Trị (Read Views)"]
        iPad["📲 Obsidian trên iPad & Mac<br/>(DataviewJS fetch HTTP SQL)"]
        TablePro["🛠️ TablePro.app trên Mac<br/>(Direct Postgres GUI)"]
    end

    Samsung -->|"1. Bắn ảnh / thông báo trừ tiền"| CF
    TeleSlack -->|"1. Chat / Gửi ảnh bill"| CF
    MistralUI -->|"Tool Call (OpenAPI)"| CF
    LocalAgent -->|"MCP / HTTP SQL"| Neon

    CF <-->|"2. Đọc Skill & Rule .md<br/>+ Gọi Mistral API (Pixtral Vision)"| GH
    CF -->|"3. SELECT submit_agent_txn(...)"| Neon
    CF -->|"4. Trigger Webhook đồng bộ"| GAS

    Neon -.->|"5. Render Rows & Balance (<300ms)"| iPad
    Neon <-->|"5. Quản lý bảng trực tiếp"| TablePro
```

#### Giải đáp chi tiết từng khía cạnh vận hành:
1. **Mistral kết nối Repo trích Skill $\rightarrow$ Submit DB $\rightarrow$ Sync Sheet được không?**
   - **Được 100%.** Trên **Mistral Platform (La Plateforme / Le Chat Agents)** hoặc qua **Cloudflare Worker**, Mistral lấy nội dung file `cards/_INDEX.md` và `skills/submit-transaction/SKILL.md` từ GitHub repo để hiểu quy tắc, sau đó gọi 1 hàm duy nhất `submit_transaction` trên Worker. Worker thực hiện tuần tự: **(1) Ghi vào Neon DB qua SQL RPC $\rightarrow$ (2) Bắn JSON sang Google Apps Script (`Code.js`) của Tuấn để cập nhật Google Sheet ngay lập tức**.
2. **Agent Local nên dùng Hermes, Antigravity hay Agent nào? Kết nối Tele/Slack được không?**
   - **Bỏ hẳn Hermes in-app cũ** (vốn gắn chặt với code Next.js).
   - **Khi ngồi trên Mac:** Bạn dùng trực tiếp **Antigravity (tôi)**, **Claude Code**, hoặc **OpenCode**. Tất cả đều đọc chung bộ file `AGENTS.md` + `skills/*.md` trong repo và gọi thẳng vào Neon DB.
   - **Khi dùng Telegram / Slack:** Webhook của Telegram/Slack trỏ thẳng vào Cloudflare Worker (bên trong gọi **Mistral Small / Pixtral**). Bạn không cần bật máy Mac mà bot trên Telegram/Slack vẫn sống 24/7 hoàn toàn miễn phí!

---

### 6.3. Tự Động Hóa Ảnh Chụp Màn Hình Trừ Tiền Trên Samsung (Image-to-Txn)

Với điện thoại Samsung Galaxy, bạn có **2 cấp độ tự động hóa** để biến biên lai / thông báo trừ tiền thành giao dịch trong DB + Google Sheet:

```mermaid
sequenceDiagram
    autonumber
    actor User as Bạn (trên Samsung Galaxy)
    participant Phone as Samsung Modes & Routines<br/>hoặc Share Sheet / MacroDroid
    participant Worker as Cloudflare Worker<br/>+ Mistral Pixtral (Vision AI)
    participant Tele as Telegram / Slack Chat
    participant Neon as Neon Postgres DB<br/>+ Google Sheets

    alt Cách 1: Chụp màn hình Bill / Biến động số dư (Có xác nhận 1 chạm)
        User->>Phone: Chụp màn hình bill ngân hàng<br/>-> Share vào Telegram Bot (hoặc Routine tự gửi)
        Phone->>Worker: Gửi ảnh (Base64 / Telegram File) kèm caption (vd: "Tuấn Cọc fpt")
        Worker->>Worker: Gọi Mistral Pixtral-12B / Large<br/>OCR trích xuất: Số tiền, Ngân hàng/Thẻ, Ngày, Nội dung
        Worker-->>Tele: "📸 Đã đọc bill: 30,000,000đ | Thẻ: Shinhan Supreme<br/>Nội dung: Cọc FPT | Ngày: 14/11.<br/>Chọn người nợ:" [Của tôi] [Tuấn] [Lâm] [Sửa]
        User->>Tele: Bấm nút [Tuấn]
        Tele->>Worker: Callback xác nhận person="Tuấn"
        Worker->>Neon: Ghi Neon DB + Sync Google Sheet Tuấn
        Worker-->>Tele: "✅ Đã lưu & đồng bộ Sheet Tuấn!"
    else Cách 2: Tự động 100% qua Notification Ngân hàng (Zero-Click)
        Phone->>Worker: MacroDroid đọc Notification app Shinhan/VPBank/VCB<br/>bắn JSON text thẳng lên Worker
        Worker->>Worker: Mistral phân tích text thông báo trừ tiền
        Worker->>Neon: Tự động ghi giao dịch vào Neon DB
        Worker-->>Tele: "🔔 Tự động ghi nhận: -113,470đ (Shinhan -> Tiền nước)"
    end
```

- **Tại sao Mistral cực hợp cho luồng này?** Model **`pixtral-12b-2409`** và **`pixtral-large-latest`** của Mistral hỗ trợ đọc ảnh chụp màn hình tiếng Việt (biên lai VCB, VPBank, Shinhan, Techcombank, Shopee, Grab...) cực kỳ chính xác và có gói Free/Tier rất rẻ trên Mistral La Plateforme.
- **Mẹo cực tiện trên Samsung:** Nếu khi gửi ảnh vào Telegram bạn gõ luôn caption ngắn gọn như `"Tuấn cọc fpt"` (hoặc không gõ gì nếu là chi tiêu cá nhân), bot sẽ **tự điền luôn `person = Tuấn`** và ghi thẳng vào DB mà không cần hỏi lại!

---

### 6.4. Mở Obsidian Trên iPad: Render Bảng Giao Dịch & Balance Mượt 100%

Trên **iPad**, bạn đồng bộ thư mục Vault qua **iCloud Drive / Git / Obsidian Sync**. Trong các file Dashboard `.md`, **DataviewJS** dùng hàm `fetch()` chuẩn để lấy trực tiếp các dòng giao dịch (`rows`) và số dư (`balance`) từ **Neon HTTP API**:

````markdown
```dataviewjs
// Chạy mượt 100% trên cả Obsidian iPad, iPhone và Mac!
const NEON_URL = "https://<your-endpoint>.ap-southeast-1.aws.neon.tech/sql";
const CONN_STR = "postgresql://user:pass@<your-endpoint>.aws.neon.tech/neondb?sslmode=require";

async function queryNeon(sql, params = []) {
  const res = await fetch(NEON_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": CONN_STR
    },
    body: JSON.stringify({ query: sql, params })
  });
  const data = await res.json();
  return data.rows || [];
}

// 1. Render bảng Số dư & Hạn mức 20 thẻ (Balance & Cashback Cap)
const balances = await queryNeon(`
  SELECT account_name, available_balance, cycle_spent, remaining_cb_cap
  FROM v_account_available_balance
  ORDER BY available_balance DESC
`);

dv.header(3, "💳 Số Dư Khả Dụng & Hạn Mức Cashback");
dv.table(
  ["Thẻ / Tài khoản", "Khả dụng (Available)", "Đã tiêu kỳ này", "Cap CB còn lại"],
  balances.map(b => [
    `**${b.account_name}**`,
    `**${Number(b.available_balance).toLocaleString("vi-VN")} đ**`,
    Number(b.cycle_spent || 0).toLocaleString("vi-VN") + " đ",
    Number(b.remaining_cb_cap || 0).toLocaleString("vi-VN") + " đ"
  ])
);

// 2. Render 20 giao dịch mới nhất (Rows)
const txns = await queryNeon(`
  SELECT to_char(occurred_at, 'DD/MM') as date, account_name, person_label, notes, amount, final_price, persisted_cycle_tag
  FROM v_transactions_enriched
  ORDER BY occurred_at DESC, created_at DESC
  LIMIT 20
`);

dv.header(3, "🧾 Giao Dịch Mới Nhất");
dv.table(
  ["Ngày", "Thẻ/TK", "Người nợ", "Nội dung", "Số tiền gốc", "Sau Back", "Kỳ sao kê"],
  txns.map(t => [
    t.date,
    t.account_name,
    t.person_label || "Tôi",
    t.notes,
    Number(t.amount).toLocaleString("vi-VN") + " đ",
    Number(t.final_price).toLocaleString("vi-VN") + " đ",
    t.persisted_cycle_tag
  ])
);
```
````

---

## 7. Tổng Kiểm Kê DB Thực Tế & Thiết Kế Các Luồng Tài Chính Cá Nhân Mở Rộng

Dựa trên kết quả truy vấn trực tiếp từ Database hiện tại (`59 accounts`, `10 cashback_type_configs`, `58 cashback_rules`, `10 batches`, `47 bank_mappings`, `16 people`, `18 subscriptions`), dưới đây là bức tranh toàn cảnh để chuyển sang `/Users/rei/Github/finance-manage-ag`.

### 7.1. Kiểm Kê 26 Thẻ Tín Dụng, Family Groups & Linked Bank Accounts (Trả Thẳng vs. Chờ Trả)

Trong hệ thống hiện tại, khi chạy **Batch Transfer (`/batch`)** để thanh toán dư nợ thẻ tín dụng từ tài khoản nguồn (`MBB Bank` / `VPBank` / `VIB`), các thẻ được chia thành **2 cơ chế thanh toán** dựa vào `account_number`:

#### Nhóm A — Linked Bank Transfer (Chuyển vào TK Ngân hàng liên kết $\rightarrow$ Chờ Auto-Debit / Confirm 2 chiều)
Tiền từ Batch (`BATCH_CLEARING`) sẽ đi vào **Tài khoản thanh toán (`cleared_account_id`)** có cùng `account_number` trước, giữ ở trạng thái **Chờ trả (Pending Clear)** cho đến khi ngân hàng cắt nợ tự động (hoặc bạn bấm Confirm chuyển vào thẻ):

| Cụm Ngân Hàng | Tài khoản Bank nhận tiền (`cleared_account`) | Số TK (`account_number`) | Các Thẻ Tín Dụng Liên Kết (`target_account`) | Đặc điểm Family & Cashback Engine trong DB |
| :--- | :--- | :--- | :--- | :--- |
| **VIB (Rei)** | `VIB` (`bank`) | `322338` | • **`Vib Max`** (Parent - Hạn mức 400tr, chốt ngày 27)<br/>• `VIB Super Card` (Child)<br/>• `VIB Online 2in1` (Child)<br/>• `VIB Travel Elite` (Child) | Cả 4 thẻ dùng chung hạn mức 400tr của `Vib Max`.<br/>• `Vib Max`: 10% Online/Food/Shopping/Ent (cap 1.5tr).<br/>• `VIB Super Card`: 10% Shopping/Food/Travel, 5% Online (cap 1tr).<br/>• `VIB Online 2in1`: 3% Online (cap 600k). |
| **VIB (Mom)** | `VIB mom` (`bank`) | `383874` | • `VIB Online 2in1 - Mom` (Hạn mức 58tr, chốt ngày 27) | 3% Online (cap 600k). |
| **VPBank** | `VPBank` (`bank`) | `8668668899` | • `VPBank Diamond World` (Hạn mức 270tr, chốt ngày 28)<br/>• `Vpbank Lady` (Hạn mức 54tr) | • `vpbank_diamond`: Min spend 4tr; Tier <30tr (cap 500k: 5% Food/Fashion, 3% Supermarket, 0.5% Golf); Tier ≥30tr (cap 1tr: 10% Food/Fashion, 5% Supermarket, 1% Golf); Base 0.3%. Loại trừ `bills`. |
| **Shinhan** | `Shinhan` (`bank`) | `0389191959` | • **`Shinhan Cashback 365`** (Parent - Hạn mức 103.2tr)<br/>• `Shinhan Supreme` (Child - chốt ngày 26) | Dùng chung hạn mức 103.2tr.<br/>• `shinhan_365`: Min spend 3tr, cap 400k (12% Supermarket & Food). Loại trừ `bills`.<br/>• `shinhan_supreme`: Tier 3tr (cap 300k) / Tier 15tr (cap 1tr): 12% Online/Shopee/Edu/Ent, 6% Health/Insurance. |
| **MSB (Rei)** | `MSB` (`bank`) | `04201012971663` | • **`MSB Online - Rei`** (Parent - Hạn mức 30tr, chốt ngày 25)<br/>• `MSB mDigi - Rei` (Child) | • `msb_online`: Min spend 3tr, cap 300k (10% Online).<br/>• `msb_mdigi`: Cap 300k (20% Food/Drink). |
| **MSB (Mom)** | `MSB Mom` (`bank`) | `0362790199` | • **`MSB Online - Mom`** (Parent - Hạn mức 48tr, chốt ngày 25)<br/>• `MSB mDigi - Mom` (Child) | Giống cụm MSB (Rei): 10% Online (cap 300k) + 20% Food (cap 300k). |
| **Techcombank (Rei)** | `Techcombank - Nam` (`bank`) | `8699869986` | • `Techcombank Everyday #Rei` (Hạn mức 85tr) | `techcom_everyday`: Min txn 200k; Tier <15tr (cap 500k) / ≥15tr (cap 700k): 5% Online, 8% Foreign, 0.5% Base (rule thêm 10% Online khi spend ≥10tr). |
| **Techcombank (Mom)** | `Techcombank - Mom` (`bank`) | `7555667799` | • `Techcombank Everyday Mom` (Hạn mức 44tr)<br/>• `Techcombank Spark Mom` (Hạn mức 50tr) | `techcom_everyday`: 5% Online, 8% Foreign, 0.5% All, loại trừ `bills`. |
| **Vietcombank** | `Vcb Salad` (`bank`) | `9389191959` | • `VCB Visa Signature` (Hạn mức 150tr, chốt ngày 20) | 10% Health & Education (cap 300k/rule), 0.3% All. |

#### Nhóm B — Direct Card Transfer (Trả thẳng vào số TK/Số thẻ — `cleared_account_id = NULL`)
Khi chạy Batch Transfer, tiền từ `BATCH_CLEARING` ghi nhận **`income` trực tiếp vào thẻ tín dụng** ngay khi confirm:

| Thẻ Tín Dụng | Hạn mức & Ngày chốt | Số TK nhận trả thẳng (`account_number`) | Rule Cashback hiện có trong DB |
| :--- | :--- | :--- | :--- |
| **`ACB Platinum`** | 150tr \| Chốt ngày 24 | `77176` | 5% Food/Drink, 5% Online, 5% Digital Wallet (cap 100k/nhóm). |
| **`Acb Platinum #mom`** | 50tr \| Chốt ngày 24 | `121933299` | 5% Food/Drink, 5% Online, 5% Digital Wallet (cap 100k/nhóm). |
| **`Bidv Cashback`** | 45tr | `1880352408` | 6% Online (cap 600k), 3% All (cap 300k). |
| **`HDBank EzCard #Rei`** | 25tr | `014704070009500` | `hdb_ezcard`: Tier <10tr (cap 200k: 6% Online, 4% Food) / Tier ≥10tr (cap 400k: 10% Online, 8% Food), Base 1%. |
| **`HDBank EzCard #mom`** | 30tr | *(Chưa gắn acc_no)* | `hdb_ezcard` config. |
| **`Mbb JCB Ultimate`** (Parent) & **`Mbb JCB Platinum`** (Child) | 55tr (chung) \| Chốt ngày 8 & 9 | *(Thanh toán nội bộ MBB)* | • `Mbb JCB Ultimate`: 10% Health, Education, Insurance (cap 800k tổng, sub-cap 400k).<br/>• `Mbb JCB Platinum`: `mbb_jcb` Min spend 2tr, cap 500k (10% Shopee/TikTok/Online).<br/>• Có test `fx_fee_rate = 1%` (`fx_fee_on_refund = true`). |
| **`Sacombank Cashback`** (Parent) & **`Sacombank O2`** (Child) | 40tr (chung) \| Chốt ngày 7 | `060389191959` | 6.8% Supermarket (cap 600k), 16.8% Transport (cap 600k). |

*(Khi bạn gửi link chi tiết từng thẻ ở bước tiếp theo, chúng ta sẽ chuẩn hóa từng thẻ thành 1 file `.md` trong `accounts/cards/` với đầy đủ MCC hợp lệ/loại trừ, ngày chốt sao kê và hạn mức chuẩn nhất!)*

---

### 7.2. Thiết Kế Luồng `/batch` Mới (Đọc File Excel Mẫu $\rightarrow$ Tự Điền Tiền $\rightarrow$ Xuất `.xlsx` & Lưu DB)

Thay vì phải vào UI web tạo từng dòng như trước, luồng `/batch` trong repo mới (`skills/banking/batch-transfer/SKILL.md`) hoạt động như sau:

1. **Lưu sẵn File Mẫu Excel trong Repo (`batches/templates/`):**
   - `batches/templates/MBB-Before-05.xlsx` (Gồm các dòng cố định: HDBank EzCard, BIDV Cashback, Techcombank Everyday, MSB Online/mDigi, Shinhan Supreme, VPBank Diamond World...).
   - `batches/templates/MBB-After-15.xlsx` (Gồm: ACB Platinum, ACB Platinum #mom, VCB Visa Signature, VIB Travel/Super/2in1...).
   - `batches/templates/VIB-Batch.xlsx` (Mẫu riêng cho VIB nếu nguồn tiền từ VIB).
2. **Khi tới tháng, bạn chỉ cần gõ lệnh `/batch`:**
   - Ví dụ: `"/batch Before 5 T11 từ MBB: HDBank 9.2tr, BIDV 3.1tr, TCB 23.8tr, Shinhan 17.9tr, VPB 7.4tr"` (hoặc bảo Agent tự lấy dư nợ sao kê kỳ trước của các thẻ đó điền vào!).
3. **Agent tự động thực hiện 3 việc trong 1 nhịp:**
   - **Việc 1 (Xuất file `.xlsx` chuẩn ngân hàng):** Đọc file mẫu `batches/templates/MBB-Before-05.xlsx`, giữ nguyên format/cột của MB Bank, điền số tiền + cập nhật cột `Note` theo tháng mới (`Before 5 Nov2026`), lưu ra `batches/exports/2026-11-MBB-Before-05.xlsx` để bạn upload thẳng lên App/Web MBB.
   - **Việc 2 (Ghi nhận DB — Tách rõ Trả Thẳng vs. Chờ Trả):**
     - Tạo 1 giao dịch Funding: `MBB Bank` $\rightarrow$ `BATCH_CLEARING` (tổng số tiền cả batch).
     - Với thẻ **Trả Thẳng** (`HDBank`, `BIDV`, `ACB`): Tạo giao dịch thanh toán trực tiếp vào thẻ (hoặc để `pending` đến khi bạn bấm confirm ngày tiền vào).
     - Với thẻ **Linked Bank (`Chờ Trả`)** (`TCB`, `Shinhan`, `VPBank`, `VIB`, `MSB`): Ghi nhận tiền nhảy vào tài khoản ngân hàng liên kết (`cleared_account_id` = `Techcombank - Nam`, `Shinhan`, `VPBank`, `VIB`, `MSB`) và treo trạng thái **Chờ cắt nợ thẻ (`waiting_card_clear`)** để bạn theo dõi trên Dashboard thẻ nào ngân hàng đã auto-debit, thẻ nào vẫn đang nằm ở tài khoản thanh toán!
   - **Việc 3 (Lưu Log Markdown):** Ghi tóm tắt đợt batch vào `batches/history/2026-11-before-05.md`.

---

### 7.3. Thiết Kế Luồng Số Dư Sinh Lời (`Yield Pockets`) & Đầu Tư (`Wealth`)

Từ DB hiện tại, bạn đang có **3 cặp Tài khoản Thanh toán $\leftrightarrow$ Số dư sinh lời (`interest_config`)** và **4 tài khoản Đầu tư (`Gold` & `Chứng chỉ quỹ/tiền gửi`)**:

1. **Ba tài khoản Số dư sinh lời (`accounts/yield-pockets/`):**
   - **`VPBank` $\leftrightarrow$ `Vpbank Premier`:** `threshold: 10,000,000đ`, `daily_rate: 11,709đ/ngày`.
   - **`MSB` $\leftrightarrow$ `MSB Saving`:** `threshold: 10,000,000đ`, `daily_rate: 2,000đ/ngày`.
   - **`Shinhan` $\leftrightarrow$ `Shinhan Premier`:** `threshold: 10,000,000đ`, `daily_rate: 2,000đ/ngày`.
   - **Cách vận hành với Skill `/interest` (`skills/banking/yield-interest/SKILL.md`):**
     - Trên Dashboard Obsidian, số dư của `VPBank` và `Vpbank Premier` được hiển thị cạnh nhau kèm **Tổng số dư hợp nhất (Consolidated Balance)**.
     - Khi bạn gõ `/interest vpbank 15 ngày` (hoặc chụp ảnh màn hình trả lãi ngày trên Samsung), Agent tự tạo giao dịch `income` với ghi chú chuẩn `[Vpbank Premier] Interest [01/11 to 15/11] (15 days)` vào DB.
2. **Tài khoản Vàng & Đầu tư (`accounts/wealth/`):**
   - `Gold Holdings` & `Vàng cũ`: Hỗ trợ ghi số lượng theo `chỉ / lượng / phân`, thương hiệu (`SJC, PNJ, DOJI, EDOJI, BTMC`), `craftsmanship_fee` (phí gia công), tự động tạo cặp giao dịch đối ứng từ thẻ tín dụng/ngân hàng thanh toán (`from_account_id`) và kéo giá vàng live từ API `vang.today` để tính **Lãi/Lỗ (P&L)** ngay trên Obsidian!
   - `Chứng chỉ quỹ ABBank` & `Chứng chỉ tiền gửi Mbb`: Theo dõi gốc đầu tư và lợi tức định kỳ.

---

### 7.4. Thiết Kế Luồng Phân Tích & Báo Cáo Tài Chính Hàng Tháng (`/report`)

Skill `skills/reports/monthly-report/SKILL.md` sẽ biến dữ liệu khô khan trong Neon DB thành một bản **Báo Cáo Tài Chính Cá Nhân (`reports/YYYY-MM-summary.md`)** cực kỳ chi tiết mỗi cuối tháng:
1. **Dòng tiền Thu - Chi Cá Nhân (Personal Cashflow):**
   - Tổng thu nhập (`Salad` lương, thưởng, lãi số dư sinh lời, hoàn tiền thực nhận `cashback_income`).
   - Chi tiêu thực của cá nhân (đã tách bạch hoàn toàn khỏi các khoản quẹt hộ/cho vay của Tuấn, Lâm, Chị Ánh...) chia theo danh mục: Điện (`Power`), Nước (`Water`), Ăn uống, Siêu thị, Mua sắm, Subscriptions (`Youtube`, `iCloud`), Phí ngoại tệ (`foreign_fee`).
2. **Hiệu suất 26 Thẻ Tín Dụng & Lợi Nhuận Cashback (`Card & Cashback Performance`):**
   - Tổng doanh số quẹt qua từng thẻ vs. `Min Spend` đạt được.
   - Bảng đối chiếu: **Cashback Ước Tính (`Est. CB`)** vs. **Cashback Chia Lại Cho Người Nợ (`Shared / Sum Back`)** vs. **Lợi Nhuận Ròng Giữ Lại (`Net Vol/Profit`)** vs. **Cashback Ngân Hàng Đã Trả Thực Tế (`Received`)**.
3. **Báo cáo Công Nợ & Thanh Khoản (`People Debt & Batch Liquidity`):**
   - Ai đã tất toán, ai còn nợ (`Net Debt`), các khoản vừa `Rollover` sang tháng sau, các khoản trả góp (`Installments`) còn bao nhiêu kỳ.
   - Tình trạng các khoản **Batch Transfer** trong tháng: bao nhiêu tiền đang chờ cắt nợ ở Linked Bank (`VIB`, `VPBank`, `Shinhan`, `MSB`, `TCB`), thẻ nào sắp tới ngày chốt sao kê (`billing_day`).
4. **Tổng Tài Sản Ròng (`Net Worth & Wealth P&L`):**
   - Tổng tiền mặt + Ngân hàng + Túi sinh lời + Giá trị thị trường của Vàng (`Gold Holdings`) + Chứng chỉ quỹ $-$ Tổng dư nợ thẻ tín dụng thực tế của bản thân.

---

### 7.5. Khung Sườn Thư Mục Đã Khởi Tạo Tại `/Users/rei/Github/finance-manage-ag`

```text
/Users/rei/Github/finance-manage-ag/
├── accounts/
│   ├── banks/              # 25 TK ngân hàng & cấu hình Linked Account (account_number)
│   ├── cards/              # 26 Thẻ tín dụng, Family limit & Cashback Rules (.md)
│   ├── yield-pockets/      # Số dư sinh lời (VPBank Premier, MSB Saving, Shinhan Premier)
│   └── wealth/             # Gold Holdings, Vàng cũ, Chứng chỉ quỹ ABBank, CCTG MBB
├── batches/
│   ├── templates/          # Chứa file mẫu .xlsx (MBB Before 5, MBB After 15, VIB...)
│   ├── exports/            # File .xlsx Agent tự điền số tiền hàng tháng để upload bank
│   └── history/            # Lịch sử chạy batch (theo dõi Trả thẳng vs Chờ trả Linked Bank)
├── config/
│   ├── bank-mappings/      # 47 mã ngân hàng & cấu hình cột xuất Excel
│   ├── installments/       # Theo dõi các khoản trả góp tự động
│   ├── mcc/                # Bảng tra cứu MCC & Merchant (Manwah, Shopee, TikTok, EVN...)
│   └── subscriptions/      # Youtube, iCloud, hạn prepaid_until
├── dashboards/             # Giao diện Obsidian DataviewJS (chạy trên cả Mac & iPad)
├── database/
│   ├── schema/             # Cấu trúc bảng & 5 SQL Views trên Neon Postgres
│   ├── functions/          # Hàm RPC xử lý giao dịch, batch, rollover ngay trong DB
│   └── seeds/              # Dữ liệu di trú từ Supabase sang Neon
├── people/                 # 16 hồ sơ người nợ (Tuấn, Lâm, Chị Ánh...) & link Google Sheet
├── reconcile/              # Đối soát sao kê PDF -> Markdown & báo cáo chênh lệch
├── reports/                # Báo cáo phân tích tài chính cá nhân hàng tháng (YYYY-MM)
├── scripts/sheet-sync/     # Google Apps Script (Code.js) đồng bộ Sheet 2 chiều
├── skills/                 # 9 Kỹ năng trung tâm cho AI Agent
│   ├── submit-txn/         # Ghi nhận giao dịch cá nhân, lương Salad, điện/nước, nợ, FX fee
│   ├── batch-transfer/     # Skill /batch: đọc Excel mẫu -> điền số -> xuất file -> lưu DB
│   ├── yield-interest/     # Skill /interest: ghi nhận lãi ngày số dư sinh lời
│   ├── card-advisor/       # Tư vấn quẹt thẻ tối ưu theo MCC & Remaining Cap
│   ├── debt-rollover/      # Thu nợ, đảo nợ, chuyển kỳ công nợ (debt_cycle_tag)
│   ├── reconcile-statement/# Đối soát sao kê ngân hàng & 2-way Recon cột K
│   ├── samsung-image-to-txn/# Đọc ảnh chụp màn hình trừ tiền Samsung qua Mistral Pixtral
│   ├── wealth-gold/        # Mua/bán vàng, tính phí gia công & cập nhật giá vàng live
│   └── monthly-report/     # Skill /report: xuất báo cáo phân tích tài chính cuối tháng
├── workers/
│   └── cloudflare-bridge/  # Cầu nối Zero-VPS cho Mistral, Telegram/Slack & Samsung
└── .github/workflows/      # Cron tự động sinh Subscriptions/Installments & tab Sheet mới
```



