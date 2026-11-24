# Phase 2 — Ledger isolation

Base: `3b5d457` (includes Phase 1 merge `59bbbb4`). Branch: `refactor/phase-2-ledger-isolation`.

## Current disposition — code `87e9214`

PR #12 is open; **do not merge or deploy**. Whole-branch review at `5d217fb` identified three
remaining payment defects. Follow-ups `02f1be4` and `87e9214` addressed them; the independent
review of the last correction returned **APPROVE**. This is a code-review result, not production approval.

**175/175 full Worker tests; 93/93 focused (subset); Live Turso writes = 0.** Both simulator
scenarios, the standard loopback live-Turso MCP smoke (including `confirm:false` Auto-Pay preview),
and Wrangler dry-run passed. A separate `confirm:false` ledger delete preview **did not pass** on
live Turso: read-only metadata confirmed that `transactions.idempotency_key` is absent. The repository's
[existing migration 08](../../../database/d1/08_add_transaction_idempotency.sql) is a rollout
prerequisite. It was **not** run. Verify the target schema and repeat that preview before release.

The final code binds Telegram decisions to the reviewed targets, including transfer destinations;
the reminder itself never authorizes a payment. Update/delete compare row versions and linked sets
inside the final DML. Receipt lookup and frozen-reference checks run in the atomic submission batch.
An unacknowledged write retains its claim; retries cannot silently post again. Auto-Pay records both
legs and bookkeeping together; a manual reversal reopens only the uncovered card in a mixed cycle.

| Former owner: Worker `src/index.js` | New owner under `bridges/cloudflare-worker/src/` |
|---|---|
| Category inference, single/batch lookup, sanitized previews, SQL/parameter preparation | `ledger/category.mjs`, `ledger/prepare.mjs` |
| Guarded SQL, affected-count check, original UUID lookup/duplicate receipt | `ledger/duplicate_guard.mjs` |
| Single/batch commit, primary reads, checkpoint, sheet target collection | `ledger/submit.mjs`, existing submission pipeline |
| UUID/smart match, reconciliation gate, conditional update, single/cascade/batch delete | `ledger/mutation_resolver.mjs`, `ledger/reconciliation_lock.mjs`, `ledger/update.mjs`, `ledger/delete.mjs` |
| Account/cashback and person debt receipt views | `ledger/summaries.mjs` |
| Confirmation and operation replay dispatch | `ledger/service.mjs`, using the existing `runIdempotent` |
| Bounded post-commit FULL_SYNC | `infrastructure/gas.mjs`, injected into the service |

**Final size:** `src/index.js` 6,638 → 4,997 lines (**−1,641**, `wc -l`). No OAuth/AI routing or statement analytics moved.

**Compatibility:** 46 MCP tools, full registry `fnv1a-6655eb31`; read/write/simulate `fnv1a-fb2cd30e` / `fnv1a-91b730d1` / `fnv1a-2df47c44`. Schema/order goldens unchanged. No DB migration. Same UUID receipts, calculation inputs, duplicate warning and per-item counts. GAS failure is post-commit, not a reason to retry.

