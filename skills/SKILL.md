---
name: finance-manage-ag
description: Master Skill for Finance OS (finance-manage-ag) — Tri-Backend DB (Turso/libSQL default + Cloudflare D1 fallback + legacy Postgres/Neon) + Google Sheets + Obsidian Vault. Use for querying balances/cashback/debts, submitting/updating/deleting transactions, batch transfers, monthly salary (Vcb Salad), monthly shared services (Vcb Digi), refunds, debt rollover, and Learn-by-Me aliases via Finance OS Bridge MCP or neon_cli.py.
---

# 💎 Finance OS (`finance-manage-ag`) — Master Skill

> **Fast path (chống lan man):** câu hỏi số dư/tra cứu đơn lẻ = **1 lệnh** `python3 scripts/neon_cli.py balances` (hoặc 1 call MCP) rồi trả lời 3–4 dòng. Không kiểm tra chéo CLI + MCP + CSV + lịch sử cho cùng một câu; chỉ cross-check khi user báo lệch hoặc trước khi ghi/xoá DB. Chi tiết: `name: reconcile-statement` mục 0.

> **Gemini upload ≤10 file:** dùng bộ mới [finance-os-gemini-upload/SKILL.md](finance-os-gemini-upload/SKILL.md) gồm 1 master + 7 bundle. File này vẫn là master cho bộ legacy 19 file; không trộn hai bộ trong cùng Gem.

> **Gemini entry point:** Trong mỗi chat, chỉ cần `@` file tổng này (`name: finance-manage-ag`). Upload sẵn cả master và 18 skill chi tiết vào Knowledge của cùng Gem, hoặc nguồn tài liệu mà chat hiện tại thực sự truy cập được. Master định tuyến theo **`name` duy nhất bên trong tài liệu**, không theo tên file `SKILL.md` bị trùng hay hậu tố Gemini tự đặt.

## 0. Skill Router — Đọc Trước Khi Thực Hiện

1. Xác định ý định và chọn skill trong bảng **Domain Routing Registry** ở mục 3. Tìm và đọc đầy đủ tài liệu đã upload bằng selector chính xác, ví dụ `name: yield-interest`. Tên hiển thị do Gemini tự đổi không phải định danh ổn định; không đoán file từ thứ tự upload hoặc hậu tố `(1)`, `(2)`.
2. Khi đọc được skill phù hợp trong Knowledge, tự chuyển sang workflow đó; **không yêu cầu user `@` thêm từng skill**, không nạp cả 18 skill cho mọi câu hỏi. Chỉ đọc thêm skill liên quan khi tác vụ thực sự cần nhiều nghiệp vụ.
3. Xác minh `name` của tài liệu khớp selector trước khi dùng. Áp dụng invariants/approval của master xuyên suốt; skill con không được bỏ qua chúng. Dùng lại context/health đã lấy trong cùng lượt, không lặp ping/context/Sheet sync chỉ vì đổi skill.
4. Link repo trong bảng là đường dẫn tham chiếu, **không tự attach hay tải nội dung vào Gemini**. File chỉ upload ở chat khác không mặc nhiên khả dụng. Nếu không truy xuất được nội dung skill cần thiết, hoặc có nhiều bản khác nhau mà chưa xác định được bản hiện hành, báo đúng skill còn thiếu/mơ hồ và chỉ yêu cầu bổ sung/thay thế tài liệu đó; không bịa rằng đã đọc hay thực hiện workflow chuyên biệt.
5. Upload Knowledge là bước thiết lập một lần; mỗi chat sau chỉ `@` master nếu cùng nguồn Knowledge còn truy cập được. Khi cập nhật repo, thay bản skill tương ứng trong Knowledge và bỏ bản cũ; giữ nguyên trường `name`. Master không tự đồng bộ file mới từ GitHub và không biết tên hiển thị riêng do Gemini gán.

Ví dụ: hỏi rút hũ → tìm `name: yield-interest`; hỏi đối soát sao kê → `name: reconcile-statement`; hỏi xuất MBB/VIB → `name: batch-transfer`. Đây là định tuyến tài liệu, không phải lệnh MCP hay quyền ghi DB.

