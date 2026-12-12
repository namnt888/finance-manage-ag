/**
 * Purpose: Authenticate webhook delivery and bind one ledger decision to its reviewed chat preview.
 * Owns: Allowed chats, approval expiry/fingerprint, current-action comparison and one-time consumption.
 * Dependencies: Injected primary SQL, ledger and validated tool dispatcher; Web Crypto.
 * Invariants: Invalid approvals never claim a key or mutate session/ledger state. Only a successful
 * compare-and-swap of the exact reviewed action authorizes a write; the ledger owns atomicity and GAS.
 */
import { stableStringify } from "../core/canonical_json.mjs";
import { base64UrlEncode } from "../core/base64url.mjs";
import { autopayCommitFence, readAutopayPayment } from "../autopay/payment_service.mjs";

export function telegramChatAllowed(chatId, configuredChatId, allowedChatIds) {
  return Number.isSafeInteger(chatId) && [configuredChatId, allowedChatIds]
    .flatMap((s) => String(s ?? "").split(",")).some((id) => id.trim() === String(chatId));
}

const stale = () => new Error("Phiên xác nhận đã hết hạn, đã thay đổi hoặc đã được xử lý. Hãy xem lại bản nháp.");
const encode = (s) => new TextEncoder().encode(s);
export const approvalTools = {
  submit_draft: "submit_finance_transaction", update_txn: "update_finance_transaction",
  delete_txn: "delete_finance_transaction", submit_batch: "submit_finance_transactions_batch",
  prune_batch_sheet_rows: "prune_batch_sheet_rows",
};
function comparable(preview) {
  const { duration_ms, ...stable } = preview;
  return stable;
}