**Intentional safety differences:** See [caller migration notes](README.md#caller-migration-notes) for strict REST/Samsung body confirmation and disabling non-atomic Postgres submissions. A derived leg-key collision now rolls back rather than accepting an incomplete transfer/yield. An UPDATE affecting no row does not report a successful edit or call GAS. Explicit Telegram text confirmation forwards approval and the draft replay key just like the button.

**Verification:** [Test matrix](TEST-MATRIX.md), [caller/workflow impact](IMPACT-CHECKLIST.md). Baseline 109/109. Local Worker smoke used authenticated loopback, Turso connected with fallback disabled; only write-shaped live call was Auto-Pay `confirm:false`. Both simulator scenarios passed. `wrangler deploy --dry-run` bundled successfully.

**Data safety:** Live Turso writes = **0**. Confirmed writes only in ephemeral Wrangler local D1 or in-memory SQLite; fixture directories disposed and connections closed. No live GAS/Telegram notification. No credentials or dashboard snapshot staged.

**Before Samsung signing (`4c7b899`):** Full suite **122/122**; focused integrations **51/51** (subset). Simulator, MCP chain and read-only local/live smoke passed.

**Review:** Initial read-only code review of `261af36` requested changes. All five findings addressed: Telegram picker gates both approvals and retains one draft key; Samsung confirms the reviewed payload without parsing again; undo uses a linked UUID and lists cascade IDs; key-based duplicate receipts prefer the key and resolve the stored paired leg. Regression cases in `phase2-ledger.test.mjs` use only fixtures.

Second review (`aba0830`): draft buttons now carry the pending ID; `/undo` verifies the logical root when the latest physical row is a leg; keyed paired receipts survive memo edits. Each has a fixture regression.

Final follow-up: multiline transfer notes also resolve their root on `/undo`. The independent read-only code-review agent's verdict on the final code revision `4c7b899`: **“No significant issues found in the reviewed changes.”**

**Release:** [PR #12](https://github.com/namnt888/finance-manage-ag/pull/12) remains open by owner decision. No merge commit. Production deployment not performed.

## Samsung approval-binding fix

The later independent review rejected `fc803d8`: Samsung repeated the client-supplied `parsed` object at confirmation. The route now signs the entire canonical draft with a server-only HMAC key and a five-minute expiry. It submits only the verified draft, through the existing keyed replay handler. No schema change. See the [caller migration notes](README.md#caller-migration-notes).

**Evidence:** the `123 VND / reviewed 123` regression rejects a modified echo with `400 PREVIEW_MISMATCH`, no SQL or outbound calls, and identical SQLite state. Valid confirmation stores the original amount and note; replay returns the same UUID with no state change. Missing/invalid/expired tokens and missing server configuration fail closed. REST's strict boolean gate is unchanged.

The full-branch review of `cb5aa8f` requested three additional fixes. The token now also binds the resolved ledger plan (server-owned template names, every leg's bound values, receipt and fingerprint). Changes to lookup data cannot redirect a confirmed payment. Samsung declines unsupported transfer price adjustments before issuing a token. Unmarked yield groups from the legacy RPC require explicit group deletion; no inferred row is auto-deleted.

**Fix verification (`4ac2a2c`):** **126/126** full; **35/35** Samsung/ledger/MCP/architecture focused (subset); simulator `all` and `autopay_batch` with zero SQL/outbound; Wrangler dry-run passed. Live Turso writes = **0**; tests used only local fixtures. No production keys were set, no deploy or merge performed.

**Independent re-review:** post-commit account/debt summaries and the GAS recipient now use the signed IDs, including after renames. Legacy yield detection binds each selected ID once and distinguishes groups by topology and historical memos rather than today's names. Final code-review agent verdict on `4ac2a2c`: **APPROVE — no significant issues found in the reviewed changes.**

## Final full-branch review follow-up (REQUEST CHANGES)

Independent review of the complete final branch found additional security/correctness gaps. Some existed before Phase 2, but all intersect directly with the newly isolated ledger/caller boundary and must be explicitly dispositioned before merge.

1. **Critical — Telegram webhook destructive callbacks lack source authentication.**
   - Validate Telegram webhook secret/token and configured authorized chat IDs.
   - Require a server-side pending approval for `del_ok`, not a client UUID alone.
2. **High — Telegram approvals are not bound to the reviewed action.**
   - Encode approval ID in every update/delete/submit callback.
   - Match the callback to a stored pending action with expiry and reviewed fingerprint.
   - A stale button must not execute a newer session action.
3. **High — linked transfer/yield legs can be updated independently.**
   - Reject structural updates to linked legs, or update the complete logical group atomically.
   - Do not allow one leg's amount/account/type/date to diverge from its pair/group.
4. **High — update/delete idempotency checkpoint can be lost after commit.**
   - Persist the completed idempotency checkpoint immediately after atomic DML and before fallible summary/GAS reads.
   - Post-commit receipt failures must become warnings, not trigger deletion of the processing claim and permit a second mutation.

Status at that review: **BLOCKED — not merge ready**. See current disposition above.

Final follow-up `22c275f` makes all update/delete summaries and GAS targets use frozen account/person IDs, and forces a FULL_SYNC of the previous person/cycle when `is_sync_sheet` is disabled. Full suite **177/177 pass**; Wrangler dry-run **835.01 KiB / 180.60 KiB gzip**; independent final review **APPROVE**.

**Release status:** `DONE — REVIEW APPROVED — MERGED` in PR #12, merge `fa00523`. No production deployment performed by Phase 2.

### Verification and independent decision at `15f0ffb`

Webhook ingress now requires both a secret and an authorized chat before SQL/outbound calls. Interactive
ledger drafts, edits and undo/delete decisions use a five-minute HMAC-bound current session action;
selection changes rotate the ID and a primary compare-and-swap consumes it. Normal transfer/yield edits
(including notes) are rejected on either side. Confirmed update, single delete and batch delete checkpoint
before summary/GAS; injected downstream failures returned committed receipts and replayed without DML.

131/131 full; 49/49 focused (subset). Loopback Wrangler with live Turso: MCP chain passed, no fallback,
only `confirm:false` on a mutation-shaped call. `finance_simulate` `all` and `autopay_batch` and dry-run passed.
Entry point 6,638 → 4,968 lines (−1,670). **Live Turso writes = 0.**

**Independent whole-branch code review: REQUEST CHANGES (9 High).** Passing tests do not close these:

1. Couple reviewed row versions/cascade UUIDs to the final update/delete statement, not just its preflight.
2. Bind salary, services and Auto-Pay payment buttons to reviewed amounts and single-use decisions.
3. Include recorded Auto-Pay pairs and historically reparented yield pockets in linked-update protection.
4. Prevent a single or batch delete of just the helper side of a linked group.
5. Keep the batch replay claim if a duplicate-receipt lookup fails after commit.
6. Do not release a claim when the database acknowledgement was lost and commit status is unknown.
7. Check existence of frozen Samsung references inside the writing transaction.
8. Use frozen person/account IDs, not reused names, for bound batch summaries and sheet refresh.
9. Fail closed if the direct REST submit path lacks a configured bridge token.

The review is a release block, not an approval of this revision. No merge/deployment.
