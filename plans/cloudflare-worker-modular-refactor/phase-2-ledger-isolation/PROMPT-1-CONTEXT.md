# Prompt 1 — Phase 2 Context

```text
Bạn là Senior Finance OS / Cloudflare Worker Engineer.

Lượt này chỉ đọc hiểu và khóa scope, KHÔNG sửa code.

Đọc:
1. HANDOVER-MEMORY.md, AGENTS.md, CLAUDE.md.
2. plans/cloudflare-worker-modular-refactor/PLAN.md.
3. phase-1-foundation/DONE.md để xác nhận Phase 1 đã merge và review-approved.
4. phase-2-ledger-isolation/README.md, TEST-MATRIX.md, IMPACT-CHECKLIST.md.
5. bridges/cloudflare-worker/src/index.js cho các symbol ledger trong README.
6. infrastructure/database/repository.mjs và submission_pipeline.mjs.

Output yêu cầu:
- map đầy đủ symbol → callers: MCP, Telegram, Auto-Pay, REST, tests.
- transaction flow trước/sau commit, GAS timeout, idempotency, duplicate guard, reconciliation lock.
- đề xuất module split đúng README và dependency injection.
- liệt kê characterization tests bắt buộc trước move.
- xác định rủi ro high-confidence cần pin.
- xác nhận không sửa schema, tool contract, math hoặc provider routing trong Phase 2.
- không hỏi số dư; nếu cần chứng cứ chạy read-only tool/test.
- không tạo branch/commit/code.

Kết thúc đúng câu:
"Context locked for Phase 2. Ready for implementation prompt."
```