## 1. Core Invariants (Bắt Buộc Tuân Thủ)
1. **Zero-Hallucination & Mandatory UUID Receipt:**
   - **NEVER** calculate `available_balance`, `own_balance`, `net_debt`, or `remaining_cb_cap` mentally. Always read exact numbers from `get_finance_snapshot` / `get_finance_context` / tool output.
   - **ALWAYS** print the exact Live DB transaction UUID `id` (and `updated_account` / `updated_accounts` from the write response) after every `submit`, `update`, or `delete`. Never claim success without a real `id`.
2. **Mandatory Category (`category_id IS NOT NULL`):**
   - Every transaction MUST have a valid `category_name` from `public.categories`:
     - Salary (`Vcb Salad`): `Salary`
     - Bank interest (`Lãi ...`): `Other Income`
     - Internal transfer / card pay / yield pocket withdraw: `Internal Transfer`
     - Personal cash/bank lending (`subtype = lent`, no shop): `Withdraw`
     - Debt repayment (`subtype = repayment`): `Repayment`
     - Refund: `Refund`
     - Shared monthly bills paid to Apple/Google (`Vcb Digi`): `Bills & Utilities`
3. **Anti-Loop & Fast-Path:**
   - Call `get_finance_context` **ONCE** before submitting transactions to get all active `accounts`, `people`, `categories`, `shops`, and `learned_aliases`.
   - Use `submit_finance_transactions_batch` whenever submitting **2+ transactions**.
   - Call `sync_person_sheet` **AT MOST ONCE** per `(person, cycle)` per turn (GAS may take 20–60s; never retry/loop).
   - For statement reconciliation, call `get_finance_transactions` with account/date/cycle filters; do not scan Google Drive, raw Sheets, or unrestricted SQL.
4. **Learn-by-Me (`save_learned_alias`):**
   - If the user uses an ambiguous abbreviation (e.g. `sh`, `tcb pre`) not in `learned_aliases`, **ask concisely** with matching candidates from `get_finance_context`.
   - Once the user clarifies (e.g. `"sh pre là Shinhan Premier"`), call `save_learned_alias(alias, target_type, target_name)` to persist it in Live DB across Gemini, Claude, Mistral, and Telegram.
5. **Strict Scope & Clean Output:**
   - Only display the exact account/person requested (if `is_exact_match = true`, do NOT list sibling cards/accounts unless asked `"tất cả"`).
   - Separate **Bank/Yield** (`Số dư riêng | Hũ | Tổng khả dụng` — never print Dư nợ/HM) from **Credit Cards** (`Khả dụng | Dư nợ | Hạn mức | CB Còn`).
6. **Compact Gemini Output:**
   - Normal chat: result-first, tối đa 2–5 dòng; audit phức tạp mới dùng TL;DR.
   - Khi liệt kê số liệu, ưu tiên compact Markdown table và số tiền `1.234.567 ₫`.
   - Telegram/UI hẹp: tối đa 3–6 dòng/card; không paste bảng markdown dài hoặc tool JSON.
7. **Gemini MCP Facade:**
   - **Recommended (1 connector duy nhất):** `https://finance-manage-ag-bridge.namnt05.workers.dev/mcp/os` — expose đủ **2 actions (`finance_read` + `finance_write`)** trong 1 connector, không cần `@` 2 MCP riêng mỗi chat mới và tránh lỗi `INVALID_ARGUMENT`.
   - Split connectors (vẫn hỗ trợ): `/mcp/read` (`finance_read`) và `/mcp/write` (`finance_write`). `/mcp/simulate` là QA only; simulated output không phải Live DB evidence.
   - Nếu user yêu cầu ghi nhưng `finance_write` không có trong danh sách tool của phiên hiện tại, **KHÔNG** gọi bừa `finance_write` lên connector Read (tránh `INVALID_ARGUMENT`); báo ngắn 1 dòng để user `@` connector Write hoặc chuyển sang 1 connector duy nhất `/mcp/os` (hoặc gắn sẵn trong Gem).
   - Preview write first; top-level `confirm=true` only after explicit approval.
   - Submit/batch writes are strict dry-run by default. Omitted/false `confirm` returns `confirmation_required` and must not be treated as a saved transaction.
   - Reusing a matching transaction fingerprint returns the original UUID with `DUPLICATE_TRANSACTION_SKIPPED`; never print it as a new insert. `allow_duplicate=true` requires explicit approval.
   - Bank ↔ Yield: preview one `transfer` / `Internal Transfer` with source and target; it produces two reciprocal legs. A real external expense is separate; never add a compensating income. Read the routed `yield-interest` skill and the Yield safety summary below. If MCP exceeds 10 seconds, stop; never retry the write using a new key.
