/**
 * Purpose: Authenticate webhook delivery and bind one ledger decision to its reviewed chat preview.
 * Owns: Allowed chats, approval expiry/fingerprint, current-action comparison and one-time consumption.
 * Dependencies: Injected primary SQL, ledger and validated tool dispatcher; Web Crypto.
 * Invariants: Invalid approvals never claim a key or mutate session/ledger state. Only a successful
 * compare-and-swap of the exact reviewed action authorizes a write; the ledger owns atomicity and GAS.
 */
import { stableStringify } from "../core/canonical_json.mjs";
import { base64UrlEncode } from "../core/base64url.mjs";

export function telegramChatAllowed(env, chatId) {
  return Number.isSafeInteger(chatId) && [env.TELEGRAM_CHAT_ID, env.TELEGRAM_ALLOWED_CHAT_IDS]
    .flatMap((s) => String(s ?? "").split(",")).some((id) => id.trim() === String(chatId));
}

const stale = () => new Error("Phiên xác nhận đã hết hạn, đã thay đổi hoặc đã được xử lý. Hãy xem lại bản nháp.");
const encode = (s) => new TextEncoder().encode(s);
export const approvalTools = {
  submit_draft: "submit_finance_transaction", update_txn: "update_finance_transaction",
  delete_txn: "delete_finance_transaction", submit_batch: "submit_finance_transactions_batch",
};
function comparable(preview) {
  const { duration_ms, ...stable } = preview;
  return stable;
}

async function fingerprint(env, record) {
  const key = await crypto.subtle.importKey("raw", encode(env.TELEGRAM_WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64UrlEncode(await crypto.subtle.sign("HMAC", key, encode(`telegram-approval-v1:${stableStringify(record)}`)));
}

export function createTelegramApprovals({ queryPrimary, ledger, execute, normalizeOccurredAt, validate }) {
  /** Construct only from a server preview. No DML or GAS; fresh ID for every revised picker/decision. */
  async function issue(env, chatId, action) {
    const id = action.id || crypto.randomUUID(); // draft renderer already generates a fresh UUID
    const record = { ...action, id, chat: String(chatId), expires: Date.now() + 5 * 60_000 };
    if (record.type === "submit_draft" && !record.awaitingAccountChoice) {
      record.draft = { ...record.draft, occurred_at: normalizeOccurredAt(record.draft.occurred_at), idempotency_key: `telegram-draft:${id}` };
      await validate(env, approvalTools.submit_draft, record.draft);
      const { plan, preview } = await ledger.prepareBoundSubmit(env, record.draft);
      record.plan = plan;
      record.reviewed = preview;
    }
    if (record.type === "submit_batch") {
      record.args.transactions = record.args.transactions.map((txn) => ({ ...txn, occurred_at: normalizeOccurredAt(txn.occurred_at) }));
      const frozen = await Promise.all(record.args.transactions.map((txn) => ledger.prepareBoundSubmit(env, txn)));
      record.plans = frozen.map((item) => item.plan);
      if (stableStringify(frozen.map((item) => item.preview.transaction)) !==
          stableStringify(record.reviewed.transactions.map((item) => item.transaction))) throw stale();
    }
    const stored = JSON.parse(JSON.stringify(record));
    return { ...stored, fingerprint: await fingerprint(env, stored) };
  }

  async function inspect(env, chatId, id, type) {
    const [row] = await queryPrimary(env, "SELECT pending_action FROM public.telegram_sessions WHERE chat_id=$1", [String(chatId)]);
    const raw = row?.pending_action;
    if (!raw) throw stale();
    const pending = typeof raw === "string" ? JSON.parse(raw) : raw;
    const { fingerprint: mac, ...record } = pending;
    if (record.id !== id || record.type !== type || record.chat !== String(chatId) ||
        !(record.expires > Date.now()) || !mac || mac !== await fingerprint(env, record)) throw stale();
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
      await replace(env, chatId, pending);
      return ledger.submitBound(env, { ...pending.draft, confirm: true }, pending.plan);
    }
    if (pending.type === "submit_batch") {
      await replace(env, chatId, pending);
      return ledger.submitBoundBatch(env, { ...pending.args, confirm: true, idempotency_key: key }, pending.plans);
    }
    const op = approvalTools[pending.type];
    if (!op || !pending.reviewed) throw stale();
    const preview = await execute(env, op, { ...pending.args, confirm: false });
    if (stableStringify(comparable(preview)) !== stableStringify(comparable(pending.reviewed))) throw stale();
    await replace(env, chatId, pending);
    return execute(env, op, { ...pending.args, confirm: true, idempotency_key: key });
  }
  return { issue, inspect, replace, confirm };
}
