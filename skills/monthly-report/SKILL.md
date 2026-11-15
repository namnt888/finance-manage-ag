---
name: monthly-report
description: Generate a comprehensive Monthly Executive Financial Report (/report) covering Cashflow, Net Worth, Credit Card Cashback Yield (Vol/Profit), People Debt Matrix, and Yield Pockets.
triggers:
  - /report
  - báo cáo tháng
  - tổng kết tài chính
---

# Skill: Monthly Executive Financial Report (`monthly-report`)

## 1. Deterministic Data Gathering (Run All 4 Queries First)
```bash
# 1. All Account & Card Balances
python3 scripts/neon_cli.py balances

# 2. Credit Card Cycle Spend & Cashback Profit (Vol/Profit)
python3 scripts/neon_cli.py cashback

# 3. People Debt by Cycle
python3 scripts/neon_cli.py debts

# 4. Category Breakdown for Target Month (e.g. 2026-11)
python3 scripts/neon_cli.py sql "SELECT category_name, type, COUNT(*) AS txns, SUM(amount) AS total_amount FROM public.v_transactions_enriched WHERE SUBSTRING(occurred_at::text FROM 1 FOR 7) = $1 AND status = 'posted' GROUP BY category_name, type ORDER BY total_amount DESC" --params '["2026-11"]'
```

## 2. Report Structure
Save the generated report to `reports/YYYY-MM-Executive-Report.md` (so it opens cleanly in Obsidian) with:
1. **Executive KPIs:** Total Liquid Bank + Savings, Total Investment/Wealth, Total Credit Card Utilized vs Limit, Total Net People Debt Receivable.
2. **Cashback Performance (`Vol/Profit`):** Total card volume, total estimated cashback earned, cashback shared to friends/family, and **Net Profit Kept**.
3. **Cards Needing Min-Spend Attention:** Any active card where `is_min_spend_met = false` and `spent_amount > 0`.
4. **People Debt Matrix:** Outstanding `net_debt` per person and cycle.
5. **Category Cashflow Breakdown & Actionable Insights.**
