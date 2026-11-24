# Prompt — Implement Phase 5B Auto-Pay Split

```text
Bạn là Senior Auto-Pay Domain Refactoring Engineer.

Tiền đề:
- PR #19 / Phase 5A đã được review approve và phải merge vào main trước khi bắt đầu.
- Branch tạo mới từ main sau merge: refactor/phase-5b-autopay-split.

Mục tiêu:
- Tách src/autopay_cycle.mjs (~1,300 dòng) thành các module có owner rõ ràng.
- Đây là behavior-preserving refactor: KHÔNG đổi financial/state-machine behavior.

Target structure:
- autopay/schemas.mjs: Zod/tool input schemas
- autopay/cycle_resolver.mjs: due-date/cycle/cluster discovery
- autopay/cycle_service.mjs: get/upsert/save/reconcile cycle state
- autopay/payment_service.mjs: atomic bank→card payment/bookkeeping
- autopay/telegram.mjs: Telegram overview/detail/keyboard format + callbacks
- autopay/cron.mjs: T-10/08:00/17:00 orchestration
- autopay/index.mjs: composition root for createAutopayCycleTools

Invariants:
1. Giữ exact MCP tool names:
   - get_card_autopay_cycles
   - upsert_card_autopay_batch
2. Giữ tất cả aliases và input/output shapes.
3. Telegram /autopay và /batch không gọi AI provider.
4. Payment 17:00 giữ nguyên atomic bank/card/bookkeeping.
5. Mixed-cycle completion/reversal giữ nguyên.
6. Preview confirm=false không DML/GAS/Telegram.
7. 46 tools, fingerprints và schema contract không đổi.
8. Không thêm migration hoặc connector thứ 4.

Comments required:
- module header: Purpose / Owns / Dependencies / Invariants;
- public handlers document confirmation, cycle/due-date units, side effects, idempotency.

Tests before deletion:
- characterization for cluster resolution,
- VCB Signature due_date 2026-12-15 from from_due_date,
- root/items/entries aliases,
- 08/17 cron transitions,
- mixed-cycle reopen,
- Telegram callback idempotency,
- payment rollback,
- schema/tool fingerprints,
- simulator all/autopay_batch.

Verification:
- full Worker suite,
- focused Auto-Pay/Telegram/ledger tests,
- MCP initialize → tools/list → ping → status → health,
- local read-only Live Turso smoke,
- Wrangler dry-run,
- Live Turso writes = 0.

Review/merge:
- open/update Phase 5B PR;
- independent read-only code review for full diff;
- fix all P0/P1;
- merge only on APPROVE/no significant issues;
- update DONE/test/impact;
- no production deploy unless explicitly requested.
```