async function fingerprint(secret, record) {
  const key = await crypto.subtle.importKey("raw", encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64UrlEncode(await crypto.subtle.sign("HMAC", key, encode(`telegram-approval-v1:${stableStringify(record)}`)));
}

export function createTelegramApprovals({ queryPrimary, ledger, normalizeOccurredAt, validate, config, onAutopayCommitted, reads, pruneBatchSheetRows }) {
  async function checkSnapshot(env, review) {
    if (!review) return;
    const row = await reads.getSnapshotBalance(env, review.accountId);
    const value = review.family ? row?.available_balance : row?.own_balance;
    if (value == null || !Number.isSafeInteger(Number(value)) || Number(value) !== review.balance ||
        row.type !== review.accountType || (row.parent_id || null) !== review.parentId ||
        Boolean(Number(row.has_children)) !== review.hasChildren) throw stale();
  }
  /** Construct only from a server preview. No DML or GAS; fresh ID for every revised picker/decision. */
  async function issue(env, chatId, action) {
    const id = action.id || crypto.randomUUID(); // draft renderer already generates a fresh UUID
    const record = { ...action, id, chat: String(chatId), expires: Date.now() + 5 * 60_000 };
    if (record.type === "update_txn" || record.type === "delete_txn") {
      record.mutationReview = ledger.mutationReview(record.reviewed);
      if (!record.mutationReview || record.reviewed.missing_ids?.length) throw stale();
    }
    if (record.type === "submit_draft" && !record.awaitingAccountChoice) {
      await checkSnapshot(env, record.snapshotReview);
      if (record.imageKey && !/^img:[0-9a-f]{64}$/.test(record.imageKey)) throw stale();
      record.draft = { ...record.draft, occurred_at: normalizeOccurredAt(record.draft.occurred_at), idempotency_key: record.imageKey || record.reminderKey || `telegram-draft:${id}` };
      await validate(env, approvalTools.submit_draft, record.draft);
      const { plan, preview } = await ledger.prepareBoundSubmit(env, record.draft);
      if (record.snapshotReview && plan.summary_targets.source !== record.snapshotReview.accountId) throw stale();
      record.plan = plan;
      record.reviewed = preview;
    }
    if (record.type === "submit_batch" && !record.awaitingAccountChoice) {
      record.args.transactions = record.args.transactions.map((txn) => ({ ...txn, occurred_at: normalizeOccurredAt(txn.occurred_at) }));
      const frozen = await Promise.all(record.args.transactions.map((txn) => ledger.prepareBoundSubmit(env, txn)));
      record.plans = frozen.map((item) => item.plan);
      if (record.payment) autopayCommitFence(record.payment, record.plans);
      else if (record.reviewed?.transactions) {
        if (stableStringify(frozen.map((item) => item.preview.transaction)) !==
            stableStringify(record.reviewed.transactions.map((item) => item.transaction))) throw stale();
      } else {
        record.reviewed = { transactions: frozen.map((item) => item.preview) };
      }
    }
    const stored = JSON.parse(JSON.stringify(record));
    return { ...stored, fingerprint: await fingerprint(config.telegramWebhookSecret(env), stored) };
  }

  async function inspect(env, chatId, id, type) {
    const [row] = await queryPrimary(env, "SELECT pending_action FROM public.telegram_sessions WHERE chat_id=$1", [String(chatId)]);
    const raw = row?.pending_action;
    if (!raw) throw stale();
    const pending = typeof raw === "string" ? JSON.parse(raw) : raw;
    const { fingerprint: mac, ...record } = pending;
    if (record.id !== id || record.type !== type || record.chat !== String(chatId) ||
        !(record.expires > Date.now()) || !mac || mac !== await fingerprint(config.telegramWebhookSecret(env), record)) throw stale();
    return pending;
  }

  async function replace(env, chatId, original, next = null) {
    if (original.expires <= Date.now()) throw stale();
    const rows = await queryPrimary(env, `UPDATE public.telegram_sessions SET pending_action=$1::jsonb, updated_at=now()
      WHERE chat_id=$2 AND pending_action=$3::jsonb RETURNING chat_id`,
    [next ? JSON.stringify(next) : null, String(chatId), JSON.stringify(original)]);
    if (!rows.length) throw stale();
  }

  /** Consume a verified decision atomically once. Ledger commits/checkpoints under the approval's replay key;
   * invalid or changed previews do not write; post-commit warnings never re-execute the transaction. */
  async function confirm(env, chatId, pending) {
    const key = `telegram-draft:${pending.id}`;
    if (pending.type === "submit_draft") {
      if (pending.awaitingAccountChoice || !pending.plan) throw stale();
      await checkSnapshot(env, pending.snapshotReview);
      await replace(env, chatId, pending);
      return ledger.submitBound(env, { ...pending.draft, confirm: true }, pending.plan);
    }
    if (pending.type === "submit_batch") {
      if (pending.awaitingAccountChoice || !pending.plans?.length) throw stale();
      let fence;
      if (pending.payment) {
        const current = await readAutopayPayment(queryPrimary, env, pending.payment.cycle.id);
        if (stableStringify(current) !== stableStringify(pending.payment)) throw stale();
        fence = autopayCommitFence(pending.payment, pending.plans);
      }
      await replace(env, chatId, pending);
      const result = await ledger.submitBoundBatch(env, { ...pending.args, confirm: true, idempotency_key: key }, pending.plans, fence);
      if (pending.payment?.cycle?.cycle_month && typeof onAutopayCommitted === "function") {
        Promise.resolve(onAutopayCommitted(env, pending.payment.cycle.cycle_month)).catch(() => {});
      }
      return result;
    }
    if (pending.type === "prune_batch_sheet_rows") {
      if (typeof pruneBatchSheetRows !== "function" || !pending.args?.review_token) throw stale();
      await replace(env, chatId, pending);
      return pruneBatchSheetRows(env, { ...pending.args, confirm: true });
    }
    const op = approvalTools[pending.type];
    if (!op || !pending.mutationReview || !pending.reviewed) throw stale();
    const args = { ...pending.args, confirm: true, idempotency_key: key };
    await validate(env, op, args);
    const preview = await (pending.type === "update_txn" ? ledger.previewUpdate : ledger.previewDelete)(env, args);
    if (stableStringify(comparable(preview)) !== stableStringify(comparable(pending.reviewed)) ||
        stableStringify(ledger.mutationReview(preview)) !== stableStringify(pending.mutationReview)) throw stale();
    await replace(env, chatId, pending);
    return ledger.executeReviewedMutation(env, op, args, pending.mutationReview);
  }
  return { issue, inspect, replace, confirm };
}
