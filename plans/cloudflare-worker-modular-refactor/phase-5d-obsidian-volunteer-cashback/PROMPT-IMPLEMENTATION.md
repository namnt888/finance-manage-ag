# Phase 5D — Implementation Prompt

```text
Implement Phase 5D from PLAN.md on feat/obsidian-volunteer-cashback.

Required outcomes:

1. Add guarded upsert_obsidian_markdown_page:
   - full MCP tool and finance_write allowlist
   - preview confirm=false
   - GitHub commit confirm=true
   - allowlisted Markdown paths
   - auto_generate_from_entity support
   - create_finance_account auto-generates Obsidian page

2. Add shop_id/shop_name/shop_source updates to update_finance_transaction:
   - resolve by UUID/name
   - preserve lock and preview/confirm behavior
   - add schema and validation tests

3. Add Volunteer Cashback:
   - VIB-only real cashback for installment/lent loan patterns
   - all non-VIB installment real cashback = 0
   - expose real_cashback_earned, volunteer_cashback_cost, savings_interest_offset,
     net_volunteer_balance and is_volunteer_cashback
   - build dashboards/volunteer-cashback.md

4. Update:
   - SKILL.md, GEMINI.md, card/rule/research skill docs
   - schema gate if new migration/view fields are introduced
   - progress and release checklist

Do not perform Live Turso writes until code/tests and preview evidence are ready.
Do not run sync_person_sheet repeatedly; at most once for (Tuấn, 2026-11).
Do not commit or push dashboards/_data/neon_snapshot.json.

Finish only after:
- pnpm test passes
- Wrangler dry-run passes
- independent review APPROVE or P0/P1/P2 fixes are complete
- a concise live verification plan exists for Tpbank, Tuấn, and the Shinhan example
```
