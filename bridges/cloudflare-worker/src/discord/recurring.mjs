/**
 * Purpose: Build Discord Embeds and Action Rows for #auto-recurring reminders and #batch-transfer notices, and send them safely.
 * Owns: Recurring Salary/Services T-1/T-0 reminder embeds, Run/Skip buttons, Batch Transfer summary embeds, and channel-fallback delivery.
 * Dependencies: Pure Discord formatting helpers from embeds.mjs and REST/component helpers from client.mjs.
 * Invariants: Never reads env bindings directly, never mutates ledger state, never logs tokens, and delivery failures never throw.
 */
import { DISCORD_COLORS, buildEmbed, fmtVnd, truncateText } from "./embeds.mjs";
import { DISCORD_BUTTON_STYLES, buildActionRow, buildButton, createDiscordClient } from "./client.mjs";

function sanitizeHttpsUrl(rawUrl, { disallowAppsScript = false } = {}) {
  const url = String(rawUrl || "").trim();
  if (!/^https:\/\//i.test(url)) return "";
  if (disallowAppsScript && /^https:\/\/script\.google\.com\//i.test(url)) return "";
  return url;
}

function readConfigValue(accessor, env) {
  if (typeof accessor === "function") return String(accessor(env) || "").trim();
  if (typeof accessor === "string") return accessor.trim();
  return "";
}

function normalizeStage(stage) {
  const raw = String(stage || "").trim().toUpperCase();
  if (raw === "T-1" || raw.startsWith("T-1")) return { code: "T-1", label: "T-1 (Ngày mai)", color: DISCORD_COLORS.warning, icon: "⏰" };
  if (raw === "T-0" || raw.startsWith("T-0")) return { code: "T-0", label: "T-0 (Hôm nay)", color: DISCORD_COLORS.info, icon: "🔔" };
  return { code: raw || "T-0", label: raw || "Định kỳ", color: DISCORD_COLORS.info, icon: "🔁" };
}

function defaultRecurringMeta(kind) {
  const normalized = String(kind || "").trim().toLowerCase();
  if (normalized === "salary") return { title: "Nhắc nhận lương định kỳ", accountName: "Vcb Salad", badge: "💼 Lương" };
  if (normalized === "services" || normalized === "service") {
    return { title: "Nhắc dịch vụ định kỳ (YouTube / Google One / iCloud)", accountName: "Vcb Digi", badge: "🧾 Dịch vụ" };
  }
  return { title: "Nhắc giao dịch định kỳ", accountName: "Chưa gắn tài khoản", badge: "🔁 Định kỳ" };
}

function sumRecurringItems(items) {
  return Array.isArray(items) ? items.reduce((acc, item) => acc + Number(item?.amount || 0), 0) : 0;
}

export function buildRecurringReminderEmbed({
  kind = "recurring",
  title = "",
  amount = null,
  accountName = "",
  accountImageUrl = "",
  dueDate = "",
  stage = "T-0",
  items = [],
} = {}) {
  const stageInfo = normalizeStage(stage);
  const defaults = defaultRecurringMeta(kind);
  const resolvedTitle = String(title || defaults.title).trim();
  const resolvedAccount = String(accountName || defaults.accountName).trim();
  const resolvedAmount = amount != null && Number.isFinite(Number(amount)) ? Number(amount) : sumRecurringItems(items);
  const resolvedDueDate = String(dueDate || "-").trim();
  const iconUrl = sanitizeHttpsUrl(accountImageUrl);

  const fields = [
    { name: "📅 Ngày dự kiến", value: `**${resolvedDueDate}**`, inline: true },
    { name: "💰 Số tiền dự kiến", value: `**${fmtVnd(resolvedAmount)}**`, inline: true },
    { name: "🏦 Tài khoản", value: `**${resolvedAccount}**`, inline: true },
  ];

  if (Array.isArray(items) && items.length) {
    const lines = items.slice(0, 12).map((item) => {
      const label = String(item?.name || item?.label || item?.title || "Khoản mục").trim();
      const itemAmount = Number(item?.amount || 0);
      const note = item?.note ? ` _(${truncateText(item.note, 40)})_` : "";
      return `• **${label}**: **${fmtVnd(itemAmount)}**${note}`;
    });
    fields.push({
      name: `📋 Chi tiết (${items.length})`,
      value: truncateText(lines.join("\n"), 1024),
      inline: false,
    });
  }

  return buildEmbed({
    author: {
      name: `${defaults.badge} • ${resolvedAccount}`,
      ...(iconUrl ? { icon_url: iconUrl } : {}),
    },
    title: `${stageInfo.icon} ${resolvedTitle} • ${stageInfo.label}`,
    color: stageInfo.color,
    fields,
    footer: `Live DB • #auto-recurring • ${stageInfo.code}`,
    timestamp: true,
  });
}

export function buildRecurringReminderComponents(kind, cycleKey) {
  const safeKind = truncateText(String(kind || "recurring").trim().toLowerCase().replace(/[^a-z0-9_-]/g, ""), 24) || "recurring";
  const safeCycle = truncateText(String(cycleKey || "").trim().replace(/\s+/g, ""), 48);
  if (!safeCycle) return [];

  return [
    buildActionRow([
      buildButton({
        customId: `discord_rec_run:${safeKind}:${safeCycle}`,
        label: "Tạo ngay",
        emoji: "✅",
        style: DISCORD_BUTTON_STYLES.success,
      }),
      buildButton({
        customId: `discord_rec_skip:${safeKind}:${safeCycle}`,
        label: "Bỏ qua",
        emoji: "⏭️",
        style: DISCORD_BUTTON_STYLES.secondary,
      }),
    ]),
  ];
}

function resolveBatchStatusMeta(status) {
  const st = String(status || "").trim().toLowerCase();
  if (["completed", "synced", "ready", "success", "done"].includes(st)) return { color: DISCORD_COLORS.success, badge: "✅ Đã đồng bộ sẵn sàng", icon: "✅" };
  if (["failed", "error"].includes(st)) return { color: DISCORD_COLORS.danger, badge: "❌ Đồng bộ thất bại", icon: "🚨" };
  if (["pending", "partial", "warning", "draft"].includes(st)) return { color: DISCORD_COLORS.warning, badge: "⏳ Đang chờ xử lý", icon: "⚠️" };
  return { color: DISCORD_COLORS.info, badge: st ? `ℹ️ ${status}` : "ℹ️ Đã cập nhật Batch", icon: "📦" };
}

export function buildBatchTransferDiscordEmbed({
  bank = "",
  cycleMonth = "",
  totalAmount = 0,
  rowCount = 0,
  spreadsheetUrl = "",
  status = "synced",
} = {}) {
  const bankCode = String(bank || "BATCH").trim().toUpperCase();
  const cycle = String(cycleMonth || "-").trim();
  const amount = Number(totalAmount || 0);
  const rows = Math.max(0, Math.round(Number(rowCount || 0)));
  const statusMeta = resolveBatchStatusMeta(status);
  const sheetUrl = sanitizeHttpsUrl(spreadsheetUrl, { disallowAppsScript: true });

  const fields = [
    { name: "🏦 Ngân hàng", value: `**${bankCode}**`, inline: true },
    { name: "📅 Kỳ Batch", value: `\`${cycle}\``, inline: true },
    { name: "📌 Trạng thái", value: statusMeta.badge, inline: true },
    { name: "💸 Tổng tiền Batch", value: `**${fmtVnd(amount)}**`, inline: true },
    { name: "📋 Số dòng giao dịch", value: `**${rows}** dòng`, inline: true },
  ];

  if (sheetUrl) {
    fields.push({
      name: "📊 Google Sheet",
      value: `[📄 Mở Google Sheet Batch](${sheetUrl})`,
      inline: false,
    });
  }

  const embed = buildEmbed({
    author: { name: `Finance OS Batch Transfer • ${bankCode}` },
    title: `${statusMeta.icon} Batch Transfer ${bankCode} • Kỳ ${cycle}`,
    color: statusMeta.color,
    fields,
    footer: `Live DB • #batch-transfer • ${bankCode}`,
    timestamp: true,
  });

  if (sheetUrl) {
    embed.url = sheetUrl;
  }
  return embed;
}

async function sendToChannel(env, { discordClient, config } = {}, { primaryChannelId, fallbackChannelId, missingReason, embed, components = null }) {
  const targetChannelId = primaryChannelId || fallbackChannelId;
  const fallbackUsed = !primaryChannelId && Boolean(fallbackChannelId);
  const botToken = readConfigValue(config?.discordBotToken, env);

  if (!targetChannelId) return { status: "skipped", reason: missingReason };
  if (!botToken) return { status: "skipped", reason: "DISCORD_BOT_TOKEN missing" };
  if (!embed || typeof embed !== "object") return { status: "skipped", reason: "embed missing" };

  const client = discordClient && typeof discordClient.sendChannelMessage === "function"
    ? discordClient
    : createDiscordClient({ config });

  const body = { embeds: [embed], ...(Array.isArray(components) && components.length ? { components } : {}) };

  try {
    const res = await client.sendChannelMessage(env, targetChannelId, body);
    return { status: "sent", channel_id: targetChannelId, fallback_used: fallbackUsed, message_id: res?.id || null };
  } catch (err) {
    return {
      status: "failed",
      channel_id: targetChannelId,
      fallback_used: fallbackUsed,
      error: err?.publicMessage || err?.message || "Discord channel send failed",
    };
  }
}

export async function sendDiscordRecurringReminder(env, { discordClient = null, config = null } = {}, payload = {}) {
  const primaryChannelId = String(payload?.channelId || "").trim()
    || readConfigValue(config?.discordChannelRecurringId, env);
  const fallbackChannelId = readConfigValue(config?.discordChannelAlertsId, env);
  const embed = payload?.embed || buildRecurringReminderEmbed(payload);
  const components = payload?.components !== undefined
    ? payload.components
    : (payload?.cycleKey ? buildRecurringReminderComponents(payload.kind, payload.cycleKey) : null);

  return sendToChannel(env, { discordClient, config }, {
    primaryChannelId,
    fallbackChannelId,
    missingReason: "DISCORD_CHANNEL_RECURRING_ID and DISCORD_CHANNEL_ALERTS_ID missing",
    embed,
    components,
  });
}

export async function sendDiscordBatchTransferNotice(env, { discordClient = null, config = null } = {}, payload = {}) {
  const primaryChannelId = String(payload?.channelId || "").trim()
    || readConfigValue(config?.discordChannelBatchId, env);
  const fallbackChannelId = readConfigValue(config?.discordChannelTasksId, env);
  const embed = payload?.embed || buildBatchTransferDiscordEmbed(payload);
  const components = Array.isArray(payload?.components) && payload.components.length ? payload.components : null;

  return sendToChannel(env, { discordClient, config }, {
    primaryChannelId,
    fallbackChannelId,
    missingReason: "DISCORD_CHANNEL_BATCH_ID and DISCORD_CHANNEL_TASKS_ID missing",
    embed,
    components,
  });
}
