# HANDOVER — Batch Sheet: note format, VPB BANKID, VIB/VPB prune

Branch: `fix/gas-batch-placeholder-rows` (same remote `namnt888/finance-manage-ag.git`, PR → `main`).

## Repo layout
- `finance-manage-ag/` — main checkout (docs, Obsidian, database/, scripts/).
- `finance-manage-ag-gas/` — second worktree of the SAME repo used for Worker/GAS work. Both share one origin; do not treat them as two projects. The PR branch below lives in this worktree.

## What this branch fixes
1. **Note format v2** — `{due_label} {card_name} by {bank_label}` (e.g. `10 Dec26 Shinhan Supreme by Mbb`), driven by `batch_export_profiles.note_template`.
2. **VPB BANKID** — mapping `batch_export_bank_mappings.bank_id` flows DB → Worker → GAS column F (`bank_id=73` for Shinhan).
3. **VIB/VPB prune** — `prune_autopay_sheet_rows` no longer restricted to MBB.
4. **Placeholder-row safety** — VPB ships prefilled rows (A2:A201, BANKID=0); prune must clear those in place, but VIB/MBB real rows must be deleted so no stale STT/gap remains.

## Code changes
- `scripts/sheet-sync/Code.js`
  - `preserveTemplateRows = prune_only && placeholderRows.length > 0` (was: any profile sheet). VPB prefill → clear in place; VIB/MBB → `deleteRow` + reindex.
  - clear-in-place block gated by `preserveTemplateRows` (before, it ran after deleteRow and wiped the shifted row).
- `bridges/cloudflare-worker/src/infrastructure/gas.mjs`
  - prune scope accepts `MBB|VIB|VPB` (two checks, `options.bank`).
  - prune receipts are validated against the selected profile tab; the prior MBB-only tab check blocked VIB/VPB.
  - when prune has no `options.bank`, resolve the card's `export_bank` from `card_autopay_cycles` before GAS config selection.
  - `bank_id` select has a fallback query (`NULL AS bank_id`) for databases that predate migration 21.
  - note helpers + VPB `bank_id` payload (committed earlier in `8582ab1`).
- `bridges/cloudflare-worker/src/mcp/batch_prune.mjs`
  - optional explicit `export_bank` argument; no SQL in the MCP layer (architecture test enforces this).
- `bridges/cloudflare-worker/src/http/routes/mcp.mjs`
  - `createBatchPruneHandler({ syncBatchSheet, config })` (no queryPrimary).
- `database/d1/01_schema.sql`, `database/schema/01_tables.sql`
  - add `bank_id INTEGER` to `batch_export_bank_mappings`.
- `database/d1/21_add_batch_export_bank_id.sql`, `database/schema/21_add_batch_export_bank_id.sql`
  - new migration: add `bank_id`, seed Shinhan VPB `bank_id=73`.
- `bridges/cloudflare-worker/tests/sprint10-batch-sheet-safety.test.mjs`
  - GAS sheet mock implements `clearContent()` (v35 prune path).

## Verification
- `node --test tests/architecture.test.mjs tests/sprint10-batch-sheet-safety.test.mjs tests/sprint10b-batch-placeholder-rows.test.mjs tests/sprint7c-batch-sheet-sync.test.mjs` → **54/54 pass** (includes VIB/VPB prune-preview coverage).
- `node --test tests/mcp-write-fastpath.test.mjs` → **14/14 pass**.
- Initial GitHub Actions run `48336604931` failed during dependency install because a tracked absolute `bridges/cloudflare-worker/node_modules` symlink caused `ENOTDIR`. Commit `5b2bdce` untracked it; the local link is preserved and ignored. CI rerun `48338442273` passed.
- 2026-12-09 MCP `tools/list` smoke returned HTTP 401; no retry and no production operation was run. Resolve bridge authentication before MCP operations.
- Full local suite: only the libSQL/Turso backup-preview files fail, and they fail identically on `origin/main` in this environment (Node 26 + iCloud path containing spaces). CI uses Node 22 on Ubuntu and is expected to be green.

