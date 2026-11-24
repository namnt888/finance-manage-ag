/**
 * Purpose: Authenticate and dispatch Telegram webhook requests.
 * Owns: Secret/header and allowed-chat validation before any service call.
 * Dependencies: Injected Telegram router and pure chat allowlist policy.
 * Invariants: Missing or invalid secret/chat fails before SQL or outbound traffic.
 */
import { telegramChatAllowed } from "../../telegram/approvals.mjs";

export function createTelegramWebhook({ handleTelegramUpdate }) {
  /** POST update: validate secret/chat before routing; service timeouts and side effects are delegated. */
  return async function handleTelegramWebhook(request, env, ctx) {
    if (!env.TELEGRAM_WEBHOOK_SECRET?.trim() ||
        request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("Forbidden", { status: 403 });
    }
    const update = await request.json();
    if (!telegramChatAllowed(env, (update.callback_query ? update.callback_query.message : update.message)?.chat?.id)) {
      return new Response("Forbidden", { status: 403 });
    }
    return handleTelegramUpdate(env, update, ctx);
  };
}
