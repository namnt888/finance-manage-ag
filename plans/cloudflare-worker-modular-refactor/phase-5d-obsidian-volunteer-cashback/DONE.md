# Phase 5D — Recovery Status

Status: **incomplete**. PRs #23 and #24 were merged and deployed; recovery fixes were developed on `fix/telegram-phase5d-recovery`. Check PR and workflow status and production build ID before assuming recovery is deployed.

## Verified

- Production smoke reported 47 tools and Turso connected without fallback. The production cashback summary subsequently failed; the recovery branch fixes the SQLite query and reports incomplete attribution instead of inventing amounts.
- Six Tuấn transactions have the requested shop IDs and their original Sheet inclusion flags restored. A subsequent sync timed out; its outcome on the Sheet is unknown.
- The Shinhan installment returns real cashback `0` and volunteer cost `625,800 VND` using the recovery code against Turso; this is not a production API verification.
- Recovery branch: Worker tests 308/308 and Wrangler dry-run pass. Preview guards prevent unconfirmed `sync_person_sheet` and `save_learned_alias` operations from executing; an added regression covers `subtype=installment` without notes.

## Open

- Verify Telegram end-to-end with a real message and rotate the exposed webhook secret safely without dropping pending updates.
- Verify the actual Google Sheet independently after the timeout.
- Reconcile non-VIB installment eligibility in card-cycle estimates and caps; allocate savings interest explicitly before reporting net volunteer balance.
- Review Obsidian upsert safety and verify all requested TPBank card rules.
- Verify the recovery PR, production deployment and live smoke independently. Preserve the unrelated local snapshot change.
