# Phase 5D — Obsidian Write, Transaction Shop, and Volunteer Cashback

## Objective

Deliver three bounded capability groups without mixing financial behavior with structural refactor:

1. Guarded Obsidian Git upsert and account/card page generation.
2. Transaction `shop_id` / `shop_name` / `shop_source` updates and live Turso data repair.
3. VIB-only real cashback policy for installments, volunteer cashback analytics, and an Obsidian/UI dashboard.

## Recovery status

Phase 5D is not verified end-to-end. Follow-up recovery work is local and unpushed on `copilot/phase5d-evidence-recovery`, based on `main` at `3e6e639`. GitHub reports PR #25 as open although that head is also the second parent of the current main merge commit; deployment evidence is unresolved. See [DONE.md](DONE.md) for verified results and blockers. The original baseline below is historical.

## Baseline

- Branch: `feat/obsidian-volunteer-cashback`
- Recovery merge: Telegram webhook hardening from `fix/telegram-webhook-recovery`
- Baseline tests: 297/297
- Wrangler dry-run: pass
- Existing MCP contract: 46 tools + 3 Gemini facades
- Live Turso: source of truth
- Live writes: only after explicit preview and confirmation

## Subphase 5D-A — Obsidian Markdown operation

### Scope

- Add `upsert_obsidian_markdown_page` to the full MCP registry and `finance_write` allowlist.
- Input:
  - `file_path`
  - `content`
  - `commit_message`
  - `auto_generate_from_entity`
- Preview with `confirm=false`; commit only with top-level `confirm=true`.
- Reject paths outside allowlisted directories and any `.md` path with traversal or absolute components.
- Allow only vault paths:
  - `accounts/cards/**`
  - `accounts/banks/**`
  - `accounts/yield-pockets/**`
  - `people/**`
  - `shops/**`
  - `dashboards/**`
- Existing file update uses GitHub Contents API `sha`.
- New file uses no `sha`.
- Never accept or return secret values.
- Preserve existing `create_finance_account` Obsidian auto-create behavior and improve the card template.

### Test

- Preview no GitHub write and no Turso write.
- New and existing page commits.
- Traversal, absolute path and disallowed extension rejection.
- Missing `GITHUB_TOKEN` / `GITHUB_REPO` fail closed.
- `Tpbank Jcb Cashback` preview/commit shape includes 30,000,000 limit and 825,000 annual fee.

## Subphase 5D-B — Transaction shop resolution

### Scope

- Extend `update_finance_transaction.changes` with:
  - `shop_id`
  - `shop_name`
  - `shop_source`
- Resolve exactly one of `shop_id` or `shop_name`.
- `shop_source` remains an optional free-text source field.
- Preserve reviewed mutation binding and reconciliation lock guard.
- Update 6 Tuấn transactions only after previews:
  - VNPAY: 3 IDs
  - TGDĐ: 3 IDs
- Run `sync_person_sheet` once for `Tuấn` / `2026-11`.
- A committed shop update runs one cycle-level `FULL_SYNC`; local tests verify the payload reads the committed shop mapping.
- Do not automatically retry GAS errors. A later explicit rebuild is only safe after confirming the prior request did not remain in flight; a timeout alone is not that evidence.

### Safety

- Verify target shop UUID/name before preview.
- No live update if any preview is stale, locked or ambiguous.
- Keep existing `is_sync_sheet` behavior.
- Retry uses the same idempotency key/payload.

## Subphase 5D-C — Volunteer and real cashback policy

### Existing sources

- `v_card_cycle_cashback` / `cashbackSummary` owns card-cycle cashback.
- `net_vol_profit` already represents estimated cycle profit minus shared cashback.
- Yield pocket interest transactions are identified as `type=income` and notes containing lãi/interest/yield/tiền lời.

### Policy

1. Real cashback:
   - VIB-only cards: `Vib Max`, `VIB Online 2in1`, `VIB Online 2in1 - Mom`, `VIB Super Card`, `VIB Travel Elite`.
   - VIB installments are eligible, but their real award must be supported by transaction-level evidence; otherwise it is unknown.
   - Installments on other cards have real cashback `0`. A `lent` subtype alone does not establish an installment.
   - If an aggregate cycle contains a non-VIB installment, expose its estimate, remaining cap and min-spend status as unknown when stored totals cannot be safely recomputed.
2. Shared cashback remains independent for `lent` debt reductions.
3. `is_volunteer_cashback` is true only when shared cashback > real cashback.
4. `volunteer_cashback_cost = max(0, shared_cashback - real_cashback)` when real cashback is known.
5. `savings_interest_offset` requires explicitly allocated yield interest; otherwise it is unknown.
6. `net_volunteer_balance = real_cashback - shared_cashback + savings_interest_offset` when both inputs are known.

Stored card-cycle estimates and cap figures are not rewritten. A detected non-VIB installment makes affected aggregate metrics unknown; transaction-level attribution alone does not prove that the cycle aggregate has been corrected.

The names above are additive response fields; existing `net_vol_profit` semantics remain compatible.

### Database

- Add additive migration `09_add_cashback_entry_mode` for SQLite/Turso transaction-level attribution.
- Prefer derived columns in `v_card_cycle_cashback` and transaction read views.
- Gate schema/migration version in schema gate and add required view columns.
- SQLite/Turso `cashback_entries.mode` migration uses `unknown` for pre-existing rows; do not infer real-vs-virtual history.
- No DML is required for historical reads unless real-award fields need reconciliation/audit persistence.

## Subphase 5D-D — Dashboard and UI

- Create `dashboards/volunteer-cashback.md`.
- KPI cards:
  - principal lent in installments
  - shared cashback reduced
  - real cashback VIB/non-VIB
  - volunteer cost
  - savings interest offset
  - net volunteer profit/loss
- Detail table with card/person/cycle/principal/real/shared/cost/status.
- Break-even savings calculator:
  - monthly principal withdrawals
  - full principal preserved/withdrawn at maturity
  - required annual yield and user-supplied total offset
- Update mobile/UI only as a thin read model; no hardcoded live totals.

## Subphase 5D-E — Skill and release documentation

- Update `SKILL.md`, `GEMINI.md`, card/rule/research skills and `_INDEX.md`.
- Document `upsert_obsidian_markdown_page`.
- Document VIB-only real installment cashback policy.
- Update progress/report and release checklist.

## Exit criteria

- 46 legacy tools remain unless a deliberate approved registry increase is included.
- 297+ tests pass.
- Simulator remains database/network/provider isolated.
- Wrangler dry-run pass.
- Live Turso reads pass health/status/snapshot/cashback.
- MCP write previews produce no write.
- 6 shop updates and one Sheet sync have real UUID receipts.
- Tpbank card page exists and is committed on GitHub.
- Volunteer page exists and live fields are returned without mental arithmetic.
