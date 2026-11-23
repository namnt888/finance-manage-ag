# Phase 1 — Test Matrix

| ID | Area | Input/action | Expected result | Result (evidence) |
|---|---|---|---|---|
| P1-SIM-1 | MCP simulator | `finance_simulate scenario=all` | No DB/GAS/Telegram/provider side effect | ✅ `phase1-contract`: all 7 scenarios incl. `all`/`autopay_batch` → 0 SQL statements, 0 outbound calls; payloads identical to production (live comparison) |
| P1-MCP-1 | MCP handshake | initialize → tools/list → ping | Same bridge/schema version, 46 tools, stable fingerprint | ✅ goldens for 4 profiles; `2026.11.23.4`, 46 tools, `fnv1a-6655eb31` |
| P1-MCP-2 | DB diagnostics | database status → health | active_database=turso in production; connected; fallback false | ✅ local refactored Worker on live Turso (read-only) and production smoke: `turso`, connected, fallback false, health `ok`; D1/outage variants in goldens |
| P1-MCP-3 | Facades | `/mcp/read`, `/mcp/write`, `/mcp/simulate` | Same one-action behavior | ✅ `phase1-contract` facades + error goldens; production comparison identical |
| P1-DB-1 | Turso timeout | injected failing primary read | sanitized timeout/unavailable and no uncontrolled retry | ✅ `phase1-database`: never-answering server → `DATABASE_TIMEOUT…`, client reset, request count flat after timeout (query and batch) |
| P1-DB-2 | D1 fallback | Turso read failure + D1 read available | read succeeds with fallback flag | ✅ `phase1-database` + `phase1-outage`: `served_by=d1`, `fallbackActive=true`, `last_error.code=database_unavailable` |
| P1-DB-3 | Fail-closed write | Turso write failure + D1 available | write throws; D1 never receives write | ✅ D1 double logs 0 statements for write SQL, `WITH … UPDATE/INSERT/DELETE/REPLACE`, mutating `PRAGMA`s, stacked statements, failed transaction and `submit_finance_transaction confirm=true`; real DB state fingerprint unchanged |
| P1-AUTH-1 | OAuth discovery | protected-resource + OAuth routes | exact previous metadata and status | ✅ 7 discovery documents + registration cases pinned; identical to production after origin normalisation |
| P1-AUTH-2 | Token verification | valid/invalid HMAC/OAuth tokens | unchanged accept/reject behavior | ✅ `phase1-protocol` + OAuth flow test (independent `node:crypto` signer, RFC 7636 vector) |
| P1-RESP-1 | JSON/MCP response | protocol responses | same headers: version, schema, tool count, fingerprint, cache policy | ✅ goldens + `mcpJsonResponse` precedence tests; mutation (tool-count drift) caught |
| P1-ERR-1 | Structured error | validation/runtime error | message and `data.error_code` preserved | ✅ `contract.errors` golden (`-32001/-32601/-32602/-32700/-32000`, `UNKNOWN_TOOL`, `VALIDATION_ERROR`); `requireIsoDate` plain-Error contract pinned |
| P1-TG-1 | Telegram deterministic router | `/batch vcb signature`, `/autopay`, `/balance VIB` | correct fast-path, zero provider calls | ✅ plus `/batch vcb visa`, `/trace`, `/undo`, typo guard; 0 provider calls with all provider keys set. Note: `/batch vcb signature` returns "không tìm thấy cụm" because the card is named `VCB Visa Signature` (pre-existing, pinned) |
| P1-TG-2 | Telegram provider outage | 429/503 from all providers | compact fallback, no provider JSON dump | ✅ Groq 429 / Mistral 503 / Gemini 429; sentinel body never reaches Telegram; no ledger write |
| P1-WF-1 | GitHub workflows | search changed module references | all Worker test/deploy/backup workflows remain valid | ✅ no workflow references a moved file; `wrangler deploy --dry-run` OK; deploy only triggers on `main` |
| P1-REG-1 | Regression | full Worker test command | all tests pass | ✅ `pnpm --dir bridges/cloudflare-worker test`: 109/109 (baseline 30/30) |

## Mandatory commands

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
npm run smoke:mcp
```

Production smoke requires configured `BRIDGE_API_TOKEN`; do not print the token.

Results (2026-11-23, re-run after the `isReadOnlySql` fix): suite 109/109 pass; `npm run smoke:mcp` exit 0 against production (`main`), and `scripts/mcp_smoke.mjs` with
`MCP_ENDPOINT=http://127.0.0.1:<port>/mcp` exit 0 against the refactored Worker running locally on live Turso (read-only). The token was
read from `.env.local` by the process only and never printed.
