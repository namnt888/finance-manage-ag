# Phase 1 — Test Matrix

| ID | Area | Input/action | Expected result |
|---|---|---|---|
| P1-SIM-1 | MCP simulator | `finance_simulate scenario=all` | No DB/GAS/Telegram/provider side effect |
| P1-MCP-1 | MCP handshake | initialize → tools/list → ping | Same bridge/schema version, 46 tools, stable fingerprint |
| P1-MCP-2 | DB diagnostics | database status → health | active_database=turso in production; connected; fallback false |
| P1-MCP-3 | Facades | `/mcp/read`, `/mcp/write`, `/mcp/simulate` | Same one-action behavior |
| P1-DB-1 | Turso timeout | injected failing primary read | sanitized timeout/unavailable and no uncontrolled retry |
| P1-DB-2 | D1 fallback | Turso read failure + D1 read available | read succeeds with fallback flag |
| P1-DB-3 | Fail-closed write | Turso write failure + D1 available | write throws; D1 never receives write |
| P1-AUTH-1 | OAuth discovery | protected-resource + OAuth routes | exact previous metadata and status |
| P1-AUTH-2 | Token verification | valid/invalid HMAC/OAuth tokens | unchanged accept/reject behavior |
| P1-RESP-1 | JSON/MCP response | protocol responses | same headers: version, schema, tool count, fingerprint, cache policy |
| P1-ERR-1 | Structured error | validation/runtime error | message and `data.error_code` preserved |
| P1-TG-1 | Telegram deterministic router | `/batch vcb signature`, `/autopay`, `/balance VIB` | correct fast-path, zero provider calls |
| P1-TG-2 | Telegram provider outage | 429/503 from all providers | compact fallback, no provider JSON dump |
| P1-WF-1 | GitHub workflows | search changed module references | all Worker test/deploy/backup workflows remain valid |
| P1-REG-1 | Regression | full Worker test command | all tests pass |

## Mandatory commands

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
npm run smoke:mcp
```

Production smoke requires configured `BRIDGE_API_TOKEN`; do not print the token.