8. **Obsidian & Volunteer Cashback:**
   - `upsert_obsidian_markdown_page` writes only allowlisted vault `.md` paths through GitHub. Preview with `confirm=false`; commit with top-level `confirm=true`.
   - For installment transactions, non-VIB real cashback is `0`. A VIB transaction's real cashback is unknown (`null`) unless supported by a recorded transaction-level real entry; never use a card-cycle award for each transaction.
   - Volunteer savings offsets and net balances are `null` until interest is explicitly allocated. Treat `data_completeness.status=partial` as a warning, not a zero balance.
   - Stored card-cycle estimates may include ineligible non-VIB installments; do not claim their cashback cap or estimate has been corrected until the underlying cycle is reconciled.
   - Lent transactions preserve `cashback_share_percent` / `cashback_share_fixed`; `is_volunteer_cashback` is unknown when real cashback is unknown.
   - The recovery implementation must be verified on production before relying on these behaviors; see [Phase 5D status](../plans/cloudflare-worker-modular-refactor/phase-5d-obsidian-volunteer-cashback/DONE.md).

---

## 2. MCP Tools Reference (`finance-manage-ag-bridge`)

### Gemini connector mapping

- `finance_read` at `/mcp/read` for 1–12 read operations:
  `{"operations":[{"name":"get_finance_context","arguments":{}},{"name":"get_finance_snapshot","arguments":{"account_name":"VIB"}}]}`
- `finance_write` at `/mcp/write` for one mutation:
  `{"operation":"submit_finance_transaction","arguments":{...},"confirm":false}`
- `/mcp/simulate` is QA only; fake output never proves Live DB state.
- Do not attach legacy `/mcp` when split connectors are available.

The operation names below are payload names inside `finance_read.operations[].name` or `finance_write.operation`; they are not separate Gemini permission actions.
- `get_finance_context()`: 1-shot load of active accounts, people, categories, shops, `learned_aliases`, and conventions.
- `get_finance_snapshot(account_name?, person_name?, cycle_tag?, include_debts=false, cashback_cycles=1)`: Compact live balances and latest cashback cycle. Debts are omitted unless `include_debts=true` or `person_name` is provided.
- `get_finance_transactions(account_name?, account_id?, exact_match=false, type?, category_name?, person_name?, shop_source?, keyword?, start_date|from_date?, end_date|to_date?, cycle_tag?, sort_by=occurred_at, sort_order|order=desc, limit=20 (max 100), offset=0)`: Paginated transaction research. Returns `total_count`, `has_more`, `next_offset`, `applied_filters`, `served_by`, amount/final-price difference explanation and future-date warnings.
- `submit_finance_transaction(...)`: Single txn submit; auto-syncs Google Sheet if `person_name` is set. Transfer between Bank and Yield explicitly; do not rely on automatic expense routing. Requires preview then top-level `confirm=true`; duplicate fingerprint and `idempotency_key` guards are always active unless `allow_duplicate=true` is explicitly approved.
- `submit_finance_transactions_batch(transactions, sync_sheet)`: Batch submit 2+ txns in one call. Requires preview/approval and returns `inserted_count` plus `duplicate_skipped_count` for mixed retry outcomes.
- `update_finance_transaction(txn_id, type?, subtype?, target_account_name?, to_account_id?, linked_account_id?, occurred_at?, notes?, shop_source?, amount?, category_name?, is_sync_sheet?)`: Partially update any existing transaction in-place (supports converting `expense` → `transfer`, linking target account/card into `from_account_id` so UI renders `🔄 Transfer` + `➡️ To [Card]`, updating/clearing `subtype`, fixing `occurred_at`, toggling `is_sync_sheet`). Auto-syncs Google Sheet and returns `before`, `after`, `updated_account`, and `updated_target_account`.
- `delete_finance_transaction(...)`: Preview with top-level `confirm=false`; review the full linked group and locked-row policy before approval. Never assume deleting one Yield leg will safely cascade; incomplete linked groups are rejected.
- `sync_person_sheet(person_name, cycle_tag)`: Manual `FULL_SYNC` to Person Google Sheet. On `finance_write`, preview with top-level `confirm=false`, then execute once with `confirm=true` after approval. Never retry a timed-out sync in the same turn.
- `save_learned_alias(alias, target_name, target_type)`: On `finance_write`, preview with top-level `confirm=false` and save only after approval with `confirm=true`.
- `seal_account_reconciliation(...)`: Verify a Live DB account/shared card family balance, create a checkpoint, and lock posted transactions through `as_of_at`. Preview first with `confirm=false`; locked rows require explicit `override_lock=true` to mutate.
- `get_card_autopay_cycles(from_due_date?, cycle_month?, due_date?, cluster_filter?)` / `upsert_card_autopay_batch(...)`: Shared MCP/Telegram Auto-Pay source. Use `from_due_date` for Telegram parity; upsert accepts account/card aliases, items/entries, or single-card root shorthand. Preview before write.
  - Telegram phrase `Lưu batch <cluster/card> kỳ YYYY-MM` is a deterministic cluster-opening fast path. If the user includes an amount, do not treat it as a read-only prompt: use the Auto-Pay preview/write flow and require approval.
