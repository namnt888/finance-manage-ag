---
doc_type: handover_memory
project: finance-manage-ag
updated_at: 2026-11-19
active_branch: main
db_migration_commit: d82a8cd
db_backend: turso
---

# 🧠 HANDOVER MEMORY & REPOSITORY SUMMARY (`finance-manage-ag`)

Tài liệu onboarding hiện hành cho kiến trúc Zero-Code / Agent-First Finance OS.

## 0. Onboarding Reading List

Đọc theo thứ tự trước khi sửa code hoặc vận hành:

1. [README.md](README.md) — kiến trúc Turso/libSQL, Worker Bridge, Obsidian/Web UI và CLI.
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
- Research/analytics/audit read-only: xem `skills/reports/research-analytics.md` (14 tool mới, tổng 37).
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

- Tổng **37 tools** (23 cũ giữ nguyên tên/tham số/shape + 14 mới read-only): `ping`, `get_finance_database_status`, `get_finance_statistics`, `get_finance_categories`, `get_finance_shops`, `get_finance_aliases`, `get_finance_reconciliation`, `get_finance_audit_logs`, `get_finance_monthly_summary`, `get_finance_category_summary`, `get_finance_account_summary`, `get_finance_person_debts`, `get_finance_cashback_summary`, `get_finance_spending_trends`. Code: `bridges/cloudflare-worker/src/fullpower.mjs`.
- DB layer: Turso primary, timeout 10s; khi Turso lỗi chỉ **read** (SELECT/WITH/PRAGMA) fallback sang D1 (`DB_READ_FALLBACK_ENABLED`), **write fail-closed** (không bao giờ ghi D1 khi chạy Turso) → không lệch 2 DB.
- Migration `database/d1/05_add_write_reliability.sql` (đã apply Turso + D1, additive): `finance_idempotency`, `transaction_audit_log` + 3 trigger insert/update/delete trên `transactions`.
- Write tools nhận `idempotency_key`, validate amount/type/account/category; lỗi trả `error.data.error_code`.
- MCP endpoint không đổi. ChatGPT cache tool list cũ → phải Refresh/remove-add connector.
- Rollback: `npx wrangler rollback` về version trước (`ec52b6c0-d4e3-49a3-967a-681a32842742`) hoặc redeploy commit `aa5cef5`. KHÔNG drop bảng/trigger mới (additive, code cũ bỏ qua). Nếu muốn tắt audit trigger: `DROP TRIGGER audit_transactions_insert|update|delete` (không ảnh hưởng số dư).
- Test: `pnpm --dir bridges/cloudflare-worker test` (local D1 cô lập + worker giả lập Turso down để kiểm fallback).

