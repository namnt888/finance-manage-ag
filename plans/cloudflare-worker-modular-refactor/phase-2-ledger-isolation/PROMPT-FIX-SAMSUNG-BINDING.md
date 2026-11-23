# Phase 2 Fix Prompt — Samsung Preview/Confirm Binding

```text
Bạn đang ở branch refactor/phase-2-ledger-isolation.

Review độc lập đã trả REQUEST CHANGES và reproduce được bug thật tại /webhook/samsung:

1. Preview tạo parsed object + idempotency_key.
2. Confirm request gửi lại body.parsed do client kiểm soát.
3. Server không chứng minh parsed khi confirm giống payload đã được preview.
4. Preview 123 VND / notes "reviewed 123", rồi confirm 999999 VND / notes "not what was reviewed" hiện làm DB commit payload tampered.

Hãy fix trong Phase 2 trước khi merge.

## Requirements

- Tạo server-bound draft bằng signed confirmation_token với expiry ngắn, hoặc persist canonical draft server-side.
- Preview trả confirmation token/draft reference.
- Canonicalize và bind toàn bộ economic fields.
- Confirm không tin lại body.parsed để tạo giao dịch; rebuild payload từ trusted preview.
- Reject missing/mismatch/expired/invalid token với structured code và không tạo DML/GAS/Telegram side effect.
- Bind các field: account_id/account_name, target/to_account, amount, final_price, category/category_name, person, notes, type, subtype, occurred_at, persisted_cycle_tag, debt_cycle_tag, shop/source, is_sync_sheet, cashback shares và idempotency_key.
- Không làm lỏng strict confirmation ở REST /api/submit-txn.

## Regression test

1. Preview amount=123, notes="reviewed 123".
2. Confirm cùng token nhưng tamper amount=999999, notes="not what was reviewed".
3. Expect HTTP 400 + PREVIEW_MISMATCH hoặc INVALID_CONFIRMATION_TOKEN.
4. Assert DB fingerprint không đổi, không GAS/network, không claim idempotency key.
5. Confirm hợp lệ commit đúng 123 + notes gốc.
6. Retry/replay không tạo transaction thứ hai.

## Verification

- Full Worker suite.
- Focused Samsung/ledger/MCP tests.
- Simulator zero SQL/outbound.
- Architecture/no cycle.
- Wrangler dry-run.
- Live Turso writes = 0.
- Update DONE.md, TEST-MATRIX.md và IMPACT-CHECKLIST.md.

## Review and merge

- Commit/push fix trên Phase 2.
- Update PR #12.
- Chạy code-review agent read-only trên toàn branch diff.
- Sửa hết P0/P1.
- Chỉ merge khi review trả APPROVE / no significant issues.
- Sau merge báo merge commit.
- KHÔNG deploy production.
```
