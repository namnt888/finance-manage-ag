/**
 * Purpose: The transaction-ledger boundary shared by interactive and automation callers.
 * Owns: Confirmation, operation-level replay, and composition of prepare/commit/receipt steps.
 * Dependencies: Injected database adapters, clock/UUID, normalization, idempotency, pipeline and GAS.
 * Invariants: No transport clients. Unconfirmed commands cannot claim a key, issue DML or sync a sheet.
 */
import { BridgeError } from "../core/errors.mjs";
import { createPreparation, packPrepared, unpackPrepared } from "./prepare.mjs";
import { createSummaries } from "./summaries.mjs";
import { createSubmissions } from "./submit.mjs";
import { createMutationResolver } from "./mutation_resolver.mjs";
import { createLockGuard } from "./reconciliation_lock.mjs";
import { createUpdate } from "./update.mjs";
import { createDeletes } from "./delete.mjs";
import { createMutationGuard, reviewOf, staleMutation } from "./mutation_guard.mjs";

const SINGLE = "submit_finance_transaction";
const BATCH = "submit_finance_transactions_batch";

/** Compose once per isolate. Construction performs no I/O and captures no request bindings. */
export function createLedgerService(deps) {
  const preparation = createPreparation(deps);
  const summaries = createSummaries(deps);
  const mutationDeps = {
    ...deps, ...summaries,
    guard: createMutationGuard(deps),
    resolveTransactionForMutation: createMutationResolver({ ...deps, queryNeon: deps.queryPrimary }),
    assertTransactionsUnlocked: createLockGuard({ queryNeon: deps.queryPrimary }),
  };
  const { submitParsedTxnToNeon, submitBatchTxnsToNeon } = createSubmissions({ ...deps, ...preparation, ...summaries });
  const { deleteTxnFromNeon, deleteTxnsBatchFromNeon, previewUndo } = createDeletes(mutationDeps);
  const updateTxnInNeon = createUpdate(mutationDeps);

  function assertAtomicBackend(env) {
    const backend = deps.getDbBackend(env);
    if (backend !== "turso" && backend !== "d1") {
      throw new BridgeError("ATOMIC_WRITE_UNAVAILABLE", "Atomic ledger submissions require Turso or local D1; legacy Postgres has been removed.");
    }
  }

  /** Read-only even with confirm:true; no key claim, commit, rollback or GAS. */
  const previewSubmit = (env, args) => preparation.previewLedgerSubmit(env, SINGLE, args);

  /** Read-only: freeze every resolved leg and the receipt metadata for a signed confirmation. */
  async function prepareBoundSubmit(env, args) {
    const prepared = await preparation.prepareParsedTxnToSqlite(env, args);
    return { plan: packPrepared(prepared), preview: preparation.previewSingle(prepared, args) };
  }

  /** Only the server-verified plan enters here. Explicit confirmation and a replay key are required.
   * All frozen legs commit or roll back together; keyed checkpoint and GAS follow the regular pipeline. */
  function submitBound(env, args, plan) {
    if (args.confirm !== true || !args.idempotency_key || args.idempotency_key !== plan.result.idempotency_key) {
      throw new BridgeError("INVALID_CONFIRMATION_TOKEN", "Missing confirmed ledger plan");
    }

    assertAtomicBackend(env);
    const prepared = unpackPrepared(plan);
    return deps.runIdempotent(deps.queryNeon, env, SINGLE, args, (checkpoint) =>
      submitParsedTxnToNeon(env, args, checkpoint, prepared));
  }

  /** Confirmed server-side plans only: one keyed atomic batch, rollback on DB failure, GAS after commit. */
  function submitBoundBatch(env, args, plans, commitFence = null) {
    if (args.confirm !== true || !args.idempotency_key || plans.length !== args.transactions.length) {
      throw new BridgeError("INVALID_CONFIRMATION_TOKEN", "Missing confirmed batch plan");
    }
    assertAtomicBackend(env);
    return deps.runIdempotent(deps.queryNeon, env, BATCH, args, (checkpoint) =>
      submitBatchTxnsToNeon(env, args, checkpoint, plans.map(unpackPrepared), commitFence));
  }

  /** Only confirm:true commits all legs in one batch. Key/fingerprint guards retain the original UUID.
   * DB failure rolls back the batch; summary reads and optional GAS happen after commit, never a commit retry. */
  function submit(env, args, onCommitted, ctx = null) {
    if (args.confirm !== true) return previewSubmit(env, args);
    assertAtomicBackend(env);
    return submitParsedTxnToNeon(env, args, onCommitted, null, ctx);
  }

  /** Only confirm:true commits one atomic batch; each item has its own duplicate guard.
   * Any DB error rolls back all items. Primary summaries and consolidated GAS run after commit. */
  function submitBatch(env, args, onCommitted, ctx = null) {
    if (args.confirm !== true) return preparation.previewLedgerSubmit(env, BATCH, args);
    assertAtomicBackend(env);
    return submitBatchTxnsToNeon(env, args, onCommitted, null, null, ctx);
  }

  /** Read-only even with confirm:true; no key claim, mutation, rollback or GAS. */
  const previewUpdate = (env, args) => updateTxnInNeon(env, { ...args, confirm: false });
  /** Only confirm:true permits one lock-guarded UPDATE (or atomic updates[] batch); failure does not partially update a row.
   * Keyed commands replay through executeOperation. GAS and primary summaries follow the UPDATE. */
  const update = (env, args, checkpoint, ctx = null) => updateTxnInNeon(env, args, checkpoint, undefined, ctx);

  /** Only confirm:true deletes the whole guarded set or none. No insert retry/dedup; keyed commands
   * replay through executeOperation. Summaries and any sheet refresh follow the atomic DELETE. */
  const remove = (env, args, checkpoint, ctx = null) => deleteTxnFromNeon(env, args.txn_id || args.transaction_id, args.confirm === true, args, checkpoint, undefined, ctx);
  /** Only confirm:true deletes all unique requested/cascade IDs or none. Keyed commands replay;
   * primary reads and one GAS refresh per sheet target follow commit and cannot roll it back. */
  const deleteBatch = (env, args, onCommitted, ctx = null) => deleteTxnsBatchFromNeon(env, args, onCommitted, undefined, ctx);
  /** Single or batch backup only, regardless of confirm; no key claim, commit, rollback or GAS. */
  const previewDelete = (env, args) => (Array.isArray(args.txn_ids) ? deleteBatch : remove)(env, { ...args, confirm: false });

  /** Only for authenticated server-issued previews. The public dispatcher has no review argument. */
  function executeReviewedMutation(env, operation, args, review) {
    if (!review?.facts?.length || args.confirm !== true || !args.idempotency_key ||
        !["update_finance_transaction", "delete_finance_transaction"].includes(operation)) throw staleMutation();
    return deps.runIdempotent(deps.queryPrimary, env, operation, args, (checkpoint) => {
      if (operation === "update_finance_transaction") return updateTxnInNeon(env, args, checkpoint, review);
      return Array.isArray(args.txn_ids) ? deleteTxnsBatchFromNeon(env, args, checkpoint, review)
        : deleteTxnFromNeon(env, args.txn_id || args.transaction_id, true, args, checkpoint, review);
    });
  }

  const operations = new Map([
    [SINGLE, submit], [BATCH, submitBatch], ["update_finance_transaction", update],
    ["delete_finance_transaction", (env, args, checkpoint, ctx = null) =>
      Array.isArray(args.txn_ids) ? deleteBatch(env, args, checkpoint, ctx) : remove(env, args, checkpoint, ctx)],
  ]);

  /** Dispatch a validated command. Only confirm:true claims a replay key. Pass the original payload
   * to the hash; only single submit also stores the operation key on the row. The selected method
   * owns rollback; its commit checkpoint precedes GAS, so a slow sheet cannot repeat a committed batch. */
  function executeOperation(env, operation, args, ctx = null) {
    const execute = operations.get(operation);
    if (!execute) throw new BridgeError("UNKNOWN_TOOL", `Unknown ledger operation: ${operation}`);
    if (args.confirm !== true || !args.idempotency_key) return execute(env, args, undefined, ctx);
    if (operation === SINGLE || operation === BATCH) assertAtomicBackend(env);
    const { idempotency_key, ...writeArgs } = args;
    const query = operation === SINGLE || operation === BATCH ? deps.queryNeon : deps.queryPrimary;
    return deps.runIdempotent(query, env, operation, args, (checkpoint) =>
      execute(env, operation === SINGLE ? args : writeArgs, checkpoint, ctx));
  }

  return {
    mutationReview: reviewOf, executeReviewedMutation,
    previewSubmit, prepareBoundSubmit, submitBound, submitBoundBatch, submit, submitBatch, previewUpdate, update, previewDelete, previewUndo, delete: remove, deleteBatch,
    getAccountCardSummary: summaries.getAccountCardSummary, executeOperation, handles: (name) => operations.has(name),
  };
}
