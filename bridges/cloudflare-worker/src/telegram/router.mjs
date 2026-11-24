/**
 * Purpose: Route authenticated Telegram messages after deterministic command handling.
 * Owns: Session interaction, explicit preview replies and natural-language agent orchestration.
 * Dependencies: Injected fast paths, callback router, client, approvals, ledger and automation services.
 * Invariants: No direct financial SQL; provider failure cannot authorize a write or expose raw provider errors.
 */
import { approvalTools } from "./approvals.mjs";
import { publicTelegramError } from "../core/errors.mjs";
import { fmtVnd } from "./formatters.mjs";
import { approvalButtons, approvalPrefixes, cascadePreviewText, reviewedTransferText } from "./drafts.mjs";

export function createTelegramRouter({ handleTelegramCallback, handleTelegramFastPaths, handleTelegramBalanceFastPath,
  tgApi, sendTgText, editTgText, loadTgSession, saveTgSession, LEDGER, SYSTEM_AUTO, AUTOPAY_CYCLE,
  TG_APPROVAL, applyTelegramDecision, deleteButtons, runTelegramAgent, fetch: fetchApi, config, observer }) {
  /** Receives an authenticated, authorized update; may schedule session, provider and reviewed ledger work. */
  return async function handleTelegramUpdate(env, update, ctx) {
    if (update.callback_query) return handleTelegramCallback(env, update, ctx);

    const msg = update.message;
    if (!msg) return new Response("OK");
    const chatId = msg.chat.id;
    const text = (msg.text || msg.caption || "").trim();

    if (text === "/reset" || text === "/clear") {
      await saveTgSession(env, chatId, [], null);
      await sendTgText(env, chatId, "🧹 Đã làm mới ngữ cảnh hội thoại.");
      return new Response("OK");
    }

    if (text === "/help" || text === "/start") {
      await sendTgText(env, chatId, [
        "🤖 *Finance OS Bot — Lệnh nhanh (0 tốn token AI):*",
        "• `/balance [tên]` hoặc `/sodu [tên]` — Xem số dư Bank & Thẻ",
        "• `/trace VIB 224284848` — Đối soát app với Live DB, không sửa dữ liệu",
        "• `/debts [tên]` hoặc `/no [tên]` — Xem công nợ chưa tất toán",
        "• `/today` hoặc `/recent` — 5 giao dịch gần nhất",
        "• `/autopay [YYYY-MM]` — Lịch thanh toán & số dư các cụm thẻ",
        "• `/batch [tên thẻ/cụm]` — Mở batch Auto-Pay gần nhất, không gọi AI",
        "• `/undo` — Hoàn tác (xoá) giao dịch gần nhất",
        "• `/reset` — Xoá ngữ cảnh chat",
        "",
        "💬 Hoặc nhắn tự nhiên / gửi ảnh bill để nhập giao dịch!",
      ].join("\n"));
      return new Response("OK");
    }

    if (await handleTelegramFastPaths(env, chatId, text, ctx)) return new Response("OK");

        // Send immediate typing + waiting placeholder so user gets instant feedback
    if (!msg.photo?.length) {
      const startedAt = performance.now();
      try {
        const balanceReply = await handleTelegramBalanceFastPath(env, text);
        if (balanceReply?.handled) {
          const session = await loadTgSession(env, chatId);
          await saveTgSession(env, chatId, [
            ...session.history,
            { role: "user", content: text },
            { role: "assistant", content: balanceReply.text },
          ], null);
          await sendTgText(env, chatId, balanceReply.text, balanceReply.replyMarkup || null);
          return new Response("OK");
        }
      } catch (balanceErr) {
        observer.failure({ route: "telegram", operation: "telegram_fast_path", phase: "fast_path", error: balanceErr, startedAt });
        await sendTgText(
          env,
          chatId,
          `⚠️ Live DB chưa phản hồi kịp (${publicTelegramError(balanceErr, config.sensitiveValues(env))}).\nBạn nhắn lại câu hỏi số dư sau vài giây nhé; bot chưa gọi AI để tránh trả sai.`,
        );
        return new Response("OK");
      }
    }

    await tgApi(env, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
    const placeholderMsgId = await sendTgText(env, chatId, "⏳ Chờ chút nhé, đang xử lý...");

    const processStartedAt = performance.now();
    const processWork = (async () => {
      try {
        let imageUrl = null;
        if (msg.photo && msg.photo.length > 0) {
          const fileId = msg.photo[msg.photo.length - 1].file_id;
          const botToken = config.telegramBotToken(env);
          const fRes = await fetchApi(`https://api.telegram.org/bot${botToken}/getFile?file_id=${fileId}`);
          const fData = await fRes.json();
          if (fData.ok) {
            imageUrl = `https://api.telegram.org/file/bot${botToken}/${fData.result.file_path}`;
          }
        }

        const session = await loadTgSession(env, chatId);
        const pending = session.pending_action;
        const norm = text.toLowerCase();
        if (!imageUrl && /^(có|co|ok|oke|okay|yes|y|xác nhận|xac nhan|đồng ý|dong y|confirm(?:\s*=?\s*true)?|xoá đi|xoa di|xoá|xoa|không|khong|ko|no|n|huỷ|hủy|huy|cancel|thôi|thoi)$/i.test(norm)
            && (!pending || Object.hasOwn(approvalTools, pending.type))) {
          // A standalone “ok” cannot identify the reviewed version. Reply to that preview or tap its button.
          const cancel = /^(không|khong|ko|no|n|huỷ|hủy|huy|cancel|thôi|thoi)$/i.test(norm);
          const decision = msg.reply_to_message?.reply_markup?.inline_keyboard?.flat().map((b) => b.callback_data)
            .find((d) => new RegExp(`^(draft|upd|del|batch)_${cancel ? "cancel" : "ok"}:`).test(d));
          if (decision) await applyTelegramDecision(env, chatId, placeholderMsgId, decision);
          else await editTgText(env, chatId, placeholderMsgId, "Hãy dùng nút xác nhận hoặc trả lời trực tiếp bản xem trước.");
          return;
        }

        // Continuous Batch Input Wizard & Salary Input fast-path (0 AI tokens, never breaks chat flow)
        if (pending && pending.type === "salary_input" && !imageUrl) {
          const handled = await SYSTEM_AUTO.handleSalaryTextInput(env, { chatId, text, session, saveTgSession });
          if (handled) {
            if (placeholderMsgId) {
              await tgApi(env, "deleteMessage", { chat_id: chatId, message_id: placeholderMsgId }).catch(() => {});
            }
            return;
          }
        }
        if (pending && pending.type === "autopay_input" && !imageUrl) {
          const handled = await AUTOPAY_CYCLE.handleAutopayTextInput(env, { chatId, text, session, saveTgSession });
          if (handled) {
            if (placeholderMsgId) {
              await tgApi(env, "deleteMessage", { chat_id: chatId, message_id: placeholderMsgId }).catch(() => {});
            }
            return;
          }
        }

        // Guard against accidental 1-2 char typos (e.g. "v", ".") burning LLM tokens on stale history
        if (!imageUrl && !pending && text.length <= 2 && !/^(ok|co|có|ko|no|y|n|\d+)$/i.test(norm)) {
          await editTgText(env, chatId, placeholderMsgId, `💬 Có vẻ bạn gõ nhầm (\`${text}\`) — bỏ qua để tiết kiệm token.\nGõ \`/help\` hoặc \`/autopay\` để dùng lệnh nhanh nhé!`);
          return;
        }

        // Deterministic fast-path for explicit "xóa txn <uuid>"
        const delMatch = !imageUrl && text.match(/^(?:xo[aá]|delete)\s+(?:txn\s+|giao\s*d[iị]ch\s+)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
        if (delMatch) {
          const txnId = delMatch[1];
          const res = await LEDGER.delete(env, { txn_id: txnId, confirm: false });
          if (res.status === "not_found") {
            const replyText = `⚠️ Không tìm thấy giao dịch \`${txnId}\`.`;
            await saveTgSession(env, chatId, [...session.history, { role: "user", content: text }, { role: "assistant", content: replyText }], null);
            await editTgText(env, chatId, placeholderMsgId, replyText);
            return;
          }
          const b = res.backup || {};
          const replyText = [
            `🧾 *Xác nhận xoá giao dịch*`,
            `• ID: \`${b.id}\`${cascadePreviewText(res)}`,
            `• Số tiền: *${fmtVnd(b.amount)}* (${b.type || ""}${b.subtype ? " / " + b.subtype : ""})`,
            `• Thẻ/TK: *${b.account_name || "-"}*${b.person_name ? " • Người: *" + b.person_name + "*" : ""}${b.debt_cycle_tag ? " • Kỳ: `" + b.debt_cycle_tag + "`" : ""}`,
            `• Nguồn: ${b.shop_name || b.shop_source || "-"} • Ghi chú: ${b.notes || "-"}`,
            ``,
            `⚠️ Thao tác này sẽ xoá vĩnh viễn trên Live DB và sync lại Google Sheet.`,
          ].join("\n");
          const markup = await deleteButtons(env, chatId, res, [...session.history, { role: "user", content: text }, { role: "assistant", content: replyText }]);
          await editTgText(env, chatId, placeholderMsgId, replyText, markup);
          return;
        }

        let agentOut = { text: "", pendingAction: null, replyMarkup: null };
        const tgStartedAt = Date.now();
        const agentStartedAt = performance.now();
        let currentProvider = null;
        let currentStage = "Đang khởi tạo AI...";
        const renderProgress = () => {
          const sec = Math.max(1, Math.round((Date.now() - tgStartedAt) / 1000));
          const modelTag = currentProvider ? `🤖 *${currentProvider.name}* (\`${currentProvider.model}\`)` : "🤖 *Finance Bot*";
          return `${modelTag}\n⏳ ${currentStage} (⏱️ ${sec}s)`;
        };
        const ticker = placeholderMsgId
          ? setInterval(() => {
            editTgText(env, chatId, placeholderMsgId, renderProgress()).catch(() => {});
            }, 3000)
          : null;
        try {
          agentOut = await runTelegramAgent(env, {
            text,
            imageUrl,
            history: session.history,
            onStage: (provider, stage) => {
              currentProvider = provider;
              currentStage = stage;
            },
          });
        } catch (agentErr) {
          observer.failure({ route: "telegram", operation: "telegram_agent", phase: "agent", error: agentErr, startedAt: agentStartedAt });
          agentOut = {
            text: [
              "⚠️ *AI Agent đang tạm quá tải.*",
              "• Dữ liệu Live DB không thay đổi.",
              "• Dùng lệnh 0-token: `/batch <tên thẻ>`, `/autopay`, `/balance <tên>`, `/undo`.",
              "• Nếu cần nhập giao dịch, gửi lại nội dung ngắn gọn sau vài giây.",
            ].join("\n"),
            pendingAction: null,
            replyMarkup: null,
          };
        } finally {
          if (ticker) clearInterval(ticker);
        }

        const nextHistory = [
          ...session.history,
          { role: "user", content: text || (imageUrl ? "[Đã gửi ảnh bill]" : "") },
          { role: "assistant", content: agentOut.text },
        ];
        let approval;
        if (agentOut.pendingAction) {
          approval = await TG_APPROVAL.issue(env, chatId, agentOut.pendingAction);
          agentOut.text = reviewedTransferText(agentOut.text, approval);
          if (approval.type !== "submit_draft") {
            const prefix = Object.keys(approvalPrefixes).find((k) => approvalPrefixes[k] === approval.type);
            agentOut.replyMarkup = approvalButtons(prefix, approval.id, "✅ Xác nhận");
          }
        }
        await saveTgSession(env, chatId, nextHistory, approval || null);
        await editTgText(env, chatId, placeholderMsgId, agentOut.text, agentOut.replyMarkup || null);
      } catch (fatalErr) {
        observer.failure({ route: "telegram", operation: "telegram_process", phase: "process", error: fatalErr, startedAt: processStartedAt });
        await editTgText(env, chatId, placeholderMsgId, `⚠️ Lỗi hệ thống: ${publicTelegramError(fatalErr, config.sensitiveValues(env))}`);
      }
    })();

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(processWork);
    } else {
      await processWork;
    }
    return new Response("OK");
  };
}
