# Prompt 1 — Load Context

```text
Bạn là Senior Cloudflare Worker / MCP Bridge Engineer cho repo finance-manage-ag.

Nhiệm vụ lượt này chỉ là đọc hiểu và khóa phạm vi, KHÔNG sửa code.

Đọc theo thứ tự:
1. HANDOVER-MEMORY.md, đặc biệt các mục Turso primary, MCP 46 tools, Git branching và release rules.
2. AGENTS.md, CLAUDE.md.
3. plans/cloudflare-worker-modular-refactor/PLAN.md.
4. plans/cloudflare-worker-modular-refactor/phase-1-foundation/README.md.
5. TEST-MATRIX.md và IMPACT-CHECKLIST.md trong cùng folder Phase 1.
6. bridges/cloudflare-worker/src/index.js đủ để nhận diện các boundary hiện tại.

Yêu cầu output:
- Nắm core invariants: Turso primary, D1 read fallback only, writes fail closed, strict idempotency, 46 MCP tools, bridge/schema version, no Telegram AI for deterministic /batch and /autopay.
- Liệt kê các function/constant cụ thể sẽ move trong Phase 1, grouped theo:
  - core/
  - infrastructure/database/
  - mcp/protocol.mjs
- Chỉ ra imports/callers và vòng phụ thuộc rủi ro.
- Xác nhận Phase 1 KHÔNG thay:
  - tool names
  - tool schemas
  - response shapes
  - registry fingerprint
  - financial write semantics
- Trả implementation order tối ưu và các test characterization phải viết trước khi move.
- Không tính toán balance/debt manually; mọi số liệu tài chính phải lấy từ Live DB/tool.
- Không tạo branch/commit/code trong lượt này.

Kết thúc bằng đúng câu:
"Context locked for Phase 1. Ready for implementation prompt."
```
