---
name: finance-os-cards
description: Tư vấn thẻ và quy tắc cashback.
---

# Finance OS — Tư vấn thẻ và quy tắc cashback

Bản gộp cho Gemini Knowledge, tạo từ các skill nguồn trong repo. Áp dụng quy tắc và approval của `name: finance-os-gemini-upload`.

## Nghiệp vụ `card-advisor`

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

---

## Nghiệp vụ `card-rule-fetcher`

# Skill: RCGV.vn Auto-Discovery & Card Rule Updater (`card-rule-fetcher`)

## 1. Purpose
Most detailed Vietnamese credit card cashback rules, actual merchant MCC mappings, tier conditions, and caps are maintained on **`https://rcgv.vn/`**.
Whenever the user mentions a new credit card or asks to update rules for an existing card **without providing a URL**, use `scripts/rcgv_card_rules.py` to auto-discover and extract the full specification.

## 2. Step-by-Step Workflow
1. **Search `rcgv.vn` by Card Name:**
   ```bash
   python3 scripts/rcgv_card_rules.py search "<Card Name>"
   ```
   *(Returns both structured `card_page` entries and in-depth `article` reviews from `rcgv.vn/wp-json/wp/v2/`).*
2. **Fetch & Parse Structured Markdown Rules:**
   ```bash
   # Pass either the card name or a specific URL returned in Step 1:
   python3 scripts/rcgv_card_rules.py fetch "<Card Name or URL>"
   ```
3. **Update Markdown Knowledge Base (`accounts/cards/<slug>.md`):**
   - Populate the YAML frontmatter (`min_spend`, `max_cashback_cap`, `rcgv_url`, `active_package`).
   - Write the complete Markdown tables for:
     - **Tiers & Min-Spend Thresholds** (e.g., `< 15M` vs `>= 15M`, or `Gói Starter / Plus / Pro / Elite`).
     - **Category Rates, Caps & Eligible MCC Codes**.
     - **Exclusions & Practical Optimization Notes**.
4. **Sync Deterministic Rules to Live DB (Turso) (`cashback_type_configs` & `cashback_rules`):**
   - Update `min_spend` and `global_cap` in `public.cashback_type_configs` / `public.cashback_rules` via `python3 scripts/neon_cli.py sql` so `v_card_cycle_cashback` calculates remaining caps accurately.
   - Run `python3 scripts/neon_cli.py sync-snapshot` to refresh the Obsidian dashboard snapshot.
