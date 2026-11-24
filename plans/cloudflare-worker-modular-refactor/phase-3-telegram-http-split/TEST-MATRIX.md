# Phase 3 — Test Matrix

| ID | Area | Evidence |
|---|---|---|
| P3-TG-1 | Deterministic commands | `phase1-telegram`: `/batch`, `/autopay`, `/balance`, `/trace`, `/debts`, `/today`, `/recent`, `/undo` make 0 AI calls and no ledger writes. |
| P3-TG-2 | Webhook auth | `phase2-ledger`: missing/wrong secret and unauthorized chats produce 0 SQL and 0 outbound calls. |
| P3-TG-3/4 | Approvals | `phase2-ledger`: submit/update/delete/undo/Auto-Pay, stale, forged, cross-chat, expired and replayed decisions; invalid actions cause no state change. Validation may perform read-only session queries. |
| P3-TG-5/6 | Provider/agent | `phase1-telegram`: 429/503/timeout gives a compact response without raw provider content; tool-free transaction claims require grounding and cannot write. |
| P3-HTTP-1 | MCP | `phase1-contract` goldens and local/live read-only smoke: handshake, headers, 46 tools, fingerprint `fnv1a-6655eb31`. |
| P3-HTTP-2 | OAuth | `phase1-contract`: discovery, registration, PKCE, token exchange and refresh. |
| P3-HTTP-3/4 | Samsung/REST | `phase2-ledger`: signed drafts, tampering, expiry, replay, explicit confirmation and fail-closed REST auth; provider errors are redacted. |
| P3-HTTP-5 | Snapshot/settings/OpenAPI | Snapshot/transaction auth, shape and cache tests; settings integration tests; local D1 differential against `main`; OpenAPI SHA-256 `2d57f04ef6ce602c081917b506029ac85d02e780fc2ad5ec139b730d358f081b`. |
| P3-HTTP-6 | AI endpoints | Approved 10s timeouts for Samsung/model discovery and approved async prompt-parser fix; success, timeout and redacted fallback tests. |
| P3-ARCH-1 | Dependencies | `architecture.test.mjs`: no transport imports of ledger/infrastructure internals, no transport-owned financial SQL, no import cycles, required module headers. |
| P3-SIM-1 | Simulator | `phase1-contract` tests all seven scenarios, including `all` and `autopay_batch`, with 0 DB and outbound calls. |
| P3-SAFETY-1 | Data safety | Live Turso writes `0`; local/in-memory D1 fixtures and mock providers only. Read-only schema inspection found missing `transactions.idempotency_key`. |
| P3-BUILD-1 | Build | Post-review full suite, focused suite and Wrangler `deploy --dry-run` pass. |

## Commands and results

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/architecture.test.mjs tests/phase1-contract.test.mjs tests/phase1-telegram.test.mjs tests/phase2-ledger.test.mjs tests/bridge-upgrade.test.mjs
node --test --test-force-exit tests/*.test.mjs
CI=1 WRANGLER_SEND_METRICS=false npx --no-install wrangler deploy --dry-run
# Start a loopback-only Wrangler on port 18881 with --local --env-file ../../.env.local first.
MCP_ENDPOINT=http://127.0.0.1:18881/mcp node --env-file=../../.env.local "$(command -v npm)" run smoke:mcp
```

- Focused suite: **101/101 passed** after review.
- Full suite: **191/191 passed** after review.
- Database fallback/ledger reliability subset: **53/53 passed**.
- Real abort-signal timing against mock providers: Samsung/model discovery aborted after **10,024 ms**.
- Differential: **22** read/preview fixture cases match `main`, with 0 SQL writes and 0 outbound calls.
- Post-review local smoke: Turso connected, fallback false, health `ok`, Auto-Pay `confirmation_required`; no live transaction written.
- Post-review Wrangler dry-run: passed, no deployment.
- Independent full-diff review of `87e61ac`: **APPROVE / no significant issues**.
- An earlier full run had one timing-sensitive Turso timeout test fail; it passed in isolation and in subsequent full runs.
