---
doc_type: handover_memory
project: finance-manage-ag
updated_at: 2026-12-01
db_migration_commit: d82a8cd
db_backend: turso
production_bridge_build: 221f9fa729ac9a81ca0a1affd21b64ba81ea82c1
---

# 🧠 HANDOVER MEMORY & REPOSITORY SUMMARY (`finance-manage-ag`)

Tài liệu onboarding hiện hành cho kiến trúc Zero-Code / Agent-First Finance OS.

## 0. Onboarding Reading List

Đọc theo thứ tự trước khi sửa code hoặc vận hành:

1. **Mục 10 và 12 bên dưới** — Phase 5D recovery và trạng thái Sprint 8 mới nhất.
2. [README.md](README.md) — kiến trúc Turso/libSQL, Worker Bridge, Obsidian/Web UI và CLI.
2. [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md), [GEMINI.md](GEMINI.md) — invariant Zero-Code, ledger, token và xác nhận admin.
3. [ARCHITECTURE.md](ARCHITECTURE.md) — dùng phần **Current Production Architecture** ở đầu làm source of truth; các phần sau là historical RFC.
4. [skills/SKILL.md](skills/SKILL.md) và [skills/_INDEX.md](skills/_INDEX.md) — MCP tools, workflow giao dịch, đối soát, công nợ, batch, card, wealth.
5. [MASTER-PLAN.md](MASTER-PLAN.md) — lịch sử M0–M6 đã hoàn tất.
6. [NEXT-ACTION-PLAN.md](NEXT-ACTION-PLAN.md) — giai đoạn D1 đã hoàn thành và quyết định migrate Turso.

## 1. Kiến trúc production hiện tại

| Thành phần | Trạng thái |
|---|---|
| **Primary database** | **Turso/libSQL** (`DB_BACKEND=turso`) |
| **Database fallback** | Cloudflare D1 `finance-manage-ag-db` chỉ dùng emergency fallback. Legacy Neon/Postgres không phải primary. |
| **Worker Bridge** | [bridges/cloudflare-worker/src/index.js](bridges/cloudflare-worker/src/index.js), MCP `/mcp`, REST `/api/*`, Telegram, `@libsql/client/web` |
| **Schema/views** | SQLite parity tại [database/d1/01_schema.sql](database/d1/01_schema.sql): 16 bảng, 4 views lõi |
| **CLI** | [scripts/neon_cli.py](scripts/neon_cli.py) giữ tên lịch sử, tự route `turso`, `d1`, `postgres` qua `DB_BACKEND` |
| **UI** | Obsidian/DataviewJS + Web UI đọc snapshot hoặc Worker Bridge; Account/Card live refresh 5 phút |
| **Backup** | `.github/workflows/turso-backup.yml`, SQL artifact private retention 14 ngày; Turso PITR vẫn chỉ là lớp bảo vệ phụ |
| **Keepalive** | Cloudflare cron mỗi 3 ngày để tránh database archive do inactivity |

Production Turso đã đối chiếu parity với D1:

- 1.080 transactions
- 57 accounts
- 81 debt-cycle rows
- 106 cashback-cycle rows
- 5 `deploy_configs`
- transaction amount/final-price totals và balance/debt/cashback totals trùng D1

## 2. MCP & workflow hiện hành

- Read transaction lịch sử: `get_finance_transactions` với filter account/person/type/category/shop/keyword/date/cycle, sort, default 20, max 100, `next_offset`/`has_more`/`applied_filters`.
- Research/analytics/audit read-only: xem `skills/reports/research-analytics/SKILL.md` (14 tool mới, tổng 37).
- Read balance/cashback/debt: `get_finance_snapshot` với scope hẹp; `include_debts=false`, `cashback_cycles=1` mặc định.
- Write ledger: `submit_finance_transaction`, `submit_finance_transactions_batch`, `update_finance_transaction`, `delete_finance_transaction`.
- Admin config: `get/update_finance_accounts`, cashback rules, people, deploy configs; update luôn `confirm=false` trước và `confirm=true` sau user approval.
- Audit: `get_finance_admin_audit`.
- Sheet Sync: tối đa 1 lần cho mỗi `(person, cycle)`.

## 3. Invariants

