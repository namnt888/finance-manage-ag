/**
 * Purpose: Deliver an HTTP image preview through the existing Telegram approval flow.
 * Owns: Image validation and delivery to the configured Telegram chat.
 * Dependencies: Injected Telegram agent, session, approval and client services.
 * Invariants: Uses the configured chat only; never commits a ledger write.
 */
import { canonicalImageData } from "../core/image_hash.mjs";
import { reviewedTransferText } from "./drafts.mjs";

export function createTelegramImagePush({ config, runTelegramAgent, loadTgSession, saveTgSession, sendTgText, approvals }) {
  return async function pushTelegramImage(env, body) {
    const chatId = config.telegramChatId(env);
    if (!chatId || !config.telegramBotToken(env)) return { error_code: "TELEGRAM_NOT_CONFIGURED" };
    if (typeof body.image_base64 !== "string" || body.image_url) return { error_code: "IMAGE_BASE64_REQUIRED" };
    const dataUri = body.image_base64.startsWith("data:")
      ? body.image_base64 : `data:image/jpeg;base64,${body.image_base64}`;
    let image;
    try {
      image = await canonicalImageData(dataUri);
    } catch {
      return { error_code: "INVALID_IMAGE_DATA" };
    }
    const text = String(body.text || body.notification_text || "").trim();
    const session = await loadTgSession(env, chatId);
    const result = await runTelegramAgent(env, { text, imageUrl: image.dataUri, imageKey: image.key, history: session.history });
    if (result.pendingAction && !["submit_draft", "balance_snapshot"].includes(result.pendingAction.type)) {
      throw new Error("Unsupported image approval");
    }
    const approval = result.pendingAction ? await approvals.issue(env, chatId, result.pendingAction) : null;
    const reply = approval ? reviewedTransferText(result.text, approval) : result.text;
    await saveTgSession(env, chatId, [
      ...session.history,
      { role: "user", content: text || "[Đã gửi ảnh bill]" },
      { role: "assistant", content: reply },
    ], approval);
    const messageId = await sendTgText(env, chatId, reply, result.replyMarkup || null);
    if (!messageId) return { error_code: "TELEGRAM_DELIVERY_FAILED" };
    return { status: "sent", message_id: messageId };
  };
}
