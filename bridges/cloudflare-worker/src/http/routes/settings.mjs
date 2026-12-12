import { createTelegramWebhookAdmin } from "./telegram_webhook_admin.mjs";

/**
 * Purpose: Serve system settings, Telegram notification and local-task notification endpoints.
 * Owns: Request authentication, body validation, task-card formatting and response serialization.
 * Dependencies: Injected settings service, Telegram session reader, client, config and fetch.
 * Invariants: A configured bridge token is required before reads, writes or notifications; secrets are never echoed.
 */
function taskStatusStyle(rawStatus) {
  const normalized = String(rawStatus || "done").trim().toLowerCase() || "done";
  if (["done", "ok", "success", "passed", "completed"].includes(normalized)) {
    return { label: normalized, icon: "✅", color: 0x22c55e };
  }
  if (["failed", "fail", "error", "aborted"].includes(normalized)) {
    return { label: normalized, icon: "❌", color: 0xef4444 };
  }
  if (["warn", "warning", "partial"].includes(normalized)) {
    return { label: normalized, icon: "⚠️", color: 0xf59e0b };
  }
  return { label: normalized, icon: "ℹ️", color: 0x3b82f6 };
}

function formatDuration(rawDuration) {
  if (rawDuration === null || rawDuration === undefined || rawDuration === "") return "";
  if (typeof rawDuration === "number" && Number.isFinite(rawDuration)) return `${rawDuration}s`;
  return String(rawDuration).trim().slice(0, 40);
}

function formatLocalTaskMessages({ agent, title, status, duration, detail }) {
  const style = taskStatusStyle(status);
  const metaParts = [`Status: \`${style.label}\``];
  if (duration) metaParts.push(`Thời gian: \`${duration}\``);
  const tgLines = [`${style.icon} *[${agent}]* ${title}`, metaParts.join(" · ")];
  if (detail) tgLines.push(detail);

  const fields = [
    { name: "Agent", value: agent, inline: true },
    { name: "Status", value: `${style.icon} ${style.label}`, inline: true },
  ];
  if (duration) fields.push({ name: "Duration", value: duration, inline: true });

  const embed = {
    title: `${style.icon} [${agent}] ${title}`.slice(0, 256),
    color: style.color,
    fields,
    timestamp: new Date().toISOString(),
  };
  if (detail) embed.description = detail.slice(0, 2000);

  return {
    statusLabel: style.label,
    telegramText: tgLines.join("\n"),
    discordPayload: { embeds: [embed] },
  };
}

function normalizeRequestedChannels(body) {
  const raw = body?.channels ?? body?.channel;
  if (!raw || raw === "all" || raw === "both") return new Set(["telegram", "discord"]);
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const out = new Set(list.map((c) => String(c || "").trim().toLowerCase()).filter((c) => c === "telegram" || c === "discord"));
  return out.size ? out : new Set(["telegram", "discord"]);
}

export function createSettingsRoutes({
  SYSTEM_AUTO,
  getRecentChatRows,
  sendTgText,
  tgApi,
  config,
  fetch: fetchApi = (...args) => globalThis.fetch(...args),
}) {
  const handleTelegramWebhookAdmin = createTelegramWebhookAdmin({ tgApi, config });

  function isAuthorized(request, env, allowQueryToken = false) {
    const token = request.headers.get("X-Bridge-Token") || (allowQueryToken ? new URL(request.url).searchParams.get("token") || "" : "");
    const bridgeToken = config.bridgeToken(env);
    return Boolean(bridgeToken) && token === bridgeToken;
  }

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
    if (!isAuthorized(request, env)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const body = await request.json();
    const message = String(body.text || "").trim();
    if (!message) {
      return new Response(JSON.stringify({ error: "Missing text" }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const botRole = String(body.bot_role || "txn").trim().toLowerCase() || "txn";
    const rows = await getRecentChatRows(env).catch(() => []);
    const chatId = config.telegramChatId(env) || rows?.[0]?.chat_id;
    const botToken = config.telegramBotToken(env, botRole);
    if (!chatId || !botToken) {
      return new Response(JSON.stringify({ status: "skipped", reason: "Telegram chat_id or bot token missing" }), {
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    const msgId = await sendTgText(env, chatId, message, null, { botRole });
    return new Response(JSON.stringify({ status: "sent", chat_id: chatId, message_id: msgId, bot_role: botRole }), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  /** Requires X-Bridge-Token; sends a concise task-done card to Telegram Tasks Bot and/or Discord webhook. */
  async function handleNotifyLocalTask(request, env, url, cors) {
    if (!isAuthorized(request, env)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const title = String(body?.title || "").trim().slice(0, 200);
    if (!title) {
      return new Response(JSON.stringify({ error: "Missing title" }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const agent = String(body?.agent || "local-agent").trim().slice(0, 60) || "local-agent";
    const duration = formatDuration(body?.duration);
    const detail = String(body?.detail || "").trim().slice(0, 1000);
    const channels = normalizeRequestedChannels(body);
    const { statusLabel, telegramText, discordPayload } = formatLocalTaskMessages({
      agent,
      title,
      status: body?.status,
      duration,
      detail,
    });

    let telegram = { status: "skipped", reason: "channel not requested" };
    if (channels.has("telegram")) {
      const rows = await getRecentChatRows(env).catch(() => []);
      const chatId = config.telegramChatId(env) || rows?.[0]?.chat_id;
      const tasksToken = (typeof config.telegramTasksBotToken === "function" && config.telegramTasksBotToken(env))
        || config.telegramBotToken(env, "tasks");
      if (!chatId || !tasksToken) {
        telegram = { status: "skipped", reason: "Telegram chat_id or tasks bot token missing" };
      } else {
        try {
          const msgId = await sendTgText(env, chatId, telegramText, null, { botRole: "tasks" });
          telegram = msgId
            ? { status: "sent", chat_id: chatId, message_id: msgId, bot_role: "tasks" }
            : { status: "failed", chat_id: chatId, bot_role: "tasks" };
        } catch {
          telegram = { status: "failed", chat_id: chatId, bot_role: "tasks" };
        }
      }
    }

    let discord = { status: "skipped", reason: "channel not requested" };
    if (channels.has("discord")) {
      const webhookUrl = typeof config.discordTasksWebhookUrl === "function" ? config.discordTasksWebhookUrl(env) : "";
      if (!webhookUrl) {
        discord = { status: "skipped", reason: "DISCORD_TASKS_WEBHOOK_URL not configured" };
      } else {
        try {
          const res = await fetchApi(webhookUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(discordPayload),
            signal: AbortSignal.timeout(10000),
          });
          discord = { status: res.ok ? "sent" : "failed", http_status: res.status };
        } catch {
          discord = { status: "failed", http_status: 0 };
        }
      }
    }

    const anySent = telegram.status === "sent" || discord.status === "sent";
    const anyFailed = telegram.status === "failed" || discord.status === "failed";
    const overallStatus = anySent ? "sent" : anyFailed ? "error" : "skipped";
    const httpStatus = overallStatus === "error" ? 502 : 200;

    return new Response(JSON.stringify({
      status: overallStatus,
      agent,
      title,
      task_status: statusLabel,
      telegram,
      discord,
    }), {
      status: httpStatus,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  return { handleSettings, handleNotifyTelegram, handleNotifyLocalTask, handleTelegramWebhookAdmin };
}
