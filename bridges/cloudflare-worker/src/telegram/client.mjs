/**
 * Purpose: Send and edit Telegram messages through the Bot API across txn, alerts and tasks bot roles.
 * Owns: API calls, bot-role token resolution, Markdown fallback and UUID-copy buttons.
 * Dependencies: Injected fetch and per-request Telegram configuration.
 * Invariants: Never sends a message during module construction or changes ledger state.
 */
const VALID_BOT_ROLES = new Set(["txn", "alerts", "tasks"]);

function normalizeBotRole(options = null) {
  const raw = typeof options === "string" ? options : options?.botRole;
  const role = String(raw || "txn").trim().toLowerCase();
  return VALID_BOT_ROLES.has(role) ? role : "txn";
}

export function createTelegramClient({ fetch: fetchApi, config }) {
  function resolveBotToken(env, options = null) {
    const role = normalizeBotRole(options);
    if (role === "alerts" && typeof config.telegramAlertsBotToken === "function") {
      return config.telegramAlertsBotToken(env) || config.telegramBotToken(env);
    }
    if (role === "tasks" && typeof config.telegramTasksBotToken === "function") {
      return config.telegramTasksBotToken(env) || config.telegramBotToken(env);
    }
    return config.telegramBotToken(env, role);
  }

  async function tgApi(env, method, payload, options = null) {
    const token = resolveBotToken(env, options);
    const res = await fetchApi(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    return res.json().catch(() => ({ ok: false }));
  }

  function extractUniqueUuids(text = "", maxCount = 6) {
    const matches = String(text || "").match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
    const seen = new Set();
    const out = [];
    for (const m of matches) {
      const id = m.toLowerCase();
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
        if (out.length >= maxCount) break;
      }
    }
    return out;
  }

  function attachAutoCopyUuidButtons(text, replyMarkup = null) {
    const uuids = extractUniqueUuids(text, 6);
    if (!uuids.length) return replyMarkup;
    const existingRows = Array.isArray(replyMarkup?.inline_keyboard)
      ? replyMarkup.inline_keyboard.map((row) => [...row])
      : [];
    const hasCopyAlready = existingRows.some((row) => row.some((btn) => btn && btn.copy_text));
    if (hasCopyAlready) return { inline_keyboard: existingRows };

    if (uuids.length === 1) {
      existingRows.unshift([{ text: "📎 Copy ID", copy_text: { text: uuids[0] } }]);
    } else {
      const copyRows = [];
      for (let i = 0; i < uuids.length; i += 2) {
        const row = [];
        for (const offset of [0, 1]) {
          const id = uuids[i + offset];
          if (!id) break;
          row.push({ text: `📎 Copy #${i + offset + 1} (${id.slice(0, 6)})`, copy_text: { text: id } });
        }
        if (row.length) copyRows.push(row);
      }
      existingRows.push(...copyRows);
    }
    return { inline_keyboard: existingRows };
  }

  function stripCopyTextButtons(replyMarkup = null) {
    if (!Array.isArray(replyMarkup?.inline_keyboard)) return null;
    const rows = replyMarkup.inline_keyboard
      .map((row) => row.filter((btn) => btn && !btn.copy_text))
      .filter((row) => row.length > 0);
    return rows.length ? { inline_keyboard: rows } : null;
  }

  async function sendTgText(env, chatId, text, replyMarkup = null, options = null) {
    // Scheduled runs marked silent (AUTOPAY_CRON_TELEGRAM=off) still execute, they just don't notify.
    if (config.telegramCronSilent(env)) return null;
    const role = normalizeBotRole(options);
    const enrichedMarkup = attachAutoCopyUuidButtons(text, replyMarkup);
    const payload = { chat_id: chatId, text, parse_mode: "Markdown" };
    if (enrichedMarkup) payload.reply_markup = enrichedMarkup;
    let data = await tgApi(env, "sendMessage", payload, role);
    if (!data.ok) {
      const plain = { chat_id: chatId, text };
      if (enrichedMarkup) plain.reply_markup = enrichedMarkup;
      data = await tgApi(env, "sendMessage", plain, role);
    }
    if (!data.ok && enrichedMarkup) {
      const fallbackMarkup = stripCopyTextButtons(replyMarkup);
      const fallbackPayload = { chat_id: chatId, text };
      if (fallbackMarkup) fallbackPayload.reply_markup = fallbackMarkup;
      data = await tgApi(env, "sendMessage", fallbackPayload, role);
    }
    return data?.result?.message_id || null;
  }

  async function editTgText(env, chatId, messageId, text, replyMarkup = null, options = null) {
    if (!messageId) return sendTgText(env, chatId, text, replyMarkup, options);
    const role = normalizeBotRole(options);
    const enrichedMarkup = attachAutoCopyUuidButtons(text, replyMarkup);
    const payload = { chat_id: chatId, message_id: messageId, text, parse_mode: "Markdown" };
    if (enrichedMarkup) payload.reply_markup = enrichedMarkup;
    let data = await tgApi(env, "editMessageText", payload, role);
    if (!data.ok) {
      const plain = { chat_id: chatId, message_id: messageId, text };
      if (enrichedMarkup) plain.reply_markup = enrichedMarkup;
      data = await tgApi(env, "editMessageText", plain, role);
    }
    if (!data.ok && enrichedMarkup) {
      const fallbackMarkup = stripCopyTextButtons(replyMarkup);
      const fallbackPayload = { chat_id: chatId, message_id: messageId, text };
      if (fallbackMarkup) fallbackPayload.reply_markup = fallbackMarkup;
      data = await tgApi(env, "editMessageText", fallbackPayload, role);
    }
    if (!data.ok) {
      return sendTgText(env, chatId, text, replyMarkup, options);
    }
    return messageId;
  }
  return { tgApi, sendTgText, editTgText, resolveBotToken };
}
