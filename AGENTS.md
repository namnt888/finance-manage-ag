# `finance-manage-ag` — Zero-Code / Agent-First Operating Rules

This repository is a **Zero-Code / Agent-First Personal Finance & Credit Card Cashback System**.
All application UI and middleware have been replaced by:
1. **Deterministic Database Engine:** **Neon Serverless PostgreSQL (`neondb`)** with 5 SQL Views and 2 RPC functions (`database/schema/` & `database/functions/`).
2. **Obsidian Knowledge Base & Dashboards:** Markdown files (`accounts/`, `people/`, `config/`, `dashboards/`) compatible with macOS and iPadOS.
3. **Zero-Dependency Python Agent Tools:** `scripts/neon_cli.py` and `scripts/batch_xlsx.py` (100% Python stdlib — zero pip packages required).

---

## 🚨 Core Invariants (DO NOT VIOLATE)

1. **Zero Mental Arithmetic (Deterministic Math Only):**
   - **NEVER** calculate `available_balance`, `net_debt`, or `remaining_cb_cap` mentally in the LLM prompt.
   - Always query Neon Views via `python3 scripts/neon_cli.py balances | debts | cashback | pending-batches` or `submit_agent_txn` RPC.
2. **Protect Secrets:**
   - `NEON_DATABASE_URL` lives exclusively in `.env.local` (git-ignored).
   - **NEVER** print, log, or commit `.env.local` or any database password into Markdown files or git commits.
3. **Immutable Append-Only Ledger:**
   - Never overwrite historical balances directly in `accounts`. All balance changes flow through `public.transactions` (`status = 'posted'`).
   - Use `BATCH_CLEARING_ID = '88888888-9999-9999-9999-888888888888'` for 2-way batch clearing transfers.
4. **Universal Batch Excel Generation:**
   - Never build `.xlsx` files from scratch with unstyled tables.
   - Always use `python3 scripts/batch_xlsx.py` which clones `batches/templates/<bank>.xlsx` (`mbb.xlsx`, `vib.xlsx`, or any newly added template) preserving 100% of XML styles, dropdown validations, and bank lookup sheets.

---

## 🧭 Skill Routing Table

| User Intent / Slash Command | Skill File to Read | CLI Tool |
|---|---|---|
| `/submit`, ghi giao dịch, chi tiêu, thu nợ | [skills/submit-txn/SKILL.md](skills/submit-txn/SKILL.md) | `python3 scripts/neon_cli.py submit-txn` |
| `/batch`, xuất file batch MBB/VIB, thêm mẫu batch mới | [skills/batch-transfer/SKILL.md](skills/batch-transfer/SKILL.md) | `python3 scripts/batch_xlsx.py` |
| `/interest`, số dư sinh lời VPBank/MSB/Shinhan | [skills/yield-interest/SKILL.md](skills/yield-interest/SKILL.md) | `python3 scripts/neon_cli.py balances` |
| `/advisor`, đi ăn/mua sắm quẹt thẻ gì | [skills/card-advisor/SKILL.md](skills/card-advisor/SKILL.md) | `python3 scripts/neon_cli.py cashback` |
| `/rollover`, đáo nợ / chuyển kỳ nợ cá nhân | [skills/debt-rollover/SKILL.md](skills/debt-rollover/SKILL.md) | `python3 scripts/neon_cli.py debts` |
| `/reconcile`, đối soát sao kê thẻ/bank | [skills/reconcile-statement/SKILL.md](skills/reconcile-statement/SKILL.md) | `python3 scripts/neon_cli.py sql` |
| `/image-txn`, đọc ảnh chụp màn hình bank/VietQR | [skills/samsung-image-to-txn/SKILL.md](skills/samsung-image-to-txn/SKILL.md) | `python3 scripts/neon_cli.py submit-txn` |
| `/wealth`, `/gold`, vàng SJC/9999, chứng chỉ quỹ | [skills/wealth-gold/SKILL.md](skills/wealth-gold/SKILL.md) | `python3 scripts/neon_cli.py balances --type investment` |
| `/report`, báo cáo tài chính & cashback hàng tháng | [skills/monthly-report/SKILL.md](skills/monthly-report/SKILL.md) | `python3 scripts/neon_cli.py` |
| `/card-rule`, thêm thẻ mới / tự tìm rule thẻ trên `rcgv.vn` | [skills/card-rule-fetcher/SKILL.md](skills/card-rule-fetcher/SKILL.md) | `python3 scripts/rcgv_card_rules.py search / fetch` |
