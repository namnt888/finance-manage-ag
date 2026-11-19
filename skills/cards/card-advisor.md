---
name: card-advisor
description: Real-time Credit Card & Cashback Advisor (/advisor). Recommends the highest-yield card for any merchant/MCC by cross-checking Markdown card rules and live Turso remaining cashback caps.
triggers:
  - /advisor
  - đi ăn dùng thẻ gì
  - quẹt thẻ nào
  - tư vấn thẻ
---

# Skill: Real-Time Card Advisor (`card-advisor`)

## 1. Decision Pipeline
When the user asks *"Đi ăn Manwah / mua Shopee / đóng bảo hiểm / siêu thị dùng thẻ gì?"*:
1. **Step 1 — Resolve Merchant & MCC Category:**
   - Read `config/mcc/mcc-dictionary.md` (and `shops` / `category_keywords` in Turso if needed) to map the merchant to its MCC & Category (e.g., Dining, Supermarket, E-commerce, Utilities, Education, Healthcare, Insurance).
2. **Step 2 — Fetch Live Cycle Spend & Remaining Caps from Turso/live Bridge:**
   ```bash
   python3 scripts/neon_cli.py cashback
   python3 scripts/neon_cli.py balances --type credit_card
   ```
3. **Step 3 — Cross-Reference Card Rules (`accounts/cards/*.md`):**
   - Filter cards matching the category.
   - Prioritize cards where:
     - `remaining_cb_cap > 0` (cap not yet exhausted for current `cycle_tag`).
     - `available_balance >= transaction_amount`.
     - Either `is_min_spend_met = true`, OR this transaction helps reach `min_spend_required` before `billing_day`.
4. **Step 4 — Output Ranked Recommendation:**
   - **Top 1 Card:** Rate %, Estimated Cashback (VND), Remaining Cap in current cycle, Available Limit.
   - **Backup Card:** Next best alternative if Top 1 cap is near full.
