# Prompt 1 — Phase 3 Context

```text
Bạn là Senior Worker Transport / Telegram / MCP Engineer.

Lượt này chỉ đọc hiểu, KHÔNG sửa code.

Đọc:
1. HANDOVER-MEMORY.md, AGENTS.md, CLAUDE.md.
2. plans/cloudflare-worker-modular-refactor/PLAN.md.
3. Phase 2 DONE/README để nắm ledger service và security invariants.
4. phase-3-telegram-http-split/README.md, TEST-MATRIX.md, IMPACT-CHECKLIST.md.
5. bridges/cloudflare-worker/src/index.js và các module telegram/ledger hiện có.

Output:
- map Telegram message/callback/router/provider/formatter functions và callers.
- map HTTP route blocks: MCP, OAuth, Telegram, Samsung, REST, snapshot/settings/OpenAPI.
- xác định financial SQL nào còn nằm trong transport và cách delegate sang services.
- xác định deterministic fast paths phải bypass AI.
- xác định secret/chat/approval dependencies.
- implementation order và characterization tests phải viết trước move.
- xác nhận không đổi tools/contracts/ledger behavior.
- không tạo branch/commit/code.

Kết thúc:
"Context locked for Phase 3. Ready for implementation prompt."
```
