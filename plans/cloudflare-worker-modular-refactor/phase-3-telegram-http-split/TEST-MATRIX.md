# Phase 3 — Test Matrix

| ID | Area | Verification |
|---|---|---|
| P3-TG-1 | Deterministic commands | `/batch`, `/autopay`, `/balance`, `/trace`, `/debts`, `/today`, `/recent`, `/undo` use 0 AI calls |
| P3-TG-2 | Webhook auth | missing/wrong secret and disallowed chat fail before SQL/outbound |
| P3-TG-3 | Approval binding | submit/update/delete/undo/Auto-Pay callbacks require exact approval ID and fingerprint |
| P3-TG-4 | Stale actions | stale, replayed, cross-chat and expired callbacks create no side effect |
| P3-TG-5 | Provider outage | 429/503/timeout gives compact fallback, never leaks raw body/headers |
| P3-TG-6 | Natural agent | grounded tool selection, no destructive call without approval |
| P3-HTTP-1 | MCP | initialize/tools/list/ping/status/health unchanged; 46 tools/fingerprints |
| P3-HTTP-2 | OAuth | discovery, registration, PKCE, token exchange/refresh unchanged |
| P3-HTTP-3 | Samsung | signed draft and replay behavior unchanged |
| P3-HTTP-4 | REST | direct submit fails without token; explicit `confirm=true` gate unchanged |
| P3-HTTP-5 | Snapshot/settings | response schemas and cache policy unchanged |
| P3-ARCH-1 | Dependencies | transport modules do not import ledger internals or own SQL |
| P3-SIM-1 | Simulator | all scenarios produce 0 DB/GAS/Telegram/provider calls |
| P3-SAFETY-1 | Data safety | Live Turso writes = 0; local fixtures cleaned |
| P3-BUILD-1 | Build | full tests and Wrangler dry-run pass |

## Mandatory

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
npx wrangler deploy --dry-run
npm run smoke:mcp
```
