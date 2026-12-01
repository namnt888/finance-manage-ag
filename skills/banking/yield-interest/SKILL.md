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
- [vpbank-premier.md](../../../accounts/yield-pockets/vpbank-premier.md) — VPBank Super Sinh Lời / VPBank Diamond World linked pocket.
- [msb-saving.md](../../../accounts/yield-pockets/msb-saving.md) — MSB Saving / Sinh lời không kỳ hạn.
- [shinhan-premier.md](../../../accounts/yield-pockets/shinhan-premier.md) — Shinhan checking & savings pockets.

The [Yield overview](../../../dashboards/04-Yield-Pockets.md) and each account page show a limited snapshot, not proof of completed production migration or a full-period interest report. The Gemini safety summary is included in [the master skill](../../SKILL.md#yield-pockets--safety-summary-name-yield-interest).

## 2. Recording Interest Payouts or Pocket Transfers
For Bank ↔ Yield, preview one `type=transfer`, `category_name=Internal Transfer`
with the actual source and `target_account_name`; approve before confirming. The
transfer creates two reciprocal ledger legs. Do not book a compensating income.
An external expense is a separate transaction on the account that actually paid;
if the pocket must be withdrawn first, preview and approve the transfer and the
expense separately. For MCP timeouts over 10 seconds, stop instead of retrying a
write with a new idempotency key.

1. **Interest Paid to Account (`income`):** When the user confirms an actual interest payout, preview `submit_finance_transaction` with `type=income`, `subtype=interest`, `category_name=Other Income`, the account actually credited, and `confirm=false`. Use a stable idempotency key and confirm only after approval. `subtype=interest` identifies new interest payouts for the Yield dashboard; existing unclassified income is not automatically reclassified.
2. **Check Consolidated vs Standalone Pocket Balances:**
   ```bash
   python3 scripts/neon_cli.py balances --type bank
   python3 scripts/neon_cli.py balances --type savings
   ```
