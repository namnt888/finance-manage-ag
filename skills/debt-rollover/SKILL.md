---
name: debt-rollover
description: Roll over unpaid person debt from an older cycle (e.g. 2026-10) to the new cycle (2026-11) with atomic paired transactions and Google Sheet sync.
triggers:
  - /rollover
  - đáo nợ
  - chuyển kỳ nợ
  - move cycle
---

# Skill: Person Debt Rollover (`debt-rollover`)

## 1. Rollover Formula & Invariant
- Never mutate historical transaction amounts.
- First query exact `net_debt` for `(person, from_cycle)`:
  ```bash
  python3 scripts/neon_cli.py debts --person "<PersonName>"
  ```
- If `net_debt > 0` in `from_cycle` (e.g., `2026-10`), create a settlement pair or update `debt_cycle_tag` per user preference:
  1. Close `from_cycle` with a rollover repayment entry (`subtype = 'repayment'`, `debt_cycle_tag = '2026-10'`, note `Rollover sang kỳ 2026-11`).
  2. Open `to_cycle` (`debt_cycle_tag = '2026-11'`) with a rollover expense entry of the exact `net_debt` amount, note `Dư nợ kỳ 2026-10 chuyển sang`.
