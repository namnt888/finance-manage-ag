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
For Bank ↔ Yield, preview one `type=transfer`, `category_name=Internal Transfer`
with the actual source and `target_account_name`; approve before confirming. The
transfer creates two reciprocal ledger legs. Do not book a compensating income.
An external expense is a separate transaction on the account that actually paid;
if the pocket must be withdrawn first, preview and approve the transfer and the
expense separately. For MCP timeouts over 10 seconds, stop instead of retrying a
write with a new idempotency key.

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
