# Phase 2 Final Review Fix Prompt

```text
Bạn đang ở branch refactor/phase-2-ledger-isolation.

Samsung approval binding đã fix, nhưng independent review của toàn branch vẫn trả REQUEST CHANGES với 4 findings. Phase 2 chưa được merge.

## P0 — Telegram webhook authentication

- Validate Telegram webhook secret `X-Telegram-Bot-Api-Secret-Token`.
- Nếu chưa cấu hình secret, fail closed cho production webhook; chỉ cho phép fixture test qua dependency injection/test env rõ ràng.
- Restrict `TELEGRAM_CHAT_ID` / allowlisted configured chat IDs.
- `del_ok:<uuid>` không được delete chỉ dựa vào UUID client gửi.

## P1 — Approval binding

- Mỗi submit/update/delete preview tạo approval ID server-side + expiry + reviewed fingerprint/target IDs.
- Callback button phải mang approval ID.
- Handler chỉ execute khi ID == current pending action và fingerprint/payload còn khớp.
- Stale button, callback từ chat khác, action hết hạn hoặc action đã dùng phải reject/no-op; không DML.
- Samsung signed draft flow giữ nguyên.

## P1 — Linked transaction update integrity

- Resolve logical group cho transfer/yield trước update.
- Hoặc:
  - atomically update mọi leg liên quan, hoặc
  - reject structural edits to linked legs với structured error.
- Amount/account/type/date/cycle changes không được làm lệch pair/group.
- Notes-only edits có policy rõ ràng và test riêng.

## P1 — Post-commit idempotency checkpoint

- Sau atomic UPDATE/DELETE, persist completed idempotency state trước summary/GAS/receipt reads.
- Nếu post-commit summary/GAS fail:
  - trả committed receipt + warning;
  - không delete processing claim;
  - retry phải replay stored result.
- Preserve preview/no-write semantics.

## Regression tests

- Forged Telegram callback with arbitrary del UUID => unauthorized/no DML.
- Wrong chat ID/secret => reject.
- Old update/delete button after newer pending action => reject.
- Approved draft mutation => reject.
- Linked transfer expense amount update => reject or whole-group atomic update.
- Linked yield structural update => reject/atomic group.
- Inject failure in post-commit summary/GAS:
  - operation is committed once;
  - idempotency state is completed;
  - retry replays and does not mutate again.

## Verification

- Full Worker suite.
- Focused ledger/Telegram/idempotency/Samsung tests.
- Finance simulator + MCP chain.
- Wrangler dry-run.
- Architecture/caller/workflow impact.
- Live Turso writes = 0.
- Update DONE/TEST-MATRIX/IMPACT-CHECKLIST.

## Review and merge

- Commit/push fixes.
- Update PR #12.
- Chạy code-review agent read-only toàn branch diff.
- Sửa hết P0/P1.
- Chỉ merge khi trả APPROVE / no significant issues.
- KHÔNG deploy production.
```
