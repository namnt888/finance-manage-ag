# Phase 5 — Test Matrix

## 5A Scheduler safety

| Case | Expected |
|---|---|
| No settings record | documented default behavior |
| Settings query throws | no automatic salary/service write; structured scheduler error |
| Settings JSON invalid | no automatic write; no silent defaults |
| Settings explicit auto-transfer disabled | no write |
| Service transfer source leg fails | no income leg |
| Service transfer target resolution fails | atomic operation leaves no partial leg |
| Retry same cycle | idempotency replay; no duplicate UUIDs |
| Telegram notification | only after atomic commit |

## 5B Auto-Pay split

- all `upsert/get_card_autopay_cycles` aliases unchanged,
- Telegram `/autopay` and `/batch` identical,
- 08:00/17:00 cron state transitions identical,
- mixed-cycle completion/reversal identical,
- simulator unchanged.

## 5C Analytics split

- 46 tool count and fingerprints unchanged,
- all fullpower operation names and schemas unchanged,
- analytics totals/filters/pagination identical to baseline,
- validation/idempotency behavior unchanged,
- D1/Turso fallback behavior unchanged.

## Shared gates

```bash
cd bridges/cloudflare-worker
node --test --test-force-exit tests/*.test.mjs
npx wrangler deploy --dry-run
npm run smoke:mcp
```

Every PR requires independent read-only code review approval.