- Zero-Code/DB-Driven: không hardcode bank, card, person hoặc rate trong source.
- Ledger append-only: không sửa `initial_balance` hoặc transaction thô để "sửa số dư".
- Turso là source of truth hiện tại; không swap trực tiếp sang Supabase cũ vì snapshot Supabase chỉ có dữ liệu đến `2026-11-13` và ít hơn Turso/D1.
- Dùng Bridge tools có guardrail; không cấp Direct SQL write MCP cho Gemini.
- Không in/log/commit `TURSO_AUTH_TOKEN`, `TURSO_DATABASE_URL`, `BRIDGE_API_TOKEN`, `.env.local` hoặc database credentials.
- Sau write luôn trả UUID thật và `updated_account`/`updated_accounts` từ tool.
- Không tạo giao dịch giả khi test migration/token/snapshot/Sheet Sync.

## 4. Deploy & rollback

- Deploy Bridge: chạy `npx wrangler deploy` tại `bridges/cloudflare-worker`.
- Cloudflare secrets bắt buộc: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `BRIDGE_API_TOKEN`.
- GitHub Actions secrets: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `BRIDGE_API_TOKEN`, `DB_BACKEND=turso`.
- Nếu Turso lỗi, chỉ rollback tạm bằng `DB_BACKEND=d1`; phải dừng writes, soát transaction parity sau rồi migrate delta trở lại Turso trước khi cutover lại.

## 5. Milestones gần nhất

- `df20514`: fix D1 Sheet Sync, thêm compact transaction read, MCP payload optimization.
- `ed72574`: guarded finance admin MCP + audit log.
- `d82a8cd`: migrate production sang Turso/libSQL, keepalive, daily backup, CLI/Worker cutover.

## 6. Finance Bridge upgrade 2026-11-19

Các tool diagnostics/admin bổ sung:

- `get_finance_health`: backend/version/counts/latency/tool list.
- `get_finance_transactions`: `account_id`, `exact_match`, `offset`, `order`, `total_count`, `has_more`, amount/final-price diagnostics.
- `get_finance_statement`: opening/running/closing balance, seq và monthly totals.
- `get_finance_credit_pay_coverage`: credit pay theo kỳ, ending debt và category mismatch warnings.
- `get_finance_data_quality`: future dates, mismatch, missing categories, stale cashback cycle.
- `set_account_opening_balance`: dry-run/confirm, append-only `Balance Adjustment` transaction, audit; không sửa `initial_balance`.

## 7. Rollback

- Schema migration chỉ additive (`categories.Balance Adjustment`), an toàn giữ nguyên khi rollback Worker.
- Nếu deploy Bridge mới lỗi: redeploy commit trước đó hoặc set `DB_BACKEND=d1` tạm thời; KHÔNG rollback database hoặc xóa migration.
- Nếu opening adjustment đã confirm: không xóa trực tiếp; dùng transaction correction workflow có UUID và audit.
- Trước khi khôi phục Turso, dừng writes, đối chiếu transaction count/checksum, migrate delta vào Turso rồi mới cutover.

## 8. ChatGPT full-power upgrade 2026-11-19 (Bridge `2026.11.19.3`)

- Tổng **42 tools** (legacy + full-power analytics/audit + 5 guarded create tools): ngoài các tool hiện có còn có `create_finance_account`, `create_finance_person`, `create_finance_category`, `create_finance_cashback_rule`, `create_finance_shop`. Create tools dùng strict Zod preview/confirm, Turso-only write flow và audit. Code: `bridges/cloudflare-worker/src/finance_create.mjs`.
- DB layer: Turso primary, timeout 10s; khi Turso lỗi chỉ **read** (SELECT/WITH/PRAGMA) fallback sang D1 (`DB_READ_FALLBACK_ENABLED`), **write fail-closed** (không bao giờ ghi D1 khi chạy Turso) → không lệch 2 DB.
- Migration `database/d1/05_add_write_reliability.sql` (đã apply Turso + D1, additive): `finance_idempotency`, `transaction_audit_log` + 3 trigger insert/update/delete trên `transactions`.
- Write tools nhận `idempotency_key`, validate amount/type/account/category; lỗi trả `error.data.error_code`.
- MCP endpoint không đổi. ChatGPT cache tool list cũ → phải Refresh/remove-add connector.
- Rollback: `npx wrangler rollback` về version trước (`ec52b6c0-d4e3-49a3-967a-681a32842742`) hoặc redeploy commit `aa5cef5`. KHÔNG drop bảng/trigger mới (additive, code cũ bỏ qua). Nếu muốn tắt audit trigger: `DROP TRIGGER audit_transactions_insert|update|delete` (không ảnh hưởng số dư).
- Test: `cd bridges/cloudflare-worker && node --test --test-force-exit tests/*.test.mjs` (local D1 cô lập + worker giả lập Turso down để kiểm fallback — **22/22 pass**).

