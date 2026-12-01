/**
 * Purpose: Run the existing grounded Telegram natural-language agent.
 * Owns: Provider fallback, tool rounds, write previews and compact result selection.
 * Dependencies: Injected provider catalog/client, finance reads, tool dispatcher and ledger interface.
 * Invariants: Ledger calls are unconfirmed previews; provider failure is rendered by the caller without raw payloads.
 */
import { foldVietnameseText } from "../../core/text.mjs";
import { imageIdempotencyKey } from "../../core/image_hash.mjs";
import { PublicError, publicErrorMessage } from "../../core/errors.mjs";
import { compactToolOutputForTelegram, extractRateLimitRemaining, formatTelegramTelemetryFooter,
  extractWriteReceipts, formatCompactWriteSummary } from "../formatters.mjs";
import { sanitizeTelegramTxnDraft, buildDraftPreviewResult } from "../drafts.mjs";
import { createDraftEnrichment } from "../draft_enrichment.mjs";
import { reconcileBalanceSnapshot } from "../balance_snapshot.mjs";
import { createTelegramToolSelection, needsToolGrounding } from "./tool_selection.mjs";
import { requestTelegramProvider } from "./provider_client.mjs";

export function createTelegramAgent({ BRIDGE_TOOLS, LEDGER, executeBridgeTool, buildTelegramProviderList, parseImageDraft, reads, fetch: fetchApi, config }) {
  const selectTelegramTools = createTelegramToolSelection({ BRIDGE_TOOLS });
  const enrichment = createDraftEnrichment({ reads });
  async function runTelegramAgentWithProvider(env, provider, baseMessages, tools, requireTool = false, { deadline = Date.now() + 22000, onStage = null, guardrailCtx = null } = {}) {
    const messages = baseMessages.map((m) => ({ ...m }));
    let usedTool = false;
    let pendingAction = null;
    let replyMarkup = null;
    const writeReceipts = [];
    const syncedSheetCache = new Map();
    const startedAt = Date.now();
    const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let lastRateLimit = null;

    for (let round = 0; round < 5; round++) {
      const remainingMs = deadline - Date.now();
      if (remainingMs < 1500) {
        throw new Error(`${provider.name} (${provider.model}): Hết thời gian xử lý (22s budget)`);
      }
      if (onStage) onStage(provider, round === 0 ? "Đang phân tích..." : `Đang tổng hợp (vòng ${round + 1})...`);
      let res;
      try {
        res = await requestTelegramProvider({ fetch: fetchApi }, provider, messages, tools, remainingMs);
      } catch (error) {
        throw new Error(error?.name === "TimeoutError" || error?.name === "AbortError"
          ? "Provider request timed out" : "Provider request failed");
      }
      lastRateLimit = extractRateLimitRemaining(res.headers);
      if (!res.ok) throw new Error(`Provider HTTP ${res.status}`);
      const rawBody = await res.text();
      let data;
      try {
        data = JSON.parse(rawBody);
      } catch {
        throw new Error("Provider returned invalid JSON");
      }
      if (data.usage) {
        usage.prompt_tokens += Number(data.usage.prompt_tokens || 0);
        usage.completion_tokens += Number(data.usage.completion_tokens || 0);
        usage.total_tokens += Number(data.usage.total_tokens || (Number(data.usage.prompt_tokens || 0) + Number(data.usage.completion_tokens || 0)));
      }
      const msg = data.choices?.[0]?.message;
      if (!msg) throw new Error(`${provider.name}: Empty AI response`);
      messages.push(msg);

      const toolCalls = msg.tool_calls || [];
      if (!toolCalls.length) {
        if (requireTool && !usedTool && round === 0) {
          messages.push({
            role: "user",
            content: "CHÚ Ý: Bạn chưa gọi tool nào! Tuyệt đối không tự bịa số liệu hay xác nhận đã ghi giao dịch. Hãy gọi đúng tool (get_finance_context / get_finance_snapshot / submit_finance_transaction / delete_finance_transaction / sync_person_sheet) ngay bây giờ.",
          });
          continue;
        }
        if (requireTool && !usedTool) {
          throw new Error(`${provider.name} refused to call required tool`);
        }
        const replyText = (msg.content || "Đã xử lý xong.").replace(/\n*_?⚡\s+[^\n]+$/m, "").trim();
        const claimsMutation = /(đã ghi nhận|đã thêm|đã lưu|đã cập nhật|đã xoá|đã xóa|ghi nhận giao dịch|recorded|saved successfully)/i.test(replyText);
        if (claimsMutation && writeReceipts.length === 0) {
          throw new Error(`${provider.name} hallucinated write confirmation without calling a write tool`);
        }
        const finalBody = writeReceipts.length > 0
          ? formatCompactWriteSummary(writeReceipts)
          : replyText;
        if (writeReceipts.length > 0 && !replyMarkup && writeReceipts[0].id && writeReceipts[0].action !== "delete") {
          replyMarkup = {
            inline_keyboard: [[
              { text: "📋 Xem thêm logs", callback_data: `show_log:${writeReceipts[0].id}` },
              { text: "↩️ Hoàn tác", callback_data: `undo_ask:${writeReceipts[0].id}` },
            ]],
          };
        }
        const footer = formatTelegramTelemetryFooter({
          providerName: provider.name,
          model: provider.model,
          elapsedMs: Date.now() - startedAt,
          usage,
          rateLimit: lastRateLimit,
        });
        return {
          text: `${finalBody}\n\n${footer}`,
          pendingAction,
          replyMarkup,
        };
      }

      usedTool = true;
      for (const tc of toolCalls) {
        const fnName = tc.function?.name;
        if (onStage) onStage(provider, `Đang chạy \`${fnName}\`...`);
        let fnArgs = {};
        try {
          fnArgs = typeof tc.function?.arguments === "string" ? JSON.parse(tc.function.arguments || "{}") : (tc.function?.arguments || {});
        } catch (e) {}
        let out;
        try {
          if (!tools.some((tool) => tool.function.name === fnName)) throw new Error("Tool không có trong phiên Telegram này.");
          if (LEDGER.handles(fnName)) {
            fnArgs.confirm = false;
            delete fnArgs.idempotency_key;
          }
          if (fnName === "submit_finance_transaction" && guardrailCtx) {
            const sanitized = sanitizeTelegramTxnDraft(fnArgs, guardrailCtx);
            const footer = formatTelegramTelemetryFooter({
              providerName: provider.name,
              model: provider.model,
              elapsedMs: Date.now() - startedAt,
              usage,
              rateLimit: lastRateLimit,
            });
            return buildDraftPreviewResult({ ...sanitized, footer });
          }
          if (fnName === "sync_person_sheet") {
            const sKey = `${String(fnArgs.person_name || "").trim().toLowerCase()}|${String(fnArgs.cycle_tag || "").trim()}`;
            if (syncedSheetCache.has(sKey)) {
              out = syncedSheetCache.get(sKey);
            } else {
              out = await executeBridgeTool(env, fnName, fnArgs);
              syncedSheetCache.set(sKey, out);
            }
          } else {
            if (fnName === "update_finance_transaction" && guardrailCtx?.accounts?.length && !fnArgs.account_name && !fnArgs.account_id) {
              const normUser = foldVietnameseText(guardrailCtx.userText || "");
              const mentionedAcc = guardrailCtx.accounts.find((acc) => normUser.includes(foldVietnameseText(acc.name)));
              if (mentionedAcc) {
                fnArgs.account_name = mentionedAcc.name;
                if (fnArgs.shop_source && foldVietnameseText(mentionedAcc.name).includes(foldVietnameseText(fnArgs.shop_source))) {
                  delete fnArgs.shop_source;
                }
                if (fnArgs.target_account_name && foldVietnameseText(fnArgs.target_account_name) === foldVietnameseText(mentionedAcc.name)) {
                  delete fnArgs.target_account_name;
                }
              }
            }
            if (fnName === "get_finance_transactions") {
              fnArgs.limit = Math.min(Number(fnArgs.limit || 5), 6);
            }
            out = await executeBridgeTool(env, fnName, fnArgs);
          }
        } catch (err) {
          out = { error: publicErrorMessage(err, config.sensitiveValues(env)) };
        }
        writeReceipts.push(...extractWriteReceipts(fnName, fnArgs, out));
        if (fnName === "update_finance_transaction" && out?.status === "confirmation_required" && (out.before?.id || out.after_preview?.id)) {
          const b = out.before || {};
          const a = out.after_preview || {};
          const txnId = a.id || b.id;
          const changes = out.changed_fields.map((field) => `• ${field}: ${b[field] ?? "-"} → ${a[field] ?? "-"}`);
          const footer = formatTelegramTelemetryFooter({
            providerName: provider.name,
            model: provider.model,
            elapsedMs: Date.now() - startedAt,
            usage,
            rateLimit: lastRateLimit,
          });
          return {
            text: `✏️ *Xác nhận cập nhật giao dịch:*\n• ID: \`${txnId}\`\n${changes.join("\n")}\n\n${footer}`,
            pendingAction: { type: "update_txn", args: fnArgs.txn_id ? fnArgs : { txn_id: txnId, changes: fnArgs.changes, override_lock: fnArgs.override_lock }, reviewed: out },
          };
        }
        if (out?.status === "confirmation_required" && ["delete_finance_transaction", "submit_finance_transactions_batch"].includes(fnName)) {
          const deleting = fnName === "delete_finance_transaction";
          const args = deleting && out.backup?.id ? { txn_id: out.backup.id, override_lock: fnArgs.override_lock } : fnArgs;
          return { text: `🧾 Xác nhận ${deleting ? "xoá" : "ghi batch"}:\n${JSON.stringify(out.deleted_preview_ids || (out.backup ? [out.backup, ...(out.cascade_deleted_ids || [])] : fnArgs.transactions))}`,
            pendingAction: { type: deleting ? "delete_txn" : "submit_batch", args, reviewed: out } };
        }
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: compactToolOutputForTelegram(fnName, out),
        });
      }
      if (writeReceipts.length > 0) {
        if (!replyMarkup && writeReceipts[0].id && writeReceipts[0].action !== "delete") {
          replyMarkup = {
            inline_keyboard: [[
              { text: "📋 Xem thêm logs", callback_data: `show_log:${writeReceipts[0].id}` },
              { text: "↩️ Hoàn tác", callback_data: `undo_ask:${writeReceipts[0].id}` },
            ]],
          };
        }
        const footer = formatTelegramTelemetryFooter({
          providerName: provider.name,
          model: provider.model,
          elapsedMs: Date.now() - startedAt,
          usage,
          rateLimit: lastRateLimit,
        });
        return {
          text: `${formatCompactWriteSummary(writeReceipts)}\n\n${footer}`,
          pendingAction,
          replyMarkup,
        };
      }
    }
    return { text: `⚠️ Đã vượt quá số vòng gọi tool (${provider.name}).`, pendingAction, replyMarkup };
  }

  async function runTelegramAgent(env, { text, imageUrl, imageKey: suppliedImageKey = null, history = [], onStage = null }) {
    const deadline = Date.now() + 22000;
    const catalog = await reads.getAgentCatalog(env);
    const { aliases, accounts, people, categories } = catalog;
    if (imageUrl && typeof parseImageDraft === "function") {
      const imageKey = suppliedImageKey || await imageIdempotencyKey(imageUrl);
      const previous = await reads.getImageReceipt(env, imageKey);
      if (previous?.state === "completed") {
        const receipts = extractWriteReceipts("submit_finance_transaction", {}, previous.response);
        return { text: `ℹ️ Ảnh này đã được ghi trước đó; không ghi lại.\n${formatCompactWriteSummary(receipts)}`, pendingAction: null, replyMarkup: null };
      }
      if (previous) throw new PublicError("Ảnh này đang được xử lý hoặc chưa rõ kết quả. Kiểm tra giao dịch trước khi thử lại; không ghi thêm.");
      const parsed = await parseImageDraft(env, { text, imageUrl, catalog });
      if (parsed?.kind === "balance_snapshot") {
        return reconcileBalanceSnapshot(env, { parsed, catalog, text, reads });
      }
      const view = await enrichment.enrichImageDraft(env, { parsed, catalog, text });
      const preview = buildDraftPreviewResult({
        draft: view.draft, hints: view.hints, pickKind: view.pickKind, candidates: view.candidates,
        accountCandidates: view.accountCandidates, needsAccountChoice: view.needsAccountChoice,
        footer: "_🤖 Vision Router · Chưa ghi DB_",
      });
      preview.pendingAction.imageKey = imageKey;
      return preview;
    }
    const providers = await buildTelegramProviderList(env, Boolean(imageUrl));
    if (!providers.length) {
      if (imageUrl) {
        throw new PublicError("Không có provider vision nào khả dụng. Hãy kiểm tra Workers AI binding AI, GEMINI_API_KEY, OPENROUTER_API_KEY hoặc MISTRAL_API_KEY.");
      }
      throw new Error("Chưa cấu hình AI key nào (GITHUB_TOKEN / OPENROUTER_API_KEY / DEEPSEEK_API_KEY / GROQ_API_KEY / MISTRAL_API_KEY / GEMINI_API_KEY / AI_API_KEY / NVIDIA_API_KEY).");
    }
    const aliasSection = aliases.length
      ? `\nTừ điển viết tắt:\n${aliases.map((a) => `• "${a.alias}" (${a.target_type}) -> "${a.target_name}"`).join("\n")}\n`
      : "";
    const bankNames = accounts.filter((a) => a.type !== "credit_card").map((a) => a.name).join(", ");
    const cardNames = accounts.filter((a) => a.type === "credit_card").map((a) => a.name).join(", ");
    const catNames = categories.map((c) => c.name).join(", ");
    const catalogSection = `\nDanh sách chuẩn (CHỈ dùng tên trong đây):\n• Bank/Ví: ${bankNames}\n• Thẻ: ${cardNames}\n• Category: ${catNames}\n`;

    const systemPrompt = `Trợ lý tài chính finance-manage-ag (Turso Live DB + Google Sheet).${catalogSection}${aliasSection}
Quy tắc:
1. Không bịa tên TK/người/ngày/số dư; mọi số liệu phải lấy từ tool. Nếu user không nêu ngày, để trống \`occurred_at\`. Nếu user không nêu tên người, để trống \`person_name\`.
2. Hỏi số dư/hạn mức/cashback/công nợ -> gọi get_finance_snapshot. Lịch sử -> get_finance_transactions.
3. Nhập giao dịch -> gọi submit_finance_transaction với tên TK/thẻ chuẩn từ danh sách trên và \`category_name\` hợp lệ (hệ thống sẽ tự hiện nút xác nhận cho user trước khi ghi DB).
4. Viết tắt mơ hồ -> gọi get_finance_context hỏi lại 2-4 lựa chọn; khi user dạy alias mới -> gọi save_learned_alias.
5. Xoá giao dịch -> gọi delete_finance_transaction(confirm=false) để hiện nút xác nhận.
6. Chỉ gọi sync_person_sheet tối đa 1 lần/(person, cycle).
7. Format Telegram: KHÔNG dùng Markdown table \`|---|\`, heading dài hoặc danh sách nguyên ledger. Chỉ giữ 3-7 dòng theo card. Mỗi số tiền phải format \`1.234.567 ₫\`. Với trace/reconcile: mở đầu bằng Kết luận, sau đó Gap Live DB, bằng chứng gần nhất, phần chưa khớp, và 1-2 câu yêu cầu evidence tiếp theo. Không tự thêm dòng ⚡.`;

    const userContent = [];
    if (text) userContent.push({ type: "text", text });
    if (imageUrl) userContent.push({ type: "image_url", image_url: { url: imageUrl } });

    const cleanHistory = (history || [])
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
      .slice(-4);

    const baseMessages = [
      { role: "system", content: systemPrompt },
      ...cleanHistory,
      { role: "user", content: userContent.length === 1 && text ? text : userContent },
    ];

    const tools = selectTelegramTools(text, Boolean(imageUrl));
    const guardrailCtx = { userText: text, hasImage: Boolean(imageUrl), accounts, people, aliases };

    const requireTool = Boolean(imageUrl) || needsToolGrounding(text);
    const triedProviders = [];
    for (const provider of providers) {
      if (deadline - Date.now() < 2000) {
        break;
      }
      triedProviders.push(provider.name);
      try {
        return await runTelegramAgentWithProvider(env, provider, baseMessages, tools, requireTool, { deadline, onStage, guardrailCtx });
      } catch {
        // Continue to the next configured provider without exposing upstream error details.
      }
    }
    if (imageUrl) {
      const tried = [...new Set(triedProviders)].join(" → ") || "none";
      throw new PublicError(`Không provider vision nào đọc được ảnh lúc này (đã thử: ${tried}). Kiểm tra Workers AI binding AI / GEMINI_API_KEY / OPENROUTER_API_KEY / MISTRAL_API_KEY.`);
    }
    throw new Error(`Tất cả ${providers.length} AI provider đều lỗi.`);
  }
  return { runTelegramAgent };
}
