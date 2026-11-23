# Phase 2 — Ledger isolation

Base: `3b5d457` (includes Phase 1 merge `59bbbb4`). Branch: `refactor/phase-2-ledger-isolation`.

| Former owner: Worker `src/index.js` | New owner under `bridges/cloudflare-worker/src/` |
|---|---|
| Category inference, single/batch lookup, sanitized previews, SQL/parameter preparation | `ledger/category.mjs`, `ledger/prepare.mjs` |
| Guarded SQL, affected-count check, original UUID lookup/duplicate receipt | `ledger/duplicate_guard.mjs` |
| Single/batch commit, primary reads, checkpoint, sheet target collection | `ledger/submit.mjs`, existing submission pipeline |
| UUID/smart match, reconciliation gate, conditional update, single/cascade/batch delete | `ledger/mutation_resolver.mjs`, `ledger/reconciliation_lock.mjs`, `ledger/update.mjs`, `ledger/delete.mjs` |
| Account/cashback and person debt receipt views | `ledger/summaries.mjs` |
| Confirmation and operation replay dispatch | `ledger/service.mjs`, using the existing `runIdempotent` |
| Bounded post-commit FULL_SYNC | `infrastructure/gas.mjs`, injected into the service |

**Size:** `src/index.js` 6,638 → 5,092 lines (**−1,546**, `wc -l`). No OAuth/AI routing or statement analytics moved.

**Compatibility:** 46 MCP tools, full registry `fnv1a-6655eb31`; read/write/simulate `fnv1a-fb2cd30e` / `fnv1a-91b730d1` / `fnv1a-2df47c44`. Schema/order goldens unchanged. No DB migration. Same UUID receipts, calculation inputs, duplicate warning and per-item counts. GAS failure is post-commit, not a reason to retry.

**Intentional safety differences:** See [caller migration notes](README.md#caller-migration-notes) for strict REST/Samsung body confirmation and disabling non-atomic Postgres submissions. A derived leg-key collision now rolls back rather than accepting an incomplete transfer/yield. An UPDATE affecting no row does not report a successful edit or call GAS. Explicit Telegram text confirmation forwards approval and the draft replay key just like the button.

**Verification:** [Test matrix](TEST-MATRIX.md), [caller/workflow impact](IMPACT-CHECKLIST.md). Baseline 109/109. Local Worker smoke used authenticated loopback, Turso connected with fallback disabled; only write-shaped live call was Auto-Pay `confirm:false`. Both simulator scenarios passed. `wrangler deploy --dry-run` bundled successfully.

**Data safety:** Live Turso writes = **0**. Confirmed writes only in ephemeral Wrangler local D1 or in-memory SQLite; fixture directories disposed and connections closed. No live GAS/Telegram notification. No credentials or dashboard snapshot staged.

**Final test runs (`4c7b899`):** Full suite **122/122**; focused integrations **51/51** (subset). Wrangler dry-run **815.52 KiB**, gzip **171.55 KiB**. Simulator, MCP chain and read-only local/live smoke rerun after the review fixes.

**Review:** Initial read-only code review of `261af36` requested changes. All five findings addressed: Telegram picker gates both approvals and retains one draft key; Samsung confirms the reviewed payload without parsing again; undo uses a linked UUID and lists cascade IDs; key-based duplicate receipts prefer the key and resolve the stored paired leg. Regression cases in `phase2-ledger.test.mjs` use only fixtures.

Second review (`aba0830`): draft buttons now carry the pending ID; `/undo` verifies the logical root when the latest physical row is a leg; keyed paired receipts survive memo edits. Each has a fixture regression.

Final follow-up: multiline transfer notes also resolve their root on `/undo`. The independent read-only code-review agent's verdict on the final code revision `4c7b899`: **“No significant issues found in the reviewed changes.”**

**Release:** [PR #12](https://github.com/namnt888/finance-manage-ag/pull/12) remains open by owner decision. No merge commit. Production deployment not performed.

## Independent review follow-up (REQUEST CHANGES)

The final independent review reproduced a medium-severity approval-binding defect in `/webhook/samsung`:

- Preview creates a client-visible `parsed` object and idempotency key.
- Confirmation accepts a newly client-supplied `parsed` payload.
- The server does not prove that confirmed data matches the previewed data.
- A caller can preview `123 VND / "reviewed 123"` and then confirm `999999 VND / "not what was reviewed"` with the same key; the tampered amount is committed.

Phase 2 therefore remains **BLOCKED / NOT MERGED** until this is fixed and retested in the Phase 2 branch.

Required remediation:

1. Issue a server-bound confirmation token or persist a server-side draft/fingerprint at preview.
2. On confirmation, rebuild the transaction from the trusted draft; do not trust a second client-supplied `parsed` object.
3. Include all economic fields in the binding: account, target, amount, final price, category, person, notes, type, subtype, occurred_at, cycle tags and idempotency key.
4. Reject mismatch with a structured error and no DB/GAS side effect.
5. Add tamper regression test and rerun full tests, simulator, architecture and review-agent approval.

Current head remains `fc803d8`; there is no merge commit.