## 9. Nâng cấp 2026-11-20 → 2026-11-21 (Auto-Pay Cycle, System Settings, Telegram & Obsidian UI)

- **Git Branching Rule (Mới — Bắt buộc từ 2026-11-21):** Mọi agent khi code Obsidian UI (`dashboards/**`), Worker Bridge, scripts hoặc docs **BẮT BUỘC** tạo nhánh riêng (`ui/...`, `feat/...`, `fix/...`, `docs/...`) từ `main`, push lên nhánh đó để review — **KHÔNG** push trực tiếp đè lên `main` nữa.
- **MCP Bridge (legacy 46 tools; Gemini Read/Write facades each expose 1 action):**
  - Bổ sung `delete_finance_account` (xoá cứng account chưa có giao dịch + xoá file Obsidian trên GitHub qua `bridges/cloudflare-worker/src/obsidian_sync.mjs`), `get_card_autopay_cycles`, `upsert_card_autopay_batch`.
  - Bổ sung `seal_account_reconciliation` để chốt số dư/cụm thẻ, lưu `reconciliation_checkpoints`, khóa transaction đã đối soát và bảo vệ update/delete bằng `LOCKED_RECONCILED_TXN`.
  - Auto-sync Obsidian notes lên GitHub khi tạo/xoá account/person (`FINANCE_GITHUB_TOKEN`).
- **Card Auto-Pay 3-Stage Cycle & Telegram Bot (`bridges/cloudflare-worker/src/autopay/` (index/cycle_resolver/cycle_service/telegram/cron/payment_service), `system_automation.mjs`):**
  - Bảng mới trong `database/d1/01_schema.sql`: `card_autopay_cycles`, `card_autopay_items`.
  - No-Silent-Card Rule (luôn hiện tất cả cụm thẻ kể cả dư nợ = 0), tự động chuyển kỳ tương lai (không tính ngày quá khứ), phát hiện Direct Card Pay (`auto_paid_detected`).
  - Lệnh `/autopay` trên Telegram hiển thị dạng Card UI từng cụm + Batch Input Wizard 0-token (nhập liên tục hoặc đánh dấu `= 0`).
  - Lệnh 0-token khác: `/balance`, `/debts`, `/today`, `/undo`, `/help`; guard chống typo 1–2 ký tự; Draft-First confirmation (`✅ Ghi DB` / `🔄 Chọn TK khác` / `❌ Huỷ`); tự gắn nút `📎 Copy ID`.
  - Dynamic hourly cron (`0 * * * *` trong `wrangler.toml`): nhắc nhận lương ngày 30 lúc 18:00, tự chuyển `Vcb Salad → Vcb Digi` ngày 01, pre-check số dư `Vcb Digi` trước 1 ngày, hỏi xác nhận trừ tiền Google One (01) / iCloud (18) / YouTube (20) có công tắc ON/OFF.
  - `scripts/batch_xlsx.py` hỗ trợ `--from-autopay-month YYYY-MM` để tự prefill file Excel batch từ Auto-Pay DB; `scripts/neon_cli.py run-services-cron` tự gửi báo cáo kết quả + trạng thái sync Sheet về Telegram.
  - Tài liệu & bộ test kịch bản: `plans/card-autopay-cycle/PLAN.md`, `plans/phase-2-ui-batch-settings/PLAN.md`, `plans/phase-2-ui-batch-settings/TEST-CASES-AND-SEQUENCE.md`, `skills/banking/card-autopay-cycle/SKILL.md`.
