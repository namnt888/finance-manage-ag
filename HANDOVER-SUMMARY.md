# Summary — VIB/VPB batch prune + VPB BANKID

Branch: `fix/gas-batch-placeholder-rows` → PR into `main`.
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
- GitHub Actions run `48336604931` failed at dependency install before tests because a tracked absolute `node_modules` symlink caused `ENOTDIR`; the symlink is now untracked, and CI rerun is pending.
- 2026-12-09 MCP `tools/list` smoke returned HTTP 401; no retry or production operation. Resolve bridge authentication before MCP operations.
- Full local suite: only libSQL backup/preview files fail, identically on `origin/main` (Node 26 + iCloud path spaces). CI Node 22 expected green.

## Next (manual, after deploy)
1. Apply migration 21 to Turso.
2. Deploy GAS v35 for VIB, VPB, MBB.
3. Deploy Worker.
4. Prune VIB rows 5-6 (`prune_autopay_sheet_rows`, optional `export_bank: "VIB"`).
5. Re-sync VPB (BANKID=73, note `10 Dec26 Shinhan Supreme by Vpb`).
6. Reconcile Shinhan.
