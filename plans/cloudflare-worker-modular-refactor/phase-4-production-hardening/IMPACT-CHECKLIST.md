# Phase 4 — Impact Checklist

## Compatibility

- [ ] aliases/re-exports inventoried
- [ ] active callers proven
- [ ] dead shim removal tested
- [ ] docs/examples updated

## Architecture

- [ ] import graph has no cycles
- [ ] transport cannot import ledger/infrastructure internals
- [ ] financial SQL ownership enforced
- [ ] composition root/file-size gates pass
- [ ] every module has required header

## Telegram/HTTP

- [ ] complete fixture corpus
- [ ] deterministic routes never call AI
- [ ] auth/approval checked before side effects
- [ ] provider failure output sanitized
- [ ] Samsung/MCP/OAuth/REST contracts preserved

## Operations

- [ ] schema prerequisite checked before deploy
- [ ] rollback commands documented
- [ ] smoke sequence passed
- [ ] error/version/timing metadata complete
- [ ] no secrets/provider bodies exposed

## Safety

- [ ] simulator makes zero DB/GAS/Telegram/provider calls
- [ ] live Turso writes = 0 during verification
- [ ] no snapshot or `.env.local` committed
