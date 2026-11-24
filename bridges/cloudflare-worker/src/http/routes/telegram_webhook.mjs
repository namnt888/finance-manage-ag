/**
 * Purpose: Authenticate and dispatch Telegram webhook requests.
 * Owns: Secret/header and allowed-chat validation before any service call.
 * Dependencies: Injected Telegram router and pure chat allowlist policy.
 * Invariants: Missing or invalid secret/chat fails before SQL or outbound traffic.
 */
import { telegramChatAllowed } from "../../telegram/approvals.mjs";

export function createTelegramWebhook({ handleTelegramUpdate, config, observer, sendTgText }) {
  /** POST update: validate secret/chat before routing; service timeouts and side effects are delegated. */
  return async function handleTelegramWebhook(request, env, ctx) {
    const secret = config.telegramWebhookSecret(env);
    if (!secret?.trim() || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
      return new Response("Forbidden", { status: 403 });
    }
    const update = await request.json();
    if (!telegramChatAllowed((update.callback_query ? update.callback_query.message : update.message)?.chat?.id,
      config.telegramChatId(env), config.telegramAllowedChatIds(env))) {
      return new Response("Forbidden", { status: 403 });
    }
    const chatId = (update.callback_query ? update.callback_query.message : update.message)?.chat?.id;
    const protectedContext = ctx && typeof ctx.waitUntil === "function" ? {
      waitUntil(promise) {
        const startedAt = performance.now();
        ctx.waitUntil(Promise.resolve(promise).catch(async (error) => {
          observer.failure({ route: "telegram", operation: "telegram_process", phase: "process", error, startedAt });
          try {
            await sendTgText(env, chatId, "⚠️ Không thể xác nhận kết quả. Hãy kiểm tra Live DB trước khi thử lại.");
          } catch (notificationError) {
            observer.failure({ route: "telegram", operation: "telegram_process", phase: "process", error: notificationError, startedAt });
          }
        }));
      },
    } : ctx;
    return handleTelegramUpdate(env, update, protectedContext);
  };
}
