---
name: card-rule-fetcher
description: Auto-discover and extract detailed credit card cashback rules, MCC codes, tiers, min-spend, and caps from https://rcgv.vn/ without needing the user to provide a link.
triggers:
  - /card-rule
  - thêm thẻ mới
  - tìm rule thẻ
  - cập nhật rule thẻ
  - rcgv
---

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
