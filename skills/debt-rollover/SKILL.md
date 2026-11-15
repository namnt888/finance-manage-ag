---
name: debt-rollover
description: Roll over unpaid person debt from an older cycle (e.g. 2026-10) to a new cycle (e.g. 2026-11) atomically via public.rollover_person_debt (SERVICE_PENDING) and sync both Google Sheet tabs.
triggers:
  - /rollover
  - đáo nợ
  - chuyển kỳ nợ
  - move cycle
---

# Skill: Person Debt Rollover (`debt-rollover`)

## 1. Zero-Hallucination Architecture (`SERVICE_PENDING`)
- Uses virtual account **`SERVICE_PENDING` (`77777777-8888-8888-8888-777777777777`)** so rolling over debt never pollutes real bank or credit card balances.
- **Rollover Remaining Debt (`--increase` omitted):**
  1. **Source Cycle (`from_cycle`):** Inserts `income` / `repayment` on `SERVICE_PENDING` with note `[Debt Rollover] Rollover remaining debt to YYYY-MM` (closes `from_cycle` to `0 đ`).
  2. **Target Cycle (`to_cycle`):** Inserts `expense` / `lent` on `SERVICE_PENDING` with note `[Debt Rollover] Debt rolled over from YYYY-MM` (carries exact debt forward).
- Automatically triggers Google Sheet `FULL_SYNC` for **both** `from_cycle` and `to_cycle` and refreshes `dashboards/_data/neon_snapshot.json`.

## 2. Step-by-Step Execution
1. **Check current debt by cycle:**
   ```bash
   python3 scripts/neon_cli.py debts --person "Tuấn"
   ```
2. **Execute Atomic Rollover + Dual Sheet Sync:**
   ```bash
   python3 scripts/neon_cli.py rollover-debt \
     --person "Tuấn" \
     --from-cycle "2026-10" \
     --to-cycle "2026-11"
   ```
   *(Optional: pass `--amount <VND>` for partial rollover or `--increase` for Increase Debt mode).*
