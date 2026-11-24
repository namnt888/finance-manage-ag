# Phase 5 — Test Matrix

## 5A Scheduler safety

| Case | Expected | Result |
|---|---|---|
| No settings record | documented default behavior | PASS; defaults remain read-only until scheduled execution |
| Settings query throws | no automatic salary/service write; structured scheduler error | PASS; `SYSTEM_SETTINGS_READ_FAILED` |
| Settings JSON invalid | no automatic write; no silent defaults | PASS; malformed JSON, null, array, primitive and invalid nested types rejected |
| Settings explicit auto-transfer disabled | no write | PASS; disabled/off-hour behavior unchanged |
| Service transfer source leg fails | no income leg | PASS; fixture trigger rolls back both legs and claim |
| Service transfer target resolution fails | atomic operation leaves no partial leg | PASS; no rows or notification |
| Service transfer target leg fails | no source leg | PASS; fixture trigger rolls back the atomic batch |
| Retry same cycle | idempotency replay; no duplicate UUIDs | PASS; original UUIDs, no ledger DML or duplicate transfer notice |
| Concurrent ticks / changed payload | one pair; conflicting cycle key rejected | PASS |
| Lost commit acknowledgement | keep claim; no blind retry | PASS; `WRITE_OUTCOME_UNKNOWN` then `IDEMPOTENCY_IN_PROGRESS` |
| Legacy partial transfer / duplicate-check read failure | no automatic repair or unsafe write | PASS |
| Telegram notification | only after atomic commit | PASS; both rows exist before mocked notification |
| Balance summary failure | no fabricated balance or repeated transfer | PASS; safe receipt error and original keyed result retained |
| Wired Worker hourly cron | dispatch through keyed ledger; observable settings error | PASS; isolated D1 and redacted structured event |

### Executed 5A verification

| Gate | Result |
|---|---|
| Full Worker suite | **283/283 PASS** |
| Focused scheduler / ledger / simulator / observability / architecture | **138/138 PASS** |
| Scheduler regressions | **23/23 PASS**; initial characterization was 2 pass / 12 fail before the fix |
| `finance_simulate` | `all` and `autopay_batch` PASS, `database_touched=false` |
| Local authenticated MCP smoke | PASS; 46 tools, `fnv1a-6655eb31`, healthy Turso primary, fallback false, Auto-Pay `confirm=false` |
| Wrangler deployment dry-run | PASS; no production deployment |
| Independent review | **APPROVE — No significant issues found**; complete branch diff at `6fb2d69`, no unresolved P0/P1 |

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/phase5-scheduler.test.mjs tests/phase2-ledger.test.mjs \
  tests/phase2-atomic-receipts.test.mjs tests/phase4-simulator.test.mjs \
  tests/phase4-observability.test.mjs tests/architecture.test.mjs
```

Full logs are session-local, not repository artifacts. MCP smoke used an isolated local Wrangler instance with credentials loaded from the local environment file without printing them. It exercised reads and `confirm=false` only; no live cron was invoked. The helper and its local state were removed. All scheduler writes and failure injection used in-memory SQLite/D1; no real GAS, Telegram or provider request was sent. Live Turso writes = **0**.

## 5B Auto-Pay split

- all `upsert/get_card_autopay_cycles` aliases unchanged,
- Telegram `/autopay` and `/batch` identical,
- 08:00/17:00 cron state transitions identical,
- mixed-cycle completion/reversal identical,
- simulator unchanged.

### 5B results

Characterization first: `tests/phase5-autopay.test.mjs` and `tests/fixtures/phase5-autopay-golden.json` were committed
(`197ddef`) against the pre-split `autopay_cycle.mjs`, then the split had to reproduce the 76-step transcript exactly
(tool results, every Telegram send/edit with keyboards, every DML statement and parameter, read counts, final
cycle/item state).

| Requirement | Evidence | Result |
|---|---|---|
| Cluster resolution (shared bank, parent-inherited due day, account-number link, Mom banks, standalone, due-day 31 clamp, inactive/no-due excluded) | `get *`, `discover clusters 2027-02` golden steps | PASS |
| VCB Signature `from_due_date=2026-11-23` → `2026-12-15` | golden + coverage assertion; `phase1-telegram` `/batch vcb visa` | PASS |
| Root/items/entries/cards aliases, null aliases, source aliases, validation errors; previews write nothing | 18 `preview`/`error` golden steps | PASS |
| 08:00 T-10, T-1, T-0 and 17:00 transitions, funded skip, chat fallback, missing bot token | 10 `cron` golden steps | PASS |
| Telegram callback idempotency (funded/skip/exec double click), wizard, overview | 33 `callback`/`text`/`session`/`overview` steps | PASS |
| Mixed-cycle reopen, payment rollback, 17:00 replay | `phase2-ledger` Auto-Pay tests | PASS |
| Tool schemas / fingerprint | `phase1-contract` golden; smoke `fnv1a-6655eb31`, 46 tools | PASS |
| Simulator `all` / `autopay_batch` | `phase4-simulator`; smoke `database_touched=false` | PASS |
| Module boundaries | `architecture.test.mjs` Auto-Pay import + no-SQL guards | PASS |

| Command | Result |
|---|---|
| `node --test --test-force-exit tests/*.test.mjs` | **286/286** |
| Focused: `phase5-autopay`, `phase2-ledger`, `phase1-telegram`, `phase1-contract`, `phase4-simulator`, `reviewed-mutations`, `phase5-scheduler`, `architecture` | **149/149** |
| `pnpm exec wrangler deploy --dry-run` | PASS, 878.64 KiB / gzip 189.74 KiB |
| Local Wrangler MCP smoke (initialize → tools/list → ping → database status → health, Auto-Pay read + `confirm=false` preview) | PASS; Turso connected, fallback false, 17 live clusters read |

All writes ran against in-memory SQLite/D1. Live Turso writes = **0**; no real Telegram, GAS or provider call.

## 5C Analytics split

- 46 tool count and fingerprints unchanged,
- all fullpower operation names and schemas unchanged,
- analytics totals/filters/pagination identical to baseline,
- validation/idempotency behavior unchanged,
- D1/Turso fallback behavior unchanged.

| Command | Result |
|---|---|
| `node --test --test-force-exit tests/*.test.mjs` | **290/290** |
| Focused: `phase5-analytics`, `phase1-contract`, `reviewed-mutations`, `phase2-atomic-receipts`, `phase5-scheduler`, `phase4-observability`, `phase4-simulator`, `phase1-database`, `phase1-outage`, `architecture`, `phase1-core` | **181/181** |
| Golden parity (`phase5-analytics`, captured pre-split in `e85052f`, not regenerated) | PASS, 131 steps |
| `pnpm exec wrangler deploy --dry-run` | PASS, 881.71 KiB / gzip 190.40 KiB |
| Local Wrangler MCP smoke + 12 analytics reads against Live Turso | PASS; Turso connected, fallback false, all reads 200 |

All writes ran against in-memory SQLite/D1. Live Turso writes = **0**.

## Shared gates

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
npx wrangler deploy --dry-run
npm run smoke:mcp
```

Every PR requires independent read-only code review approval.