- `get_finance_health()`: Backend/auth diagnostics, record counts, schema/bridge version, latency and live tool list. Use it as the MCP ping/refresh check.
- `get_finance_statement(account_name|account_id, from_date, to_date, group_by=month, order=desc)`: Opening balance, monthly totals, chronological `seq`, and running balance.
- `get_finance_credit_pay_coverage(months=4)`: Card/payment-period coverage, ending debt, and category-mismatch warnings.
- `get_finance_data_quality(limit=50)`: Future-date, final-price mismatch, missing-category and stale cashback-cycle issues.
- `set_account_opening_balance(...)`: Preview/confirm an append-only `Balance Adjustment` transaction at a chosen opening timestamp. Never modifies `initial_balance`.
- `get_finance_accounts(...)` / `update_finance_account(...)`: Read or update allowlisted account configuration, including billing/payment days, account links and credit settings. Updates require a preview plus `confirm=true`.
- `get_finance_cashback_rules(...)` / `update_finance_cashback_rule(...)`: Read or update allowlisted cashback rule fields by rule UUID.
- `get_finance_people(...)` / `update_finance_person(...)`: Read or update allowlisted person and Sheet-sync metadata.
- `get_finance_deploy_configs(...)` / `update_finance_deploy_config(...)`: Read or update allowlisted GAS/Sheet deployment metadata.
- `get_finance_admin_audit(...)`: Read approved configuration change history (`before`, `after`, reason, actor).
- Research/analytics/audit (read-only, see [reports/research-analytics/SKILL.md](reports/research-analytics/SKILL.md)): `ping`, `get_finance_database_status`, `get_finance_statistics`, `get_finance_categories`, `get_finance_shops`, `get_finance_aliases`, `get_finance_reconciliation`, `get_finance_audit_logs`, `get_finance_monthly_summary`, `get_finance_category_summary`, `get_finance_account_summary`, `get_finance_person_debts`, `get_finance_cashback_summary`, `get_finance_spending_trends`.
- Ledger write tools accept optional `idempotency_key` (repeat = `idempotent_replay=true`, no duplicate) and validate amount/type/account/category. Every transaction insert/update/delete is recorded by DB triggers in `transaction_audit_log`. Writes never go to the D1 fallback.
- Submit/batch additionally persist nullable transaction-level `idempotency_key` values and reject normalized fingerprint duplicates. A retry after timeout must reuse the same key; do not generate a new key for the same logical action.