## Operational status — 2026-12-09
- PR #107 merged into `main` as `0da766cac0b8231a4765a9134e6c4f3d7c91ae3a`.
- Post-merge Worker run `48338652591`: tests and `Deploy Worker` succeeded; final `Verify production Turso bridge` failed because `tools/call` returned HTTP 200 with a JSON-RPC error. Do not retry until diagnosed.
- Post-merge GAS run `48338652196` deployed MBB v35 successfully.
- VIB GAS run `48338805051` stopped before upload: Actions lacks `GAS_VIB_SCRIPT_ID` and `GAS_VIB_DEPLOYMENT_ID`. Do not retry until configured.
- MCP `tools/list` returned HTTP 401. No VIB prune, re-sync, Sheet verification, or Shinhan reconciliation was performed; rows 5–6 remain unverified and the user still reports them present.

## Continuation checkpoint — 2026-12-09
- Current branch: `docs/batch-vib-deploy-blockers-2026-12-09`, open PR #108. Local HEAD `1ba5dfe` includes a merge of latest `origin/main` after PR #106; implementation edits below are uncommitted and have not been pushed. Preserve them; do not reset/checkout over this work.
- User's broader target for #108: merge #106 (done), shared batch Sheet row CRUD/removal for local CLI, MCP agents and Telegram, plus simulator create/read/update/delete of one fake row, and verify via the provided Google Sheet.
- Implemented but incomplete: `mcp/batch_sheet_prune.mjs` signs exact row selection and re-previews before one delete; `infrastructure/gas.mjs` accepts `manual_remove_records`; `infrastructure/gas_batch_rows.mjs` projects unkeyed identities; `finance_write` dispatches `prune_batch_sheet_rows` without adding a raw registry tool; Telegram `/prunebatch` and approval callback; CLI `batch-sheet` preview/confirm; tests for Worker projection and handler signing.
- Immediate blocker: `node --test --test-name-pattern='finance_write prunes one exact unkeyed VIB draft' tests/mcp-write-fastpath.test.mjs` fails to parse with `SyntaxError: Unexpected end of input` at line 652. Fix the test file structure first, then rerun the focused test.
- Completed local checks before stopping: `architecture.test.mjs` 17/17; `phase1-contract.test.mjs` 18/18 after updating the finance_write schema golden; `sprint7c-batch-sheet-sync.test.mjs` 15/15; isolated signed-prune handler test 1/1; `neon_cli.py batch-sheet --help` works.
- Not implemented/verified: simulator CRUD lifecycle; final full tests/diagnostics; commit/push to PR #108. Do not claim all agents have CRUD until MCP, Telegram, and CLI paths have integration tests.
- Live blockers unchanged: Google Sheet browser is signed out; MCP `tools/list` returned 401; `neon_cli.py sql --direct` returned Turso HTTP 404; VIB GAS dispatch lacks `GAS_VIB_SCRIPT_ID` and `GAS_VIB_DEPLOYMENT_ID`; Worker deploy step succeeded but production `tools/call` verification returned a JSON-RPC error. No DB config update, Sheet prune, sync, or reconciliation was performed.

## Remaining steps
1. Diagnose the Worker production smoke JSON-RPC failure without retrying deployments blindly.
2. Configure the VIB Apps Script ID and deployment ID in GitHub Actions, then deploy GAS v35 once.
3. Resolve MCP authentication/JSON-RPC access.
4. After the above, preview and confirm exactly one VIB prune via MCP:
   ```
   finance_write → prune_autopay_sheet_rows
   { cycle_month: "2026-12",
     cycle_id: "44d42301-7019-45f1-91b7-f8e4abb6a47b",
     card_account_id: "435a79c3-7476-4789-acbc-284cbfd4e55b",
     export_bank: "VIB" }  // optional; DB resolves when omitted
   confirm: true
   ```
   Expect rows 5-6 (Nguyễn Văn A/B) deleted, STT reindexed, Shinhan row kept.
5. Re-sync VPB so row 2 has `BANKID=73` and note `10 Dec26 Shinhan Supreme by Vpb`; use `sync_sheet=false` if the MCP deadline is at risk.
6. Reconcile Shinhan after the Sheet is clean, using Live DB values only.

## Gotchas
- Two worktrees, one origin. Push the branch from `finance-manage-ag-gas`, not both.
- Never commit `bridges/cloudflare-worker/node_modules` (symlink); `.gitignore` now ignores it.
- Worker code is deployed, but production verification failed. VIB GAS deployment is blocked on missing GitHub variables, and MCP requests are not authenticated; do not prune or re-sync until each blocker is resolved.
- GAS deploy workflow runs on `main` push or manual dispatch; dispatch can target this branch.
- MCP `finance_write` preview requires a fresh `review_token`; confirmation re-previews and compares hashes.
