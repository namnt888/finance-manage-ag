/**
 * Purpose: Route authenticated Telegram messages after deterministic command handling.
 * Owns: Session interaction, explicit preview replies and natural-language agent orchestration.
 * Dependencies: Injected fast paths, callback router, client, approvals, ledger and automation services.
 * Invariants: No direct financial SQL; provider failure cannot authorize a write or expose raw provider errors.
 */
import { approvalTools } from "./approvals.mjs";
import { PublicError, publicTelegramError } from "../core/errors.mjs";
import { detectImageMime } from "../core/image_hash.mjs";
import { fmtVnd } from "./formatters.mjs";
import { approvalButtons, approvalPrefixes, cascadePreviewText, reviewedTransferText } from "./drafts.mjs";
import { escapeTelegramMarkdown } from "./draft_rules.mjs";

const MAX_TELEGRAM_PHOTO_BYTES = 20 * 1024 * 1024;
const PHOTO_TOO_LARGE = "Ảnh Telegram vượt giới hạn 20 MiB; hãy gửi ảnh nhỏ hơn.";

function photoStageError(stage, status = null) {
  const suffix = status ? `${stage} HTTP ${status}` : stage;
  return new PublicError(`Không tải được ảnh Telegram (${suffix}). Hãy gửi lại sau vài giây, ưu tiên dạng Ảnh/Photo đã nén.`);
}

async function fetchTelegramImage(fetchApi, url, { stage, timeoutMs }) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchApi(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok || (response.status < 500 && response.status !== 429)) return response;
      lastError = photoStageError(stage, response.status);
    } catch (error) {
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      lastError = photoStageError(`${stage}_${timedOut ? "timeout" : "network"}`);
    }
  }
  throw lastError || photoStageError(stage);
}

function telegramImageFile(msg) {
  const photo = Array.isArray(msg?.photo) && msg.photo.length ? msg.photo[msg.photo.length - 1] : null;
  const document = msg?.document;
  const mime = String(document?.mime_type || "").toLowerCase();
  const filename = String(document?.file_name || "").toLowerCase();
  const imageDocument = document && (mime.startsWith("image/") || /\.(?:jpe?g|png|webp)$/i.test(filename))
    ? document : null;
  return photo || imageDocument;
}

async function telegramPhotoDataUrl(fetchApi, botToken, photo) {
  try {
    if (!botToken || typeof photo?.file_id !== "string" || !photo.file_id) throw photoStageError("metadata_config");
    if (Number(photo.file_size) > MAX_TELEGRAM_PHOTO_BYTES) throw new PublicError(PHOTO_TOO_LARGE);
    const metadata = await fetchTelegramImage(
      fetchApi,
      `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(photo.file_id)}`,
      { stage: "metadata", timeoutMs: 7000 },
    );
    if (!metadata.ok) throw photoStageError("metadata", metadata.status);
    const data = await metadata.json();
    const file = data?.result;
    const path = file?.file_path;
    if (!data?.ok || typeof path !== "string" || !/^[A-Za-z0-9_./-]+$/.test(path)
        || path.split("/").some((part) => !part || part === "." || part === "..")) {
      throw photoStageError("metadata_path");
    }
    if (Number(file.file_size) > MAX_TELEGRAM_PHOTO_BYTES) throw new PublicError(PHOTO_TOO_LARGE);
    const image = await fetchTelegramImage(
      fetchApi,
      `https://api.telegram.org/file/bot${botToken}/${path}`,
      { stage: "file_download", timeoutMs: 10000 },
    );
    if (!image.ok || !image.body) throw photoStageError("file_download", image.status || null);
    if (Number(image.headers.get("content-length")) > MAX_TELEGRAM_PHOTO_BYTES) {
      await image.body.cancel();
      throw new PublicError(PHOTO_TOO_LARGE);
    }

    const reader = image.body.getReader();
    const encoded = [];
    const signature = [];
    let tail = new Uint8Array(0);
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_TELEGRAM_PHOTO_BYTES) {
        await reader.cancel();
        throw new PublicError(PHOTO_TOO_LARGE);
      }
      for (let i = 0; i < value.length && signature.length < 12; i++) signature.push(value[i]);
      const bytes = new Uint8Array(tail.length + value.length);
      bytes.set(tail);
      bytes.set(value, tail.length);
      const complete = bytes.length - bytes.length % 3;
      for (let i = 0; i < complete; i += 32766) {
        encoded.push(btoa(String.fromCharCode(...bytes.subarray(i, Math.min(i + 32766, complete)))));
      }
      tail = bytes.slice(complete);
    }
    if (tail.length) encoded.push(btoa(String.fromCharCode(...tail)));
    const mime = detectImageMime(signature);
    if (!mime) {
      throw new PublicError("Ảnh Telegram không phải JPEG/PNG/WebP. Hãy gửi lại ảnh đã nén dưới dạng Ảnh/Photo.");
    }
    return `data:image/${mime};base64,${encoded.join("")}`;
  } catch (error) {
    if (error instanceof PublicError) throw error;
    throw photoStageError("decode");
  }
}