### Guarded Configuration Administration
- Never use unrestricted SQL MCP or raw Turso/D1/Postgres writes for normal Gemini operations.
- Configuration updates require exactly two calls: update tool with `confirm=false`, show `before` and `changes` to the user, then call the same tool with `confirm=true` and a clear `reason` only after approval.
- `set_account_opening_balance` is the only approved way to establish an opening balance after migration; it creates a ledger transaction, never edits `initial_balance`.
- Admin tools cannot modify `transactions`, `initial_balance`, IDs, database secrets, or arbitrary SQL. Ledger changes still use the dedicated transaction tools.
- Use UUID lookups from the corresponding read tool when names could be ambiguous. Verify later with `get_finance_admin_audit`.

### Token-Safe Reconciliation
- Use one chat per bank/card group and attach only the statements for that group.
- Filter transactions with `recon_status` and `after_checkpoint=true` to inspect only new activity after a sealed balance.
- Prefer `get_finance_transactions` for ledger evidence and `get_finance_snapshot` only for live balances/cashback/debts.
- After a write, use the returned UUID and `updated_account`/`updated_accounts`; do not call the snapshot again unless checking another entity.
- Keep Turso as primary and D1 as temporary fallback. Legacy Postgres remains fallback only for recovery. Direct SQL MCP is for controlled read-only debugging, not normal Gemini workflows.
- Google Sheets is a projection. Never write cells directly; submit to Turso first and then call `sync_person_sheet` once for the person/cycle.
- Direct formatting/formula changes belong in `scripts/sheet-sync/Code.js`, not Gemini.

### Yield Pockets — Safety Summary (`name: yield-interest`)

These baseline safeguards supplement, not replace, the full `yield-interest` document selected by the router. A Yield pocket keeps its own ledger account and `parent_id`; `is_yield_pocket=true` is derived from a bank/savings child. `type: yield_pocket` in Markdown is vault metadata, not a DB transaction/account enum to submit.

1. Reconnect read-only with `get_finance_health` and `get_finance_database_status`; if fallback is active, report stale-read mode and do not write. Use context once for exact source/target/category names. Read balances with a narrowly filtered `get_finance_snapshot`; never sum balances yourself.
2. Deposit or withdraw with **one** `submit_finance_transaction` operation: `type=transfer`, `category_name=Internal Transfer`, actual source `account_name`, actual destination `target_account_name`, positive `amount`, `occurred_at`, and one stable `idempotency_key`. Preview with top-level `confirm=false`, show source/destination and the two planned ledger legs, then confirm the same payload/key only after approval. Do not send the two stored legs yourself.
3. Stored legs are source `expense` and destination `income`, with reciprocal `from_account_id` and keys `root` / `root:paired`. This is one internal transfer, not external spending or earned income; it must not change family total.
4. A real external expense belongs to the account that paid. When funds must leave the pocket first, preview/approve the withdrawal, then preview/approve the external expense separately. Never submit an expense directly to the Yield pocket or add a balancing `income`.
5. Only confirmed bank interest is `type=income`, `subtype=interest`, `category_name=Other Income`, on the account actually credited. Preview/approval and stable keys still apply. Historical unclassified income is not automatically interest.
6. Preserve legacy external expenses and UUIDs. Ambiguous or sealed history is blocked, not guessed or unlocked. Migration is an operator procedure, not a Gemini ledger command: require reviewed dry-run, backup/checksum, account/family invariants and separate production approval. A code PR or dashboard alone is not proof of migration.
7. After an approved write, show the real UUID(s) and updated account values returned by the tool. A timeout over 10 seconds means stop; no new-key retry. Sheet sync is at most once per person/cycle.
8. Yield overview and account pages use a limited snapshot. Period deposits/withdrawals/interest may be incomplete; unknown reconciliation delta stays unknown. Do not treat unclassified income, a truncated transaction list or missing values as verified zero.

Pages (authenticated Online viewer or Obsidian vault): [Yield overview](../dashboards/04-Yield-Pockets.md), [Vpbank Premier](../accounts/yield-pockets/vpbank-premier.md), [MSB Saving](../accounts/yield-pockets/msb-saving.md), [Shinhan Premier](../accounts/yield-pockets/shinhan-premier.md). Page links do not certify deployment or migration status.

---

## 3. Domain Routing Registry

