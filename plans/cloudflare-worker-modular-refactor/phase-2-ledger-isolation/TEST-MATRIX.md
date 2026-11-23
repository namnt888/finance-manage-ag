# Phase 2 — Test Matrix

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

## Mandatory commands

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
npm run smoke:mcp
npx wrangler deploy --dry-run
```

The production smoke must use local read-only/refreshed `MCP_ENDPOINT` first. Never print credentials.