- **Obsidian Dashboards & UI Polish (`dashboards/`):**
  - `dashboards/08-System-Settings.md`: trang cấu hình tập trung (lịch nhắc, lương, dịch vụ ON/OFF, chọn tài khoản bằng Autocomplete có logo + cảnh báo chưa lưu & nút Huỷ).
  - `dashboards/_views/ui_components.js`: component Searchable Autocomplete (logo bo góc 4px, tô đậm chỉ khi khác mặc định), shared `bindFloatingTooltips` & SVG clear button `×`.
  - `dashboards/_views/entity_txns.js`: Global Search tự prefill khi mở trang đích, Year↔Cycle cascade, nút Clear `×` SVG gọn đẹp, floating tooltip tức thì cho mọi cột Sort (`ASC`/`DESC`) + tô màu cột đang sort.
  - `dashboards/02-People-Debt-Matrix.md`: sort độc lập theo từng người, nút Reset, search box có nút Clear `×` SVG, floating tooltip tức thì cho cột Sort.
  - `dashboards/05-Services-Subscriptions.md`: fix `/api/full-snapshot` (bỏ cột `s.last_charged_at` không tồn tại trên Turso), thêm nút `🔄 Refresh Live DB`, hiển thị badge **`📅 Paid: Ngày XX hàng tháng`**, trạng thái Auto-pay ON/OFF và mức thực trả VCB Digi trên từng card dịch vụ.

## 10. Handover 2026-11-26 — Phase 5D chưa hoàn tất

**Đọc [PLAN.md](plans/cloudflare-worker-modular-refactor/phase-5d-obsidian-volunteer-cashback/PLAN.md) và [DONE.md](plans/cloudflare-worker-modular-refactor/phase-5d-obsidian-volunteer-cashback/DONE.md).** Không coi Phase 5D là done và không suy ra production đã cập nhật chỉ vì có merge commit.

### PR, CI, production

- GitHub API báo PR #25 **OPEN**, head `38925a9`, base `5d59369`. Tuy vậy `main` hiện là `3e6e639`, merge commit có parent thứ hai đúng bằng PR head. Đây là trạng thái mâu thuẫn; không khẳng định PR đã merge theo trạng thái GitHub.
- PR workflow #45651371114: test pass, deploy skipped. Main workflow #45641071276: tests pass, deploy step pass nhưng **production Turso bridge verification fail**. Chưa có run xác minh `main` tại `3e6e639`.
- Deployments API bị 403; production build ID hiện **unknown**. Cần xác minh production độc lập trước khi thao tác live.

| Việc | Bằng chứng / blocker |
|---|---|
| Telegram | Đã thêm chấp nhận secret cũ/mới trong giai đoạn rotate và giữ pending updates khi đăng ký webhook. Test mock pass; chưa rotate secret production, chưa chứng minh webhook → authorization → handler → `sendMessage` → nhận phản hồi thực tế. |
| Google Sheet | Trạng thái của lần `GAS_SYNC_TIMEOUT` lịch sử vẫn **unknown**; không retry/probe GAS trong lượt này. Local regression xác nhận shop update phát đúng một `FULL_SYNC` với shop đã sửa; `is_sync_sheet=NULL` được xem là bật và `false` loại dòng khỏi payload. Lỗi HTTP 503 không tự retry; explicit sync có thể tạo lại payload từ DB hiện tại, nhưng timeout cũ vẫn cần xác minh độc lập trước khi hành động. |
| Lỗi Gemini / finance_read | `finance_read` trước đây dừng batch khi 1 operation throw. Recovery local giờ trả `error.code/message` đã sanitize riêng operation, tiếp tục các operation sau và dùng status `partial`/`error`; JSON-RPC `ping` luôn độc lập DB. Test fake đúng shape 5 operations, không phải production verification. |
| Telegram trả lạc câu hỏi | Balance fast-path trước chỉ trả balance cho “txn gần nhất tài khoản VPBank và số dư”. Đã thêm nhận diện combined intent, transaction filter theo account đã resolve, trả cả số dư + giao dịch gần nhất; test VPBank loại giao dịch ngân hàng khác, không gọi AI. |
| Cấu hình Turso/D1 | `@libsql/client/web` hiện tại chuẩn hóa `libsql://` sang HTTPS transport; không thể kết luận Gemini đúng rằng phải sửa secret sang https. Không có quyền đọc Cloudflare/GitHub secret hoặc kiểm tra token expiry; không đọc/hiển thị giá trị. `wrangler.toml` khai báo D1 `DB`, local schema có migration 09 nhưng deployed D1 schema chưa được kiểm tra. |
| Cashback/cap | Có migration `09_add_cashback_entry_mode` và attribution real theo transaction/card/cycle; migration chưa áp dụng live, legacy giữ `unknown`. Khi gặp installment non-VIB (kể cả `subtype='installment'` không có notes), API hiện giữ estimate, cap còn lại và min-spend status của cycle ở `null` nếu aggregate cũ không thể tái tính; test nhiều thẻ/kỳ pass. Đây là trạng thái unknown, không phải sửa aggregate. Savings interest chưa có allocation nên giữ null. |
| Obsidian/TPBank | Path và preview/confirmation guard được siết; không ghi Vault. Đã bỏ rate TPBank chưa có chứng cứ; cả 8 rule vẫn chưa được xác minh. |
| Kiểm thử | Hai regression mới (Sheet shop-update/replay sau HTTP 503; cashback installment subtype không notes, nhiều thẻ/kỳ) pass; full Worker suite **315/315**; Python snapshot **1/1**; Wrangler dry-run pass. Lần chạy đầu bị ảnh hưởng bởi Wrangler workers mồ côi từ lượt test trước; sau khi dừng đúng PID, full suite sạch pass. Đây không xác minh deployed D1 hay production. |
| Phạm vi an toàn | Branch local `copilot/phase5d-evidence-recovery` từ `main` `3e6e639`; chưa commit/push hoặc deploy follow-up, không migration live, không GAS/Vault write. Dashboard snapshot không bị sửa. |

