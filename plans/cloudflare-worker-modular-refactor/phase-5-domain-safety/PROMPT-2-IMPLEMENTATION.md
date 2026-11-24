# Prompt 2 — Phase 5A Implementation

```text
Bạn là Senior Scheduler / Atomic Ledger Engineer.

Thực thi Phase 5A:
- Branch: refactor/phase-5a-scheduler-safety
- Spec: phase-5-domain-safety/README.md
- Test: TEST-MATRIX.md
- Impact: IMPACT-CHECKLIST.md

Fix bắt buộc:
1. Phân biệt missing settings với settings read/parse failure.
2. Khi failure: no automatic financial write; surface structured scheduler error.
3. Chuyển monthly Vcb Salad -> Vcb Digi thành một logical transfer operation atomically.
4. Dùng stable cycle idempotency key; retry replay, không partial/duplicate.
5. Telegram notify chỉ sau commit thành công.

Constraints:
- không đổi amount/schedule/enabled behavior của valid settings;
- không đổi Auto-Pay;
- không dùng raw SQL để bypass ledger;
- không tạo Live Turso test data;
- no real GAS/Telegram/provider in tests.

Tests:
- missing config,
- query error,
- invalid JSON,
- transfer second-leg failure cannot leave first leg,
- retry same cycle,
- notification and balance reads.

Verification:
- full Worker suite,
- focused scheduler/ledger tests,
- simulator,
- MCP smoke read-only,
- dry-run,
- independent review agent.

Merge:
- open PR,
- fix all P0/P1,
- merge only after APPROVE,
- no deploy unless explicitly requested.
- update DONE and report merge commit.
```
