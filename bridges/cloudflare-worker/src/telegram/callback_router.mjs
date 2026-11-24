/**
 * Purpose: Route authenticated Telegram callback updates.
 * Owns: Callback acknowledgement, log/undo previews and automation delegation.
 * Dependencies: Injected client, read and ledger services, approval decisions and automation handlers.
 * Invariants: Webhook authentication precedes this handler; destructive decisions require current signed approval.
 */
import { fmtVnd } from "./formatters.mjs";
import { cascadePreviewText } from "./drafts.mjs";

export function createTelegramCallbackRouter({ tgApi, sendTgText, editTgText, reads, LEDGER,
  SYSTEM_AUTO, AUTOPAY_CYCLE, loadTgSession, saveTgSession, applyTelegramDecision, deleteButtons }) {
  /** Receives an authenticated update; reads/replies or approved mutations use delegated service timeouts. */
  return async function handleTelegramCallback(env, update, ctx) {
    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message?.chat?.id;
      const msgId = cq.message?.message_id;
      const data = String(cq.data || "");
      await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id });

      if (chatId && msgId && data.startsWith("show_log:")) {
        const work = (async () => {
          const txnId = data.slice("show_log:".length).trim();
          const rows = await reads.getTransactionLog(env, txnId).catch(() => []);
          if (!rows.length) {
            await editTgText(env, chatId, msgId, `⚠️ Không tìm thấy log cho \`${txnId}\` (có thể đã bị xoá).`);
            return;
          }
          const row = rows[0];
          const acct = await LEDGER.getAccountCardSummary(env, row.account_name);
          const fullLog = JSON.stringify({ transaction: row, account_snapshot: acct }, null, 2);
          const prevText = cq.message?.text || "";
          const cleanPrev = prevText.replace(/\n*📋 \*Full Live DB Log:\*[\s\S]*$/m, "").trim();
          await editTgText(env, chatId, msgId, `${cleanPrev}\n\n📋 *Full Live DB Log:*\n\`\`\`json\n${fullLog.slice(0, 2500)}\n\`\`\``);
        })();
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
        else await work;
      } else if (chatId && msgId && (data.startsWith("sal_") || data.startsWith("svc_pay_"))) {
        const work = SYSTEM_AUTO.handleSystemCallback(env, { chatId, msgId, data, loadTgSession, saveTgSession });
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
        else await work;
      } else if (chatId && msgId && data.startsWith("autopay_")) {
        const work = AUTOPAY_CYCLE.handleAutopayCallback(env, { chatId, msgId, data, loadTgSession, saveTgSession });
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
        else await work;
      } else if (chatId && msgId && /^(?:draft|upd|del|batch)_/.test(data)) {
        await applyTelegramDecision(env, chatId, msgId, data);
      } else if (chatId && msgId && data.startsWith("undo_ask:")) {
        const work = (async () => {
          const txnId = data.slice("undo_ask:".length).trim();
          const res = await LEDGER.delete(env, { txn_id: txnId, confirm: false }).catch(() => null);
          if (!res || res.status === "not_found") {
            await sendTgText(env, chatId, `⚠️ Không tìm thấy giao dịch \`${txnId}\` để hoàn tác.`);
            return;
          }
          const b = res.backup || {};
          const confirmText = [
            `↩️ *Xác nhận hoàn tác (xoá) giao dịch vừa nhập?*`,
            `• ID: \`${b.id}\`${cascadePreviewText(res)}`,
            `• Số tiền: *${fmtVnd(b.amount)}* (${b.type || ""})`,
            `• Thẻ/TK: *${b.account_name || "-"}* • Ghi chú: ${b.notes || "-"}`,
          ].join("\n");
          await sendTgText(env, chatId, confirmText, await deleteButtons(env, chatId, res));
        })();
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
        else await work;
      }
      return new Response("OK");
    }
  };
}