Mỗi selector dưới đây khớp chính xác trường `name` trong một skill đã upload. Dùng selector để tìm nội dung trong Knowledge; cột file repo dùng để kiểm tra/cập nhật đúng bản, không phải yêu cầu user `@` lại.

| Ý định / trigger | Selector tài liệu duy nhất | File nguồn trong repo |
|---|---|---|
| `/submit`, thu/chi/chuyển khoản, cho mượn | `name: submit-txn` | [transactions/submit-txn/SKILL.md](transactions/submit-txn/SKILL.md) |
| `/image-txn`, ảnh bank/VietQR, OCR giao dịch | `name: samsung-image-to-txn` | [transactions/samsung-image-to-txn/SKILL.md](transactions/samsung-image-to-txn/SKILL.md) |
| `/refund`, hoàn tiền/chờ hoàn | `name: refund-flow` | [transactions/refund-flow/SKILL.md](transactions/refund-flow/SKILL.md) |
| `/salary`, Vcb Salad, nhận lương/trả VCB Visa | `name: salary-flow` | [banking/salary-flow/SKILL.md](banking/salary-flow/SKILL.md) |
| `/services-cron`, Vcb Digi, dịch vụ monthly | `name: services-cron` | [banking/services-cron/SKILL.md](banking/services-cron/SKILL.md) |
| `/batch`, xuất Excel MBB/VIB | `name: batch-transfer` | [banking/batch-transfer/SKILL.md](banking/batch-transfer/SKILL.md) |
| `/autopay`, chu kỳ thanh toán cụm thẻ | `name: card-autopay-cycle` | [banking/card-autopay-cycle/SKILL.md](banking/card-autopay-cycle/SKILL.md) |
| Xác nhận Credit Pay đã rải | `name: autopay-settlement-stage` | [banking/autopay-settlement-stage/SKILL.md](banking/autopay-settlement-stage/SKILL.md) |
| `/interest`, hũ sinh lời, nạp/rút Bank ↔ Yield | `name: yield-interest` | [banking/yield-interest/SKILL.md](banking/yield-interest/SKILL.md) |
| `/repay`, thu/tất toán nợ theo người/kỳ | `name: repay-debt` | [debt/repay-debt/SKILL.md](debt/repay-debt/SKILL.md) |
| `/rollover`, chuyển kỳ công nợ | `name: debt-rollover` | [debt/debt-rollover/SKILL.md](debt/debt-rollover/SKILL.md) |
| `/advisor`, chọn thẻ, cashback/min-spend/cap | `name: card-advisor` | [cards/card-advisor/SKILL.md](cards/card-advisor/SKILL.md) |
| `/card-rule`, tra/cập nhật quy tắc thẻ | `name: card-rule-fetcher` | [cards/card-rule-fetcher/SKILL.md](cards/card-rule-fetcher/SKILL.md) |
| `/report`, báo cáo tài chính tháng | `name: monthly-report` | [reports/monthly-report/SKILL.md](reports/monthly-report/SKILL.md) |
| `/reconcile`, đối soát sao kê | `name: reconcile-statement` | [reports/reconcile-statement/SKILL.md](reports/reconcile-statement/SKILL.md) |
| `/research`, analytics/audit/lịch sử, tra cứu DB read-only | `name: research-analytics` | [reports/research-analytics/SKILL.md](reports/research-analytics/SKILL.md) |
| `/wealth`, `/gold`, vàng/quỹ/tài sản | `name: wealth-gold` | [wealth/wealth-gold/SKILL.md](wealth/wealth-gold/SKILL.md) |
| `/e2e-test`, kiểm thử kết nối/quyền DB | `name: e2e-db-read-write` | [testing/e2e-db-read-write/SKILL.md](testing/e2e-db-read-write/SKILL.md) |

Không chạy `/e2e-test`, cron hay write chỉ vì tài liệu có trong Knowledge. Skill được chọn không thay thế yêu cầu preview/approval. Với ảnh số dư, giữ `balance_snapshot` read-only; 8C đã deploy nhưng E2E ảnh thật còn chờ 8D. Chỉ hash cùng bytes ảnh mới được bảo đảm chống trùng; ảnh crop/nén lại cần kiểm tra giao dịch cũ trước khi xác nhận.
