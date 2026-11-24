# Phase 4 — Test Matrix

| ID | Area | Required verification |
|---|---|---|
| P4-ARCH-1 | Import graph | no cycle; layer allowlists hold |
| P4-ARCH-2 | SQL ownership | no financial SQL outside repositories/domain modules |
| P4-ARCH-3 | File budgets | composition root <=300; module soft limits respected or allowlisted |
| P4-COMPAT-1 | Old callers | legacy aliases/re-exports work during compatibility window |
| P4-COMPAT-2 | Removal | dead compatibility exports removed with no caller failure |
| P4-TG-1 | Telegram E2E | complete message/callback corpus routes deterministically |
| P4-TG-2 | Telegram security | secret/chat/approval/expiry/replay checks precede SQL/outbound |
| P4-AI-1 | Provider failures | timeout/rate-limit returns compact sanitized output |
| P4-MCP-1 | Contract | initialize/list/ping/health version and fingerprints unchanged |
| P4-ROLL-1 | Rollback | previous version compatibility and smoke sequence documented/testable |
| P4-SCHEMA-1 | Migration gate | deployment fails or blocks when required schema absent |
| P4-OBS-1 | Error metadata | code/phase/timing logged without secrets/provider payload |
| P4-SAFETY-1 | Side effects | simulator/live read-only checks create zero writes |
| P4-BUILD-1 | Release | full suite + dry-run + production smoke pass |

## Commands

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
npx wrangler deploy --dry-run
npm run smoke:mcp
```
