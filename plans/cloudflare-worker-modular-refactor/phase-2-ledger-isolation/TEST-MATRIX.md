# Phase 2 — Test Matrix

## Final verification (`87e9214`)

| Gate | Result |
|---|---|
| Full Worker suite | 175 passed; zero failures or skips. Includes temporary Wrangler D1 and simulator `all` / `autopay_batch`. |
| Focused subset | 93 passed across `phase2-ledger`, `phase2-atomic-receipts`, `reviewed-mutations`, `phase1-contract`, `phase1-telegram`, and `architecture`. |
| Financial state | Covered statement-time row/group drift, lost acknowledgement, original duplicate UUIDs, frozen references and sheet IDs, two-step reminders, manual payment reversal and rollback of both Auto-Pay legs on cycle-close failure. |
| Loopback live-Turso MCP | Initialize → list (46) → ping → database status → health; standard smoke including `confirm:false` Auto-Pay preview passed with no fallback. |
| Additional live delete preview | **Blocked by schema prerequisite:** `transactions.idempotency_key` not present. No live migration or write attempted. |
| Bundle / safety | `wrangler deploy --dry-run` passed. No production deploy. Live Turso writes = 0. |

| ID | Area | Required verification |
|---|---|---|
| P2-PREP-1 | Preview | single submit, batch submit, update and delete with missing/false confirm create no SQL write and no GAS call |
| P2-SUB-1 | Single submit | UUID receipt, category/account/person resolution and updated balance shape unchanged |
| P2-SUB-2 | Batch submit | atomic multi-row insert, `inserted_count`, `duplicate_skipped_count`, consolidated sheet targets |
| P2-DEDUP-1 | Fingerprint | immediate identical retry returns original UUID and `DUPLICATE_TRANSACTION_SKIPPED` |
| P2-DEDUP-2 | Idempotency key | repeat payload/key returns stored result; changed payload reusing key is rejected |
| P2-TRANSFER-1 | Transfer pairing | source/target legs commit together or neither commits |
| P2-YIELD-1 | Yield routing | withdrawal creates all required legs atomically |
| P2-GAS-1 | GAS timeout | DB receipt remains committed; response is timeout/pending, not retry |
| P2-UPDATE-1 | Update | smart resolver and direct UUID produce identical before/after semantics |
| P2-UPDATE-2 | Locked row | locked reconciliation txn rejects update unless explicit `override_lock=true` |
| P2-DELETE-1 | Delete | preview/confirm, cascade cleanup and updated accounts remain unchanged |
| P2-DELETE-2 | Locked row | locked deletion rejects unless explicit override |
| P2-DELETE-3 | Batch delete | duplicate/cascade IDs resolve and delete once |
| P2-MCP-1 | Registry | 46 tools, names, schemas and fingerprints unchanged |
| P2-MCP-2 | Facades | finance_write confirm gate and preview/confirm forwarding unchanged |
| P2-TG-1 | Telegram | `/submit`, callback confirm, `/undo`, update/delete callback still route to ledger service |
| P2-AUTO-1 | Auto-Pay | 17:00 repay leg calls service without semantic drift |
| P2-SIM-1 | Simulator | `all` and `autopay_batch` issue zero SQL/outbound calls |
| P2-IMPACT-1 | Workflows | tests/deploy/cron/backup paths resolve extracted imports |
| P2-CLEAN-1 | Data cleanup | all local D1 rows removed; live Turso writes = 0 |
| P2-SAMSUNG-1 | Signed preview | Changed economic fields, bad/missing/expired token or key rotation: HTTP 400, no SQL/outbound/state change. Same signed draft confirms and replays exactly once. |

## Mandatory commands

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
npm run smoke:mcp
npx wrangler deploy --dry-run
```

The production smoke must use local read-only/refreshed `MCP_ENDPOINT` first. Never print credentials.

**Final-review fix round — `15f0ffb`:** 131/131 whole Worker; 49/49 combined
`phase1-telegram`, `phase2-ledger`, `phase1-contract`, `architecture` (subset).
Authenticated ingress negative controls asserted zero SQL/outbound. Stale/changed/expired approvals
preserved real SQLite state; concurrent submit consumed one decision. Ordinary versus linked edits
and update/delete checkpoint ordering, warning and no-write replay were exercised locally.
Loopback initialize → tools/list (46) → ping → database status → health passed against connected
Turso with fallback disabled; only write-shaped call `confirm:false`. Both simulator scenarios and
Wrangler dry-run passed. No live rows to clean. Nine whole-branch review findings remain unverified
and block sign-off; see [DONE.md](DONE.md).

## Executed evidence

| Cases | Evidence |
|---|---|
| PREP-1, MCP-2 | `phase2-ledger`: all five command shapes with missing/false/string/numeric confirm; identical SQLite state, zero DML/outbound; REST/Samsung ignore parser-supplied authorization. `phase1-contract` tests the facade. |
| SUB-1/2, DEDUP-1/2 | `bridge-upgrade`: validation, UUID, replay and rejected changed payload. `phase2-ledger`: mixed duplicate + two inserts, original UUID, exact counts, one sheet request. |
| TRANSFER-1, YIELD-1 | Linked transfer receipts, three-leg yield; failing the primary INSERT rolls back preceding legs and earlier batch items. Derived-key collision also leaves state unchanged. |
| GAS-1 | `bridge-upgrade`: timed-out sheet after commit, primary summaries retained; disabled sync does no work. |
| UPDATE-1/2, DELETE-1/2/3 | `bridge-upgrade`: direct/smart edits, before/after, locked-row checks/override, guarded batch deletion and cascade previews. |
| MCP-1, SIM-1 | `phase1-contract`: unchanged schema/order/headers; all seven simulated scenarios, zero SQL/outbound. Local Wrangler additionally called `all` and `autopay_batch`. |
| TG-1, AUTO-1 | `phase1-telegram` goldens + `phase2-ledger`: bound draft/button/reply, update, undo; `autopay_exec` issues a preview only. Its fresh approval commits both legs and bookkeeping atomically. |
| IMPACT-1, CLEAN-1 | Static layer/cycle tests, Wrangler dry-run, isolated fixture disposal. Local live smoke: connected primary, no D1 fallback, only `confirm:false` for the write-shaped preview. |
| SAMSUNG-1 | `phase2-ledger`: mismatch across economic fields; unchanged DB fingerprint, statement and network counters; positive commit `123 / reviewed 123`, then token-only replay returns its UUID. Missing signing config returns 503 before parsing. |

Baseline: 109/109; Samsung fix suite: 126/126. Further fixtures cover changed billing day/account lookup, transfer adjustments, and rejecting partial legacy yield deletes. Additional review fixtures cover replay against a newer duplicate, paired UUID after memo edits, unrelated leg survival, `/undo` on a generated leg, Samsung parser call count, pending account choice, stale buttons and duplicate approvals. Focused command: `node --test --test-force-exit tests/bridge-upgrade.test.mjs tests/phase2-ledger.test.mjs tests/phase1-telegram.test.mjs`.