export function createTelegramRouter({ handleTelegramCallback, handleTelegramFastPaths, handleTelegramBalanceFastPath,
  tgApi, sendTgText, editTgText, loadTgSession, saveTgSession, LEDGER, SYSTEM_AUTO, AUTOPAY_CYCLE,
  TG_APPROVAL, applyTelegramDecision, deleteButtons, runTelegramAgent, dispatchBatchExport, syncBatchSheet, pruneBatchSheetRows, fetch: fetchApi, config, observer }) {
  /** Receives an authenticated, authorized update; may schedule session, provider and reviewed ledger work. */
  return async function handleTelegramUpdate(env, update, ctx) {
    if (update.callback_query) return handleTelegramCallback(env, update, ctx);

    const msg = update.message;
    if (!msg) return new Response("OK");
    const chatId = msg.chat.id;
    const text = (msg.text || msg.caption || "").trim().replace(/[\u2010-\u2015\u2212]/g, "-");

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
        "• `/autopay [YYYY-MM] [MBB|VIB]` — Lịch thanh toán & số dư các cụm thẻ",
        "• `/batch [YYYY-MM] [MBB|VIB] [tên thẻ/cụm]` — Xem batch Auto-Pay, không gọi AI",
        "• `/exportbatch [VIB|MBB] [YYYY-MM]` — Xuất file `.xlsx` chuẩn ngân hàng gửi thẳng về Telegram",
        "• `/syncbatch [YYYY-MM] [VIB|MBB] [tên thẻ/cụm]` — Đẩy đúng batch lên Sheet (`BATCH_SYNC`)",
        "• `/prunebatch [VIB|MBB|VPB] YYYY-MM <JSON rows>` — Preview/xóa dòng Batch chính xác sau xác nhận",
        "• `/undo` — Hoàn tác (xoá) giao dịch gần nhất",
        "• `/reset` — Xoá ngữ cảnh chat",
        "",
        "💬 Hoặc nhắn tự nhiên / gửi ảnh bill để nhập giao dịch!",
      ].join("\n"));
      return new Response("OK");
    }

    const exportMatch = text.match(/^\/exportbatch(?:\s+(MBB|VIB))?(?:\s+(\d{4}-\d{2}))?(?:\s+(.+))?$/i);
    if (exportMatch && typeof dispatchBatchExport === "function") {
      const bank = (exportMatch[1] || "VIB").toUpperCase();
      const cycleMonth = exportMatch[2] || new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);
      const sourceBank = (exportMatch[3] || "").trim();
      const out = await dispatchBatchExport(env, { bank, cycle_month: cycleMonth, source_bank: sourceBank, send_telegram: true });
      if (!out.ok) {
        const missing = out.incomplete?.map((item) => `${item.card_name}: thiếu ${item.missing.join(", ")}`).join("\n") || "";
        await sendTgText(env, chatId, `⚠️ Không xuất được Batch ${bank} kỳ \`${cycleMonth}\`: ${out.error}${missing ? `\n${missing}` : ""}`);
      } else {
        const r = out.result;
        await sendTgText(env, chatId, [
          `⏳ *Đang xuất file Batch Excel ${r.bank} — Kỳ ${r.cycle_month}*`,
          `• Số lệnh chuyển: *${r.item_count}*`,
          `• Tổng tiền batch: *${fmtVnd(r.total_amount)}*`,
          `• File \`${r.bank}_Batch_${r.cycle_month}.xlsx\` sẽ được gửi thẳng về Telegram sau ~15 giây!`,
        ].join("\n"));
      }
      return new Response("OK");
    }

    const syncBatchMatch = text.match(/^\/syncbatch(?:\s+(\d{4}-\d{2}))?(?:\s+(MBB|VIB))?(?:\s+(.+))?$/i);
    if (syncBatchMatch && typeof syncBatchSheet === "function") {
      const cycleMonth = syncBatchMatch[1] || new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);
      const bank = (syncBatchMatch[2] || "").toUpperCase();
      const clusterFilter = (syncBatchMatch[3] || "").trim().toLowerCase();
      const out = await syncBatchSheet(env, cycleMonth, { bank, cluster_filter: clusterFilter });
      if (out.status === "ok") {
        await sendTgText(env, chatId, [
          `📊 *Đã đồng bộ Google Sheet Batch — Tab \`${out.target_tab}\`*`,
          `• Số lệnh: *${out.count}*`,
          `• Tổng tiền: *${fmtVnd(out.total_amount)}*`,
          ...(out.spreadsheet_url ? [`• Sheet: ${out.spreadsheet_url}`] : []),
        ].join("\n"));
      } else if (out.status === "skipped") {
        await sendTgText(env, chatId, `ℹ️ Bỏ qua đồng bộ Sheet Batch kỳ \`${cycleMonth}\`: ${out.reason}`);
      } else {
        await sendTgText(env, chatId, `⚠️ Đồng bộ Sheet Batch kỳ \`${cycleMonth}\` thất bại (${out.error || out.status}). Dữ liệu Turso vẫn an toàn.`);
      }
      return new Response("OK");
    }

    const pruneBatchMatch = text.match(/^\/prunebatch\s+(MBB|VIB|VPB)\s+(\d{4}-\d{2})\s+([\s\S]+)$/i);
    if (pruneBatchMatch && typeof pruneBatchSheetRows === "function") {
      let rows;
      try {
        const parsed = JSON.parse(pruneBatchMatch[3]);
        rows = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        await sendTgText(env, chatId, "Dùng `/prunebatch VIB 2026-12 [{\"account_number\":\"...\",\"memo\":\"...\",\"amount\":100000}]`.");
        return new Response("OK");
      }
      const request = { bank: pruneBatchMatch[1].toUpperCase(), cycle_month: pruneBatchMatch[2], rows };
      try {
        const out = await pruneBatchSheetRows(env, { ...request, confirm: false });
        if (out.status !== "confirmation_required") {
          await sendTgText(env, chatId, `⚠️ Không preview được dòng Batch: ${out.warning || out.error || out.status}. Không có thay đổi.`);
          return new Response("OK");
        }
        const session = await loadTgSession(env, chatId);
        const pending = await TG_APPROVAL.issue(env, chatId, {
          type: "prune_batch_sheet_rows",
          args: { ...request, review_token: out.review_token },
          reviewed: out,
        });
        await saveTgSession(env, chatId, session.history, pending);
        const rowNumbers = out.before.map((row) => row.row).join(", ");
        const rowLabels = request.rows.map((row) => escapeTelegramMarkdown(
          row.row_key || `${row.account_number} • ${fmtVnd(row.amount)} • ${row.memo || ""}`,
        )).join("\n");
        await sendTgText(env, chatId,
          `🧾 Xem trước xóa ${out.before.length} dòng ${request.bank} tại tab \`${out.target_tab || "Sheet"}\`, hàng: ${rowNumbers}.\n${rowLabels}\nChưa có thay đổi.\n${out.spreadsheet_url || ""}`,
          approvalButtons("rows", pending.id, "✅ Xác nhận xóa đúng dòng"));
      } catch (error) {
        await sendTgText(env, chatId, `⚠️ Preview xóa dòng Batch thất bại: ${publicTelegramError(error, config.sensitiveValues(env))}. Không có thay đổi.`);
      }
      return new Response("OK");
    }

    if (await handleTelegramFastPaths(env, chatId, text, ctx)) return new Response("OK");

    const imageFile = telegramImageFile(msg);
    // Send immediate typing + waiting placeholder so user gets instant feedback.
    if (!imageFile) {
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
        const imageUrl = imageFile
          ? await telegramPhotoDataUrl(fetchApi, config.telegramBotToken(env), imageFile)
          : null;

        const session = await loadTgSession(env, chatId);
        const pending = session.pending_action;
        const norm = text.toLowerCase();
        if (!imageUrl && /^(có|co|ok|oke|okay|yes|y|xác nhận|xac nhan|đồng ý|dong y|confirm(?:\s*=?\s*true)?|xoá đi|xoa di|xoá|xoa|không|khong|ko|no|n|huỷ|hủy|huy|cancel|thôi|thoi)$/i.test(norm)
            && (!pending || Object.hasOwn(approvalTools, pending.type))) {
          // A standalone “ok” cannot identify the reviewed version. Reply to that preview or tap its button.
          const cancel = /^(không|khong|ko|no|n|huỷ|hủy|huy|cancel|thôi|thoi)$/i.test(norm);
          const decision = msg.reply_to_message?.reply_markup?.inline_keyboard?.flat().map((b) => b.callback_data)
            .find((d) => new RegExp(`^(draft|upd|del|batch|rows)_${cancel ? "cancel" : "ok"}:`).test(d));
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
        if (pending && ["autopay_input", "autopay_settlement", "autopay_credit_pay"].includes(pending.type) && !imageUrl) {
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
            text: agentErr instanceof PublicError
              ? `⚠️ ${agentErr.message}\n• Dữ liệu Live DB không thay đổi.`
              : [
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
          if (approval.type !== "submit_draft" && approval.type !== "balance_snapshot") {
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
