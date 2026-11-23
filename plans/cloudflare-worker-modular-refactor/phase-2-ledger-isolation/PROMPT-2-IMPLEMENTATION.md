# Prompt 2 — Phase 2 Implementation

```text
Bạn là Senior Finance Ledger Refactoring Engineer.

Thực thi Phase 2 theo:
- Branch: refactor/phase-2-ledger-isolation từ main mới nhất
- Spec: plans/cloudflare-worker-modular-refactor/phase-2-ledger-isolation/README.md
- Test: TEST-MATRIX.md
- Impact: IMPACT-CHECKLIST.md
- Completion: DONE.md

Quy tắc bất biến:
1. Đây là move-only refactor, không thêm feature tài chính.
2. Không đổi schema, MCP tool names, schemas, response shapes, UUID receipt, duplicate warning code, math hoặc Telegram/Auto-Pay behavior.
3. `confirm !== true` không được tạo SQL DML, GAS call hoặc Telegram side effect.
4. Turso primary; D1 read fallback only khi Turso là primary. Writes fail closed.
5. Transfer/yield/batch giữ atomicity; duplicate/idempotency giữ nguyên.
6. Locked reconciled transaction vẫn bị chặn update/delete trừ override rõ ràng.
7. Mọi module/function phải có Purpose/Owns/Dependencies/Invariants và comment về confirmation/atomicity/idempotency/post-commit GAS.
8. Không import index.js, MCP/Telegram/OAuth/providers từ ledger modules.
9. Không tạo Live Turso transaction trong test. Chỉ local D1/in-memory fixture; cleanup 100%.

Implementation:
- extract category resolution, prepare, duplicate guard
- extract single/batch submit
- extract mutation resolver/update/delete/batch delete
- extract reconciliation lock checks
- extract post-commit summaries nếu cần để giảm coupling
- tạo ledger/service.mjs và inject dependencies
- rewire index.js, MCP, Telegram, REST, Auto-Pay/System automation
- remove old definitions sau characterization tests pass

Verification bắt buộc:
- full tests: node --test --test-force-exit tests/*.test.mjs
- focused phase2 ledger/idempotency/Telegram/Auto-Pay tests
- finance_simulate scenario=all và autopay_batch
- MCP initialize → tools/list → ping → database status → health
- local wrangler read-only smoke with live Turso; only confirm=false write preview
- `wrangler deploy --dry-run`
- architecture/caller/import/workflow impact analysis
- tool count 46 + fingerprint

Mandatory independent review:
1. Mở/update PR Phase 2.
2. Gọi code-review agent read-only cho toàn bộ branch diff.
3. Sửa tất cả P0/P1 findings và rerun full matrix.
4. Chỉ được tiếp tục merge khi review trả `APPROVE` hoặc `no significant issues`.
5. Không âm thầm bỏ qua review failure.

Completion authorization:
- Nếu tất cả test pass, DONE/impact/test docs đầy đủ, review approve, không có secrets/snapshot/live rows:
  - commit và push branch
  - merge PR vào main
  - xác nhận merge commit
- KHÔNG deploy production trừ khi user yêu cầu riêng trong lượt đó.
- Sau merge báo rõ:
  - test totals
  - review result
  - merge commit
  - line-count delta
  - live Turso writes = 0
  - deployment = not performed
```