### Tiếp tục

> Xác minh production build ID/deploy trước; chẩn đoán Telegram end-to-end và rotate secret chỉ khi có quyền, giữ pending updates và không in secret. Đọc Sheet độc lập sau timeout, không gọi GAS trong lượt kiểm chứng. Đối soát cap non-VIB và savings allocation bằng dữ liệu có chứng cứ; chưa biết thì null. Hoàn tất đối chiếu đủ TPBank rules và review Vault upsert trước mọi write. Giữ snapshot ngoài scope. Cập nhật trạng thái theo bằng chứng, không đánh dấu Phase 5D done khi còn blocker.

## 11. Handover 2026-12-01 — Sprint 8 Vision Router + Telegram Draft Intelligence

### Production đã xác minh

- Build Bridge production: `162e32792fb296ea4e488a821f0b4f780c72d0f2` (`x-finance-build-id` từ live MCP sau apply), backend `turso`, không fallback. MCP giữ **47 tools**, fingerprint **`fnv1a-729ebfd6`**.
- Sprint 8A/8B đã live qua `#56 → #60`; Phase 8Y được merge/deploy qua [#64](https://github.com/namnt888/finance-manage-ag/pull/64). Viewer private phát hành riêng qua [#65](https://github.com/namnt888/finance-manage-ag/pull/65), không đổi build Bridge khi chỉ deploy viewer/docs.
- Vision Router: Cloudflare Workers AI trước, Gemini/OpenRouter/Mistral fallback; Cloudflare chậm hơn 7s thì hedge Gemini, tối đa 15s/provider và tổng 22s.
- OCR hai bước trên Workers AI: Vision OCR → text model JSON. Đã xử lý Meta license `agree`, model retired, output dạng `response`/`choices`, Telegram `photo`/image `document`, retry tải file và Markdown escape.
- Parser không hardcode layout một bank: đọc bill/noti/phiếu chuyển theo nhãn ý nghĩa. Số TK database không đưa vào prompt; STK thấy trong ảnh chỉ được đối chiếu deterministic trong Worker với Live DB `account_number`/`bank_number`.
- Draft intelligence đã live: auto category theo lịch sử 400 transaction mới nhất, recent account, match balance, chọn người, cho mượn/thu nợ, đảo thu/chi, picker và HMAC approval 5 phút. Không write trước `✅ Ghi DB`.
- Phiếu chuyển khoản giữa tài khoản nội bộ: khớp duy nhất STK nguồn/nhận → auto suggest `Internal Transfer` (ví dụ `Vcb Salad → Vcb Digi`). Nếu mơ hồ → picker riêng nguồn/nhận + nút `🔄 Tài khoản khác` + `📋 Copy lệnh`; copy command không thay đổi pending approval hoặc Live DB.
- CI deploy xanh sau sửa fixture date drift (`2026-11-29`); `bridge-upgrade` không còn bị ngày chạy làm vỡ production deploy.

### Phase 8Y đã phát hành — đúng phạm vi được duyệt

- Model dùng role tính từ `parent_id` + `bank/savings`, không đổi DB enum/schema; Bank ↔ Yield tạo đúng hai leg `Internal Transfer` reciprocal, không tạo expense/helper dư hoặc income bù. Chi thật bên ngoài là giao dịch riêng.
- User đã duyệt merge và ghi production sau review riêng. Full SQL backup được khôi phục local: **23 bảng, 3 trigger**, schema/counts/integrity/FK và own/family balances khớp; backup, UUID manifest và receipts giữ private ngoài git.
- Đã apply **29 nhóm chuẩn hóa trung tính số dư + 1 correction chỉ rút hũ ngày 21/11**: 30 cặp canonical, 61 row update, không insert/delete transaction row. Root dư được hủy mềm, giữ UUID/audit; correction dùng balance projection đã duyệt, không bỏ invariant.
- Postcheck bằng DB: **0 pending**, một correction đã hoàn tất; kiểm tra trong transaction apply báo **0 malformed**. Live MCP xác nhận backend/build và balances; sealed rows và **3 sự kiện cũ deferred giữ nguyên/chưa đối soát**. Không gọi đây là hoàn tất toàn bộ đối soát lịch sử; không apply lại migration hay tự sửa ba ngoại lệ.
- Viewer private đã deploy và smoke pass: thiếu auth trả 401 cho HTML/snapshot, có auth đọc được master Gemini và cả ba trang Yield. [Run phát hành viewer](https://github.com/namnt888/finance-manage-ag/actions/runs/46635124056). Không bật public Pages.
- Đăng nhập [viewer](https://finance-manage-ag.namnt05.workers.dev/) trước, rồi mở [Yield overview](https://finance-manage-ag.namnt05.workers.dev/#dashboards/04-Yield-Pockets), [VPBank Premier](https://finance-manage-ag.namnt05.workers.dev/#accounts/yield-pockets/vpbank-premier), [MSB Saving](https://finance-manage-ag.namnt05.workers.dev/#accounts/yield-pockets/msb-saving), [Shinhan Premier](https://finance-manage-ag.namnt05.workers.dev/#accounts/yield-pockets/shinhan-premier). Số dư phải lấy Live DB; thống kê snapshot có giới hạn, không phải báo cáo lịch sử đầy đủ.
- Gemini: [master](skills/SKILL.md) là file duy nhất cần `@` mỗi chat; master + **17** skill `skills/<domain>/<skill-name>/SKILL.md` phải được upload sẵn vào Knowledge của cùng Gem. Route bằng frontmatter `name` duy nhất; repo không tự cập nhật Knowledge đã upload. MBB/VIB templates và engine đã có, không triển khai lại.

### Kết quả test gần nhất

- Local Worker **420 pass**, loại đúng một test fallback do cổng 8792 đang bị chiếm; Python migration **20 pass**. Có tests correction/replay, sealed/genuine expense rejection, tampered resolution/balances và rollback atomic khi postcondition sai.
- PR/main CI xanh, architecture và contract giữ nguyên; [Bridge deploy + production MCP smoke](https://github.com/namnt888/finance-manage-ag/actions/runs/46633281614) pass. Build/primary/no-fallback và số dư correction đã được kiểm tra lại qua live facade.
- Private viewer Wrangler dry-run và live auth/content smoke pass. Lần smoke đầu gặp 401 sau khi set secret; kiểm tra độc lập sau đó trả 200, rerun deployment thành công. Không có retry financial write.

### Không đổi ở Sprint 8

- Giữ MCP 47 tools và registry fingerprint hiện tại.
- Không thêm SQL vào `telegram/` hoặc `http/routes/`; mọi Live DB read qua `telegram_reads` dependency.
- Không log ảnh, data URI, STK, API key. Không để model tính số dư/chênh lệch.
- `balance_snapshot` vẫn read-only intent; chưa triển khai đối soát app balance với Live DB.

### Việc tiếp theo: Phase 8C → 8D (8Y đã hoàn tất phạm vi được duyệt)

1. **8C — Balance snapshot read-only reconciliation**
   - Bắt đầu tại [Sprint 8 PLAN, Phase 8C](plans/sprint-8-samsung-vision-router/PLAN.md#phase-8c--balance-snapshot-read-only--image-draft-idempotency-after-8y), tạo branch riêng từ `main`; không làm lại 8A/8B/8Y hoặc chạy lại apply.
   - Parse `balance_after` + `account_name/matched_account_id` nhưng không tạo transaction.
   - Query deterministic Live DB balance theo đúng account và semantics own/family; render `Khớp` hoặc `Lệch X ₫`. Ba ngoại lệ cũ không được coi là đã reconcile hay tự tạo opening adjustment.
   - Chỉ khi lệch: lấy evidence hẹp (transaction gần nhất sau checkpoint, pending, cùng số tiền trong 7 ngày) và nút `📝 Tạo nháp giao dịch bù`; draft vẫn phải `✅` mới ghi.
   - Test tuyệt đối: no ledger SQL write, no `Balance Adjustment`, no audit row, no Sheet sync.
2. **8C.1 — Image idempotency**
   - Gắn stable `idempotency_key = img:<sha256>` cho draft/confirmed submit; share cùng ảnh không ghi đôi.
   - Test retry timeout dùng lại cùng key và xác nhận approval fingerprint-bound/versioned.
3. **8D — HTTP Shortcuts + E2E**
   - Hoàn thiện `/webhook/samsung` `push_telegram:true`, share/crop/Telegram E2E, approval expiry 5 phút và duplicate image.
   - Verify `/mcp initialize` build ID = merge SHA; Telegram image real test dùng 1 ảnh giao dịch và 1 balance snapshot.
4. **8D.1 — Observability/provider resilience**
   - Giữ model catalog tách rời code; test retired model `5028/5007`, license `5016`, provider timeout và hedged winner.
   - Không thêm provider/model secret vào docs hoặc Telegram errors.

### Resume prompt cho chat tiếp theo

```text
Tiếp tục Sprint 8 từ Phase 8C, không làm lại 8A/8B/8Y. Đọc AGENTS.md, CLAUDE.md, HANDOVER-MEMORY.md mục 11, plans/sprint-8-samsung-vision-router/PLAN.md và release status trong PHASE-8Y-YIELD-POCKETS.md. Bridge production build 162e32792fb296ea4e488a821f0b4f780c72d0f2, Turso primary không fallback, 47 tools/fingerprint fnv1a-729ebfd6; kiểm tra lại trước khi kết luận. 8Y đã merge/deploy và apply 30 cặp trong phạm vi được duyệt; ba sự kiện lịch sử deferred giữ nguyên, không chạy lại migration. Tạo branch từ main; làm balance_snapshot read-only với own/family semantics, diff deterministic/evidence hẹp và stable image idempotency. Không ghi ledger/audit/Sheet/Balance Adjustment từ ảnh số dư; draft riêng vẫn cần preview/approval. Verify architecture, idempotency/expiry/no-write tests, PR/deploy và build ID; 8D E2E làm sau 8C. MBB/VIB engine/templates đã có, không rebuild.
```

## 12. Handover 2026-12-01 — 8C deployed, 8D underway

- User duyệt merge [#67](https://github.com/namnt888/finance-manage-ag/pull/67); [deploy run](https://github.com/namnt888/finance-manage-ag/actions/runs/46660311862) xác nhận build `221f9fa729ac9a81ca0a1affd21b64ba81ea82c1`, Turso primary không fallback, 47 tools/fingerprint `fnv1a-729ebfd6`. Hai bước migration optional đều skipped.
- 8C: ảnh số dư chỉ đối soát read-only, own/family không đoán; lệch có evidence và draft riêng cần approval. Chống trùng bằng hash bytes sau decode, không bảo đảm ảnh crop/nén lại. HTTP từ chối URL ảnh từ xa; `push_telegram` nhận `image_base64`.
- E2E ảnh thực trên production và share target trên điện thoại chưa xác minh; không tự ghi giao dịch thật để test. Phase 8Y giữ ba ngoại lệ deferred, không apply lại migration.
- Bộ upload Gemini: [master 8 file](skills/finance-os-gemini-upload/SKILL.md), tạo từ 17 nguồn bằng `python3 scripts/build_gemini_upload.py`; upload cả bộ vào cùng Gem và chỉ `@` master. MBB/VIB template/engine đã có, không rebuild.

