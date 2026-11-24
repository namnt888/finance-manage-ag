# Prompt — Implement Phase 5C Analytics Split

```text
Bạn là Senior Read-Model / MCP Analytics Refactoring Engineer.

Tiền đề:
- PR #19 / Phase 5A và PR #20 / Phase 5B đã merge vào main.
- Tạo branch mới từ main: refactor/phase-5c-analytics-split.
- Phase 5C là behavior-preserving extraction.

Mục tiêu:
- Tách src/fullpower.mjs (~1,279 dòng) thành các module read/validation nhỏ.

Target structure:
- analytics/statistics.mjs
- analytics/monthly.mjs
- analytics/categories.mjs
- analytics/accounts.mjs
- analytics/debts.mjs
- analytics/cashback.mjs
- analytics/trends.mjs
- analytics/reconciliation.mjs
- analytics/audit.mjs
- analytics/validation.mjs
- analytics/idempotency.mjs
- analytics/index.mjs

Invariants:
1. Giữ exact tên/schemas/response shape của toàn bộ operation trong fullpower.
2. 46 MCP tools và registry fingerprint không đổi nếu contract không đổi.
3. Read-only analytics không ghi Turso/D1/GAS.
4. Filtering, pagination, totals, sort, date/cycle boundaries giống baseline.
5. Validation error codes/messages giữ tương thích.
6. Write idempotency helpers không thay behavior; không đụng Ledger service.
7. Giữ Read/Write/Simulate connector hiện tại; không connector thứ 4.

Comments required:
- module header Purpose/Owns/Dependencies/Invariants;
- public operation handler ghi filter semantics, pagination, aggregation owner và side effects.

Tests:
- trước khi move, capture characterization/golden cho every fullpower operation;
- contract/golden for every operation;
- totals, date boundaries, pagination, sort, exact_match;
- Turso + D1 fallback;
- validation and idempotency regression;
- 46 tools/fingerprints;
- simulator zero side effect.
- auto-check public exports and callers of fullpower before removing any old export.

Verification:
- full Worker suite,
- analytics focused suite,
- local MCP read smoke,
- local Live Turso read-only smoke,
- Wrangler dry-run,
- architecture/import graph.

Review/merge:
- open/update Phase 5C PR;
- run independent read-only code-review agent on full diff;
- fix all P0/P1;
- merge only on APPROVE/no significant issues;
- update DONE/test/impact;
- no production deploy unless explicitly requested.
- Live Turso writes = 0.
- Không commit snapshot `.json` local hoặc secrets.
```
