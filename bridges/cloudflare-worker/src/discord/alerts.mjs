/**
 * Purpose: Build rich Vietnamese Discord Embeds for Auto-Pay deadline alerts and send them to #autopay-alerts.
 * Owns: Auto-Pay alert embed formatting (status colors, bank/card logo author icon, balance/shortfall, Batch Sheet link)
 * and non-throwing Discord channel delivery.
 * Dependencies: Pure Discord formatting helpers from embeds.mjs and optional Discord client from client.mjs.
 * Invariants: Never mutates ledger state, never logs tokens, and delivery failures never throw to block Telegram cron.
 */
import { DISCORD_COLORS, fmtVnd, truncateText } from "./embeds.mjs";
import { createDiscordClient } from "./client.mjs";

function sanitizeHttpsUrl(rawUrl, { disallowAppsScript = false } = {}) {
  const url = String(rawUrl || "").trim();
  if (!/^https:\/\//i.test(url)) return "";
  if (disallowAppsScript && /^https:\/\/script\.google\.com\//i.test(url)) return "";
  return url;
}

function resolveLogoUrl(cycle, sourceBalance) {
  const candidates = [
    cycle?.bank_logo_url,
    cycle?.source_bank_image_url,
    cycle?.image_url,
    cycle?.logo_url,
    sourceBalance && typeof sourceBalance === "object" ? sourceBalance.image_url : null,
    sourceBalance && typeof sourceBalance === "object" ? sourceBalance.logo_url : null,
    ...(Array.isArray(cycle?.cards) ? cycle.cards.map((c) => c?.image_url || c?.logo_url) : []),
  ];
  for (const candidate of candidates) {
    const valid = sanitizeHttpsUrl(candidate);
    if (valid) return valid;
  }
  return "";
}

function resolveSourceBalance(cycle = {}, sourceBalance = null) {
  if (typeof sourceBalance === "number" && Number.isFinite(sourceBalance)) {
    const yieldBal = Number(cycle?.bank_yield_balance || 0);
    return {
      accountName: cycle?.source_bank_name || "Chưa gắn Bank nguồn",
      ownBalance: sourceBalance,
      yieldBalance: yieldBal,
      availableBalance: sourceBalance + Math.max(0, yieldBal),
    };
  }
  if (sourceBalance && typeof sourceBalance === "object") {
    const own = Number(sourceBalance.own_balance ?? sourceBalance.bank_own_balance ?? cycle?.bank_own_balance ?? 0);
    const avail = Number(sourceBalance.available_balance ?? sourceBalance.bank_available_balance ?? cycle?.bank_available_balance ?? own);
    const yieldBal = Number(
      sourceBalance.yield_balance
      ?? sourceBalance.bank_yield_balance
      ?? cycle?.bank_yield_balance
      ?? Math.max(0, avail - own),
    );
    return {
      accountName: sourceBalance.account_name || sourceBalance.name || cycle?.source_bank_name || "Chưa gắn Bank nguồn",
      ownBalance: own,
      yieldBalance: yieldBal,
      availableBalance: avail,
    };
  }
  const own = Number(cycle?.bank_own_balance ?? 0);
  const avail = Number(cycle?.bank_available_balance ?? own);
  const yieldBal = Number(cycle?.bank_yield_balance ?? Math.max(0, avail - own));
  return {
    accountName: cycle?.source_bank_name || "Chưa gắn Bank nguồn",
    ownBalance: own,
    yieldBalance: yieldBal,
    availableBalance: avail,
  };
}

function normalizeStageLabel(stage) {
  const raw = String(stage || "").trim().toUpperCase();
  if (!raw) return "";
  if (raw === "T-0_17H") return "T-0 (17:00)";
  if (raw === "T-0_08H" || raw === "T-0") return "T-0 (Hôm nay)";
  if (raw === "T-1_08H" || raw === "T-1") return "T-1 (Ngày mai)";
  if (raw === "T-3" || raw === "T-3_08H") return "T-3 (Còn 3 ngày)";
  return raw;
}

function resolveAlertColor({ stage, status, shortfall, totalAmount, fundingReviewRequired }) {
  const s = String(stage || "").trim().toUpperCase();
  const st = String(status || "").trim().toLowerCase();
  const isT0 = s.startsWith("T-0");
  const isT1 = s.startsWith("T-1");

  if (st === "completed" || st === "funded_ready") {
    return DISCORD_COLORS.success;
  }
  if (isT0 && (shortfall > 0 || st === "missing_batch" || fundingReviewRequired)) {
    return DISCORD_COLORS.danger;
  }
  if (isT0) {
    return DISCORD_COLORS.danger;
  }
  if (shortfall > 0 || st === "missing_batch" || fundingReviewRequired || isT1) {
    return DISCORD_COLORS.warning;
  }
  if (totalAmount > 0 && shortfall <= 0) {
    return DISCORD_COLORS.success;
  }
  return DISCORD_COLORS.info;
}

function formatStatusBadge(status, shortfall, totalAmount) {
  const st = String(status || "").trim().toLowerCase();
  if (st === "completed") return "✅ Đã thanh toán";
  if (st === "funded_ready") return "✅ Đã đủ tiền (Funded)";
  if (st === "skipped_zero") return "⚪ Không phát sinh nợ (0 ₫)";
  if (st === "missing_batch") return "⚠️ Chưa nhập Batch sao kê";
  if (shortfall > 0) return `🚨 Thiếu ${fmtVnd(shortfall)}`;
  if (totalAmount > 0) return "✅ Số dư bank đủ";
  return "ℹ️ Chờ đối chiếu";
}

export function buildAutopayAlertEmbed(cycle = {}, sourceBalance = null, { stage = "" } = {}) {
  const effectiveStage = stage || cycle?.stage || "";
  const stageLabel = normalizeStageLabel(effectiveStage);
  const clusterName = String(cycle?.cluster_name || cycle?.cluster_key || "Cụm thẻ tín dụng").trim();
  const dueDate = String(cycle?.due_date || "-").trim();
  const cycleMonth = String(cycle?.cycle_month || "").trim();
  const totalAmount = Number(cycle?.total_amount || 0);
  const balance = resolveSourceBalance(cycle, sourceBalance);
  const exactShortfall = cycle?.exact_shortfall != null
    ? Math.max(0, Math.round(Number(cycle.exact_shortfall)))
    : Math.max(0, Math.round(totalAmount - balance.ownBalance));
  const roundedShortfall = Number(cycle?.rounded_shortfall || 0);
  const logoUrl = resolveLogoUrl(cycle, sourceBalance);
  const sheetUrl = sanitizeHttpsUrl(
    cycle?.batch_sheet_url || cycle?.sheet_url || cycle?.spreadsheet_url,
    { disallowAppsScript: true },
  );

  const color = resolveAlertColor({
    stage: effectiveStage,
    status: cycle?.status,
    shortfall: exactShortfall,
    totalAmount,
    fundingReviewRequired: Boolean(cycle?.funding_review_required),
  });

  const isT0 = String(effectiveStage).toUpperCase().startsWith("T-0");
  const titlePrefix = isT0 ? "🚨" : (exactShortfall > 0 ? "⚠️" : "⏰");
  const title = truncateText(
    `${titlePrefix} Auto-Pay ${clusterName}${stageLabel ? ` • ${stageLabel}` : ""}`,
    256,
  );

  const balanceParts = [`Riêng: **${fmtVnd(balance.ownBalance)}**`];
  if (balance.yieldBalance > 0) {
    balanceParts.push(`Hũ: **${fmtVnd(balance.yieldBalance)}**`);
    balanceParts.push(`Tổng: **${fmtVnd(balance.availableBalance)}**`);
  }

  const fields = [
    {
      name: "📅 Hạn thanh toán",
      value: cycleMonth ? `**${dueDate}** (\`${cycleMonth}\`)` : `**${dueDate}**`,
      inline: true,
    },
    {
      name: "💸 Tổng Batch cần trả",
      value: `**${fmtVnd(totalAmount)}**`,
      inline: true,
    },
    {
      name: "📌 Trạng thái",
      value: formatStatusBadge(cycle?.status, exactShortfall, totalAmount),
      inline: true,
    },
    {
      name: `🏦 Bank nguồn (${balance.accountName})`,
      value: balanceParts.join(" • "),
      inline: false,
    },
  ];

  if (exactShortfall > 0) {
    const shortfallLines = [`Thiếu thực tế: **${fmtVnd(exactShortfall)}**`];
    if (roundedShortfall > 0) {
      shortfallLines.push(`Gợi ý nạp làm tròn: **${fmtVnd(roundedShortfall)}**`);
    }
    if (balance.availableBalance >= totalAmount && balance.yieldBalance > 0) {
      shortfallLines.push("💡 Tổng cả Hũ đã đủ — nhớ rút từ Hũ về TK chính trước giờ Auto-Pay.");
    }
    fields.push({
      name: "⚠️ Cần bổ sung",
      value: shortfallLines.join("\n"),
      inline: false,
    });
  }

  if (Array.isArray(cycle?.cards) && cycle.cards.length) {
    const cardLines = cycle.cards.slice(0, 10).map((card) => {
      const amt = card?.has_statement ? Number(card.statement_amount || 0) : Number(card?.utilized_debt_db || 0);
      const suffix = !card?.has_statement && amt > 0 ? " _(dư nợ DB)_" : "";
      return `• **${card?.card_name || "Thẻ"}**: **${fmtVnd(amt)}**${suffix}`;
    });
    fields.push({
      name: `💳 Thẻ trong cụm (${cycle.cards.length})`,
      value: truncateText(cardLines.join("\n"), 1024),
      inline: false,
    });
  }

  if (sheetUrl) {
    fields.push({
      name: "📊 Batch Sheet",
      value: `[📊 Mở Batch Sheet](${sheetUrl})`,
      inline: false,
    });
  }

  const author = {
    name: truncateText(`Finance OS Auto-Pay • ${balance.accountName}`, 256),
  };
  if (logoUrl) {
    author.icon_url = logoUrl;
  }

  const embed = {
    author,
    title,
    color,
    fields: fields.slice(0, 25).map((f) => ({
      name: truncateText(f.name || "-", 256),
      value: truncateText(f.value || "-", 1024),
      inline: Boolean(f.inline),
    })),
    footer: {
      text: truncateText(
        `Live DB • #autopay-alerts${stageLabel ? ` • ${stageLabel}` : ""}`,
        2048,
      ),
    },
    timestamp: new Date().toISOString(),
  };

  if (sheetUrl) {
    embed.url = sheetUrl;
  }

  return embed;
}

export async function sendDiscordAutopayAlert(env, discordClient, embed, { channelId = "", components = null, config = null } = {}) {
  const targetChannelId = String(channelId || (typeof config?.discordChannelAlertsId === "function" ? config.discordChannelAlertsId(env) : "") || "").trim();
  const botToken = String(typeof config?.discordBotToken === "function" ? config.discordBotToken(env) : "").trim();

  if (!targetChannelId) {
    return { status: "skipped", reason: "DISCORD_CHANNEL_ALERTS_ID missing" };
  }
  if (!botToken) {
    return { status: "skipped", reason: "DISCORD_BOT_TOKEN missing" };
  }
  if (!embed || typeof embed !== "object") {
    return { status: "skipped", reason: "embed missing" };
  }

  const client = discordClient && typeof discordClient.sendChannelMessage === "function"
    ? discordClient
    : createDiscordClient({ config });

  const payload = { embeds: [embed] };
  if (Array.isArray(components) && components.length) {
    payload.components = components;
  }

  try {
    const res = await client.sendChannelMessage(env, targetChannelId, payload);
    return {
      status: "sent",
      channel_id: targetChannelId,
      message_id: res?.id || null,
    };
  } catch (err) {
    return {
      status: "failed",
      channel_id: targetChannelId,
      error: err?.publicMessage || err?.message || "Discord autopay alert failed",
    };
  }
}
