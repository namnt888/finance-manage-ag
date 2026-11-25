import { createTelegramWebhookAdmin } from "./telegram_webhook_admin.mjs";

/**
 * Purpose: Serve system settings and Telegram notification endpoints.
 * Owns: Request authentication, body validation and response serialization.
 * Dependencies: Injected settings service, Telegram session reader and client.
 * Invariants: A configured bridge token is required before reads, writes or notifications.
 */
export function createSettingsRoutes({ SYSTEM_AUTO, getRecentChatRows, sendTgText, tgApi, config }) {
  const handleTelegramWebhookAdmin = createTelegramWebhookAdmin({ tgApi, config });
  /** Requires the bridge token; GET reads and POST updates settings, with DB timeouts delegated to the service. */
  async function handleSettings(request, env, url, cors) {
    const token = request.headers.get("X-Bridge-Token") || url.searchParams.get("token") || "";
    const bridgeToken = config.bridgeToken(env);
    if (!bridgeToken || token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
    }
    if (request.method === "GET") {
      const settings = await SYSTEM_AUTO.getSystemSettings(env);
      return new Response(JSON.stringify({ status: "ok", settings }), {
        headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
    const body = await request.json();
    const saved = await SYSTEM_AUTO.saveSystemSettings(env, body.settings || body);
    return new Response(JSON.stringify({ status: "saved", settings: saved }), {
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  /** Requires token and nonempty message; may send one Telegram notification after a DB-timeout-bounded lookup. */
  async function handleNotifyTelegram(request, env, url, cors) {
    const token = request.headers.get("X-Bridge-Token") || "";
    const bridgeToken = config.bridgeToken(env);
    if (!bridgeToken || token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const body = await request.json();
    const message = String(body.text || "").trim();
    if (!message) {
      return new Response(JSON.stringify({ error: "Missing text" }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const rows = await getRecentChatRows(env).catch(() => []);
    const chatId = config.telegramChatId(env) || rows?.[0]?.chat_id;
    if (!chatId || !config.telegramBotToken(env)) {
      return new Response(JSON.stringify({ status: "skipped", reason: "Telegram chat_id or bot token missing" }), {
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    const msgId = await sendTgText(env, chatId, message);
    return new Response(JSON.stringify({ status: "sent", chat_id: chatId, message_id: msgId }), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  return { handleSettings, handleNotifyTelegram, handleTelegramWebhookAdmin };
}
