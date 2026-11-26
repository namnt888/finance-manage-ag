# Phase 5D — Recovery Status

Status: **incomplete**. Do not treat the recovery as deployed or Phase 5D as done.

## PR, CI, and deployment evidence

- GitHub reports PR #25 as **OPEN** (`38925a9` → base `5d59369`), while `main` is `3e6e639`, a merge commit whose second parent is the PR head. Treat this API/branch-state discrepancy as unresolved rather than claiming a normal PR merge.
- PR run #45651371114 passed its test job; deployment was skipped. The main run #45641071276 passed tests and the Worker deploy step, but **failed** “Verify production Turso bridge.” There is no verified run for current main `3e6e639`.
- The deployments API returned 403 and the production MCP endpoint could not be reached in the earlier read-only check. Current production build ID is **unknown**; a successful deploy step is not production verification.

## Verified locally

- Follow-up branch: `copilot/phase5d-evidence-recovery`, based on `main` `3e6e639`. No commit or push was made.
- `finance_read` now continues across operation-level exceptions, returns safe per-operation errors and marks partial/all-error batches; direct MCP `ping` remains database-independent. The five-operation incident shape is covered with isolated fake failures, not production data.
- Telegram now handles combined natural-language “latest transaction + balance” requests by reading both for the resolved account names; the added fixture verifies account scoping and no AI call.
- The installed `@libsql/client/web` implementation translates `libsql://` into HTTPS transport when creating its HTTP client. A local construction test passes; this does not verify the live Worker secret value, token validity, or database connectivity.
- Focused Node 22 tests: **48/48** for DB/Turso, Telegram, and release behavior; **32/32** for schema, analytics, and Phase 5D.
- Python snapshot test: **1/1**. Wrangler deploy dry-run succeeded; it did not publish.
- Shop update regression confirms one `FULL_SYNC` uses the committed shop mapping. An HTTP 503 is not automatically retried; an explicit later sync rebuilds from current DB data. `is_sync_sheet=NULL` is included and `false` rows are excluded. This does not resolve the historical production timeout.
- Cashback regression covers multiple cards and cycles, including non-VIB installment subtype with no notes. The affected estimate, remaining cap and min-spend status are `null`; VIB remains unaffected. The underlying stored cycle aggregate is not corrected.
- The analytics golden was regenerated for the reviewed response and query changes. Latest full Worker suite: **315/315**. An earlier run was contaminated by orphaned Wrangler workers from a prior test run; after stopping those specific processes, the full suite passed, including the D1 fallback integration test.

## Implemented but not applied live

- Telegram webhook accepts current/previous secrets during rotation, and webhook registration preserves pending updates. Mocked tests pass; no production secret was rotated and no real recipient delivery was verified.
- Sheet contents remain **unknown** after the earlier `GAS_SYNC_TIMEOUT`. No GAS retry/probe or independent Sheet read was performed. Local tests verify the shop-update request shape and `is_sync_sheet` filtering only. A timeout does not prove success or failure; do not retry it without independent evidence that the original request is no longer in flight.
- Cloudflare/GitHub secret values and token expiry were not accessible for verification; no values were read or exposed. `wrangler.toml` has the D1 `DB` binding and local schema includes the attribution migration, but the deployed D1 schema was not queried. Production status/build ID and the original five-operation response remain unverified.
- Cashback attribution now uses explicit real entries per transaction/card/cycle. Migration `09_add_cashback_entry_mode` marks legacy attribution `unknown`; it has **not** been applied live. Affected non-VIB installment cycle aggregates are returned as `null`, not recomputed. Explicit savings-interest allocation remains open and unknown amounts stay null.
- Obsidian upsert path/confirmation guards were tightened and unsupported TPBank cashback-rate claims removed. No Vault commit was made; all eight requested TPBank rules remain unverified.
- Dashboard snapshot was not edited. No live database, GAS, or Vault write was performed, and this local follow-up was not deployed.
