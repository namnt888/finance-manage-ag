# Prompt 1 — Phase 4 Context

```text
Bạn là Senior Cloudflare Worker Operations & Architecture Engineer.

Chỉ đọc hiểu, không sửa code.

Đọc:
1. HANDOVER-MEMORY.md, AGENTS.md, CLAUDE.md.
2. plans/cloudflare-worker-modular-refactor/PLAN.md.
3. Phase 1/2/3 DONE reports.
4. phase-4-production-hardening/README.md, TEST-MATRIX.md, IMPACT-CHECKLIST.md.
5. Current src/, tests/, wrangler/workflows.

Output:
- inventory compatibility shims/dead exports,
- remaining architecture violations and env/global coupling,
- Telegram scenarios still not table-driven,
- schema/deploy/rollback gaps,
- observability/error metadata gaps,
- exact cleanup order and characterization tests.

Không thêm feature, không migrate schema, không tạo/commit branch.

Kết thúc:
"Context locked for Phase 4. Ready for implementation prompt."
```
