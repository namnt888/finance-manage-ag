---
name: yield-interest
description: Manage high-yield bank pockets (VPBank Super Sinh Lời / Premier, MSB Saving, Shinhan Premier), daily/monthly interest accrual, and tax-adjusted yield tracking.
triggers:
  - /interest
  - số dư sinh lời
  - lãi sinh lời
  - vpbank premier
  - msb saving
---

# Skill: Yield & Interest Pockets (`yield-interest`)

## 1. Tracked Yield Accounts
Read individual rules in `accounts/yield-pockets/`:
- [vpbank-premier.md](../../accounts/yield-pockets/vpbank-premier.md) — VPBank Super Sinh Lời / VPBank Diamond World linked pocket.
- [msb-saving.md](../../accounts/yield-pockets/msb-saving.md) — MSB Saving / Sinh lời không kỳ hạn.
- [shinhan-premier.md](../../accounts/yield-pockets/shinhan-premier.md) — Shinhan checking & savings pockets.

## 2. Recording Interest Payouts or Pocket Transfers
1. **Interest Paid to Account (`income`):**
   ```bash
   python3 scripts/neon_cli.py submit-txn \
     --amount 45000 \
     --type income \
     --account "VPBank" \
     --note "Lãi Super Sinh Lời VPBank tháng 11"
   ```
2. **Check Consolidated vs Standalone Pocket Balances:**
   ```bash
   python3 scripts/neon_cli.py balances --type bank
   python3 scripts/neon_cli.py balances --type savings
   ```
