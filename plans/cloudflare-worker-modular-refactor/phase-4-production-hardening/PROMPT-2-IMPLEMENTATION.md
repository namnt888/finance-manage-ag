# Prompt 2 — Phase 4 Implementation

```text
Bạn là Senior Production Architecture Hardening Engineer.

Thực thi Phase 4:
- Branch: refactor/phase-4-production-hardening
- Spec: plans/cloudflare-worker-modular-refactor/phase-4-production-hardening/README.md
- Test: TEST-MATRIX.md
- Impact: IMPACT-CHECKLIST.md
- Completion: DONE.md

Scope:
1. Inventory/remove safe compatibility shims and dead exports.
2. Add CI architecture/file-budget guards.
3. Build table-driven Telegram E2E simulator corpus.
4. Standardize structured error/version/timing metadata.
5. Add schema prerequisite and rollback/release checks.
6. Keep behavior/contracts unchanged.

Rules:
- no new finance/MCP/Telegram feature
- no DB migration without separate approval
- deterministic commands remain provider-free
- no secrets/provider bodies in logs/output
- every removal proven by tests/caller search
- comments document compatibility owner/removal criterion

Verification:
- full Worker tests
- architecture + file budgets
- Telegram simulator corpus
- MCP/OAuth/Samsung/REST contract
- Wrangler dry-run
- local/live read-only smoke
- migration/schema gate
- Live Turso writes = 0

Review/merge:
- open/update PR
- run independent read-only code-review agent
- fix all P0/P1
- merge only after APPROVE/no significant issues
- no production deploy unless explicitly requested
- fill DONE with cleanup, tests, review, merge commit
```
