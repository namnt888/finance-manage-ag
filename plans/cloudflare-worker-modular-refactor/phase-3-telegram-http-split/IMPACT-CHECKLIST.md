# Phase 3 — Impact Checklist

## Telegram

- [ ] deterministic commands bypass providers
- [ ] webhook secret required
- [ ] authorized chat restriction enforced
- [ ] approval ID/fingerprint/expiry/single-use preserved
- [ ] stale/cross-chat callbacks fail without SQL/GAS
- [ ] callback and message confirmation share the same service policy

## AI/provider

- [ ] provider discovery and fallback remain isolated
- [ ] raw provider errors never reach users
- [ ] tool selection preserves grounding
- [ ] timeout/retry budgets bounded

## HTTP/MCP/OAuth

- [ ] 46 tools and fingerprints unchanged
- [ ] headers/version/cache unchanged
- [ ] OAuth discovery/PKCE/token flows unchanged
- [ ] Samsung signed draft unchanged
- [ ] REST auth/confirm unchanged
- [ ] snapshot/settings/OpenAPI unchanged

## Architecture

- [ ] no financial SQL in `telegram/*` or `http/routes/*`
- [ ] no provider import in domain/ledger modules
- [ ] dependencies injected by composition root
- [ ] no import cycle
- [ ] module headers/comments complete

## Safety

- [ ] no live Turso transaction
- [ ] no real Telegram/GAS/provider call in tests
- [ ] no secrets or snapshot committed
- [ ] no production deploy
