# Summary — VIB/VPB batch prune + VPB BANKID

PR #107 `fix/gas-batch-placeholder-rows` merged into `main` at `0da766cac0b8231a4765a9134e6c4f3d7c91ae3a`.
Full detail: `HANDOVER-BATCH-PRUNE-VPB.md`.

## Root causes fixed
- Prune was MBB-only in both `gas.mjs` checks and in the MCP prune handler.
- `Code.js` kept every template-profile row on prune (meant for VPB prefill) and then cleared cells after `deleteRow`, wiping the shifted row.
- `gas.mjs` selected `batch_export_bank_mappings.bank_id`, but no schema/migration ever added the column (schema drift).

## Changes
| File | Change |
|---|---|
| `scripts/sheet-sync/Code.js` | preserve rows only when prefilled placeholder rows exist; gate clear-in-place; VIB/MBB delete + reindex |
| `src/infrastructure/gas.mjs` | prune banks MBB/VIB/VPB; validate receipts against the selected profile tab; resolve card `export_bank` when omitted; `bank_id` fallback query |
| `src/mcp/batch_prune.mjs` | optional explicit `export_bank`; no SQL in MCP layer |
| `src/http/routes/mcp.mjs` | prune handler wiring unchanged (no queryPrimary) |
| `database/d1/01_schema.sql`, `database/schema/01_tables.sql` | add `batch_export_bank_mappings.bank_id` |
| `database/*/21_add_batch_export_bank_id.sql` | migration + Shinhan VPB `bank_id=73` |
| `tests/sprint10-batch-sheet-safety.test.mjs` | mock `clearContent()` |

## Verification
- 54/54 batch/architecture tests pass, including VIB/VPB prune-preview coverage; `mcp-write-fastpath` 14/14 (68 total).
- CI rerun `48338442273` passed after removing the tracked absolute `node_modules` symlink; local link remains ignored.
- Worker run `48338652591` passed tests and deployed build `0da766c`, but production smoke failed on a `tools/call` JSON-RPC error (HTTP 200). MBB GAS v35 run `48338652196` succeeded.
- VIB GAS run `48338805051` failed before upload because `GAS_VIB_SCRIPT_ID`/`GAS_VIB_DEPLOYMENT_ID` are unset. MCP `tools/list` returned HTTP 401. No VIB prune/re-sync or Shinhan reconciliation was performed.
- Full local suite: only libSQL backup/preview files fail, identically on `origin/main` (Node 26 + iCloud path spaces). CI Node 22 expected green.

## Next
1. Diagnose the Worker production smoke JSON-RPC error and configure missing VIB GAS deployment variables.
2. Restore authenticated MCP access, then preview/confirm the exact VIB rows 5–6 prune once.
3. Verify the Sheet, re-sync VPB if needed, and reconcile Shinhan from Live DB.

## Current continuation — 2026-12-09
- PR #106 merged. Current working branch is `docs/batch-vib-deploy-blockers-2026-12-09` (PR #108), HEAD `1ba5dfe`; implementation changes are uncommitted/unpushed. Preserve them.
- #108 is not complete. Shared signed `prune_batch_sheet_rows` handler, GAS manual-row projection, MCP facade route, Telegram `/prunebatch`, CLI `batch-sheet`, and tests have been started. Simulator create/read/update/delete lifecycle is not implemented.
- First fix: `mcp-write-fastpath.test.mjs` currently fails parsing with `Unexpected end of input` at line 652. Then run its focused regression and complete Telegram/CLI/MCP tests before full suite.
- Live DB, MCP and Sheet access remain blocked (Turso direct read HTTP 404, MCP `tools/list` HTTP 401, browser signed out). No production data was changed.
