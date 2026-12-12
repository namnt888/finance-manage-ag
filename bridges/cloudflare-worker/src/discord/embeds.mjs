/**
 * Purpose: Build Vietnamese Discord Embeds for balances, debts, Auto-Pay, single/batch transaction drafts, receipts and local task notifications.
 * Owns: Embed formatting, VND formatting, truncation and Vision latency footers.
 * Dependencies: None (pure builders).
 * Invariants: Never computes live balances mentally; never logs tokens or secrets.
 */

export const DISCORD_COLORS = Object.freeze({
  info: 0x3b82f6,
  success: 0x22c55e,
  warning: 0xf59e0b,
  danger: 0xef4444,
  neutral: 0x64748b,
});

export function fmtVnd(amount) {
  const rounded = Math.round(Number(amount || 0));
  const sign = rounded < 0 ? "-" : "";
  const formatted = Math.abs(rounded).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${formatted} ₫`;
}

export function truncateText(text, maxLen = 4000) {
  const str = String(text ?? "");
  if (str.length <= maxLen) return str;
  return `${str.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function buildEmbed({ title, description, color = DISCORD_COLORS.info, fields, footer, timestamp, thumbnail } = {}) {
  const embed = { color };
  if (title) embed.title = truncateText(title, 256);
  if (description) embed.description = truncateText(description, 4096);
  if (Array.isArray(fields) && fields.length) {
    embed.fields = fields.slice(0, 25).map((field) => ({
      name: truncateText(field.name || "-", 256),
      value: truncateText(field.value || "-", 1024),
      inline: Boolean(field.inline),
    }));
  }
  if (thumbnail) {
    embed.thumbnail = typeof thumbnail === "string" ? { url: thumbnail } : thumbnail;
  }
  if (footer) {
    embed.footer = typeof footer === "string" ? { text: truncateText(footer, 2048) } : footer;
  }
  if (timestamp) {
    embed.timestamp = timestamp === true ? new Date().toISOString() : String(timestamp);
  }
  return embed;
}

export function buildBalanceEmbed(rows = [], { query = "", elapsedMs = null } = {}) {
  if (!rows.length) {
    return buildEmbed({
      title: "💳 Số dư tài khoản",
      description: query
        ? `Không tìm thấy tài khoản khớp \`${query}\` trên Live DB.`
        : "Không có tài khoản hoạt động nào trên Live DB.",
      color: DISCORD_COLORS.warning,
    });
  }

  const banks = rows.filter((row) => row.type !== "credit_card");
  const cards = rows.filter((row) => row.type === "credit_card");
  const fields = [];

  if (banks.length) {
    const lines = banks.map((row) => {
      const yieldPart = row.yield_balance != null ? ` | Hũ: **${fmtVnd(row.yield_balance)}**` : "";
      return `• **${row.account_name}**: Riêng **${fmtVnd(row.own_balance)}**${yieldPart} | Tổng **${fmtVnd(row.available_balance)}**`;
    });
    fields.push({ name: "🏦 Tài khoản ngân hàng / Hũ", value: lines.join("\n"), inline: false });
  }

  if (cards.length) {
    const lines = cards.map((row) => {
      const cbPart = row.remaining_cb_cap != null ? ` | CB còn: **${fmtVnd(row.remaining_cb_cap)}**` : "";
      return `• **${row.account_name}**: KD **${fmtVnd(row.available_balance)}** | Nợ **${fmtVnd(row.utilized_debt)}** | HM ${fmtVnd(row.effective_credit_limit)}${cbPart}`;
    });
    fields.push({ name: "💳 Thẻ tín dụng", value: lines.join("\n"), inline: false });
  }

  const footerParts = ["Live DB • Fast-Path (0 token)"];
  if (Number.isFinite(elapsedMs)) footerParts.push(`${Math.max(0, Math.round(elapsedMs))}ms`);
  return buildEmbed({
    title: query ? `💰 Số dư: ${query}` : "💰 Tổng quan số dư Live DB",
    color: DISCORD_COLORS.info,
    fields,
    footer: footerParts.join(" • "),
    timestamp: true,
  });
}

export function buildDebtsEmbed(rows = [], { person = "", elapsedMs = null } = {}) {
  if (!rows.length) {
    return buildEmbed({
      title: "📒 Công nợ đang mở",
      description: person
        ? `Không có công nợ đang mở cho \`${person}\`.`
        : "Hiện không có công nợ nào đang mở.",
      color: DISCORD_COLORS.success,
    });
  }

  const fields = rows.slice(0, 12).map((row) => ({
    name: `${row.person_name} (${row.debt_cycle_tag || "-"})`,
    value: [
      `Gốc: **${fmtVnd(row.total_original)}** | CB Share: **${fmtVnd(row.total_cashback)}**`,
      `Final: **${fmtVnd(row.total_final_price)}** | Đã trả: **${fmtVnd(row.total_repaid)}**`,
      `Còn lại: **${fmtVnd(row.net_debt)}**`,
    ].join("\n"),
    inline: false,
  }));

  const footerParts = ["Live DB • v_person_cycle_debt"];
  if (Number.isFinite(elapsedMs)) footerParts.push(`${Math.max(0, Math.round(elapsedMs))}ms`);
  return buildEmbed({
    title: person ? `📒 Công nợ: ${person}` : "📒 Công nợ đang mở",
    color: DISCORD_COLORS.warning,
    fields,
    footer: footerParts.join(" • "),
    timestamp: true,
  });
}

export function buildAutopayEmbed(overviewText, { cycleMonth = "", elapsedMs = null } = {}) {
  const footerParts = ["Live DB • Auto-Pay"];
  if (Number.isFinite(elapsedMs)) footerParts.push(`${Math.max(0, Math.round(elapsedMs))}ms`);
  return buildEmbed({
    title: cycleMonth ? `🗓️ Auto-Pay kỳ ${cycleMonth}` : "🗓️ Tổng quan Auto-Pay thẻ tín dụng",
    description: truncateText(overviewText || "Chưa có dữ liệu Auto-Pay.", 4000),
    color: DISCORD_COLORS.info,
    footer: footerParts.join(" • "),
    timestamp: true,
  });
}

function formatVisionFooter(vision, approvalId = "") {
  const footerParts = [];
  const latencyMs = Number(vision?.latencyMs);
  if (vision?.provider && Number.isFinite(latencyMs)) {
    footerParts.push(`${vision.provider} · ${(latencyMs / 1000).toFixed(1)}s`);
  } else if (Number.isFinite(latencyMs)) {
    footerParts.push(`vision · ${(latencyMs / 1000).toFixed(1)}s`);
  } else if (vision?.provider) {
    footerParts.push(String(vision.provider));
  }
  if (approvalId) {
    footerParts.push(`Approval ID: ${approvalId}`);
  } else if (!footerParts.length) {
    footerParts.push("Chưa ghi Live DB");
  }
  return footerParts.join(" • ");
}

function extractShortTime(occurredAt) {
  const raw = String(occurredAt || "").trim();
  if (!raw) return "";
  const hmOnly = raw.match(/^(\d{1,2}:\d{2})(?::\d{2})?$/);
  if (hmOnly) return hmOnly[1].padStart(5, "0");
  const isoTime = raw.match(/T(\d{2}:\d{2})/);
  if (isoTime) return isoTime[1];
  const spaceTime = raw.match(/\b(\d{2}:\d{2})\b/);
  return spaceTime ? spaceTime[1] : "";
}

export function buildTxnDraftEmbed({
  draft = {},
  preview = null,
  approvalId = "",
  vision = null,
  warning = null,
  imageUrl = "",
  userPrompt = "",
} = {}) {
  const tx = preview?.transaction || draft;
  const cbPercent = Number(tx.cashback_share_percent ?? draft.cashback_share_percent ?? 0);
  const fields = [
    { name: "Số tiền", value: `**${fmtVnd(tx.amount ?? draft.amount)}**`, inline: true },
    { name: "Loại", value: `\`${tx.type || draft.type || "expense"}\``, inline: true },
    { name: "Tài khoản / Thẻ", value: `**${tx.account_name || draft.account_name || "(chưa xác định)"}**`, inline: true },
  ];
  if (tx.target_account_name || draft.target_account_name) {
    fields.push({ name: "TK nhận", value: `**${tx.target_account_name || draft.target_account_name}**`, inline: true });
  }
  if (tx.category_name || draft.category_name) {
    fields.push({ name: "Danh mục", value: `\`${tx.category_name || draft.category_name}\``, inline: true });
  }
  if (tx.person_name || draft.person_name) {
    fields.push({ name: "Người", value: `**${tx.person_name || draft.person_name}**`, inline: true });
  }
  if (Number.isFinite(cbPercent) && cbPercent > 0) {
    fields.push({ name: "CB Share", value: `**${cbPercent}%**`, inline: true });
  }
  fields.push({ name: "Ghi chú", value: String(tx.notes || draft.notes || "-"), inline: false });
  if (warning) {
    fields.push({ name: "⚠️ Cảnh báo", value: String(warning), inline: false });
  }

  const promptLine = String(userPrompt || "").trim() ? `💬 Prompt: ${String(userPrompt).trim()}\n` : "";
  const statusLine = approvalId
    ? "Kiểm tra thông tin bên dưới và bấm **Xác nhận ghi sổ** trong vòng 5 phút."
    : "Bản nháp chỉ xem trước — cần tài khoản hợp lệ trước khi ghi sổ.";

  return buildEmbed({
    title: "🧾 Xem trước giao dịch (chưa ghi sổ)",
    description: `${promptLine}${statusLine}`,
    color: DISCORD_COLORS.warning,
    fields,
    thumbnail: imageUrl ? { url: imageUrl } : undefined,
    footer: formatVisionFooter(vision, approvalId),
    timestamp: true,
  });
}

export function buildBatchDraftEmbed({
  items = [],
  approvalId = "",
  vision = null,
  warning = null,
  imageUrl = "",
  userPrompt = "",
} = {}) {
  const list = Array.isArray(items) ? items : [];
  const totalAmount = list.reduce((sum, item) => sum + Number(item?.amount || 0), 0);
  const first = list[0] || {};
  const accountName = first.account_name || "(chưa xác định)";
  const categoryName = first.category_name || "";
  const personName = first.person_name || "";
  const cbPercent = Number(first.cashback_share_percent ?? 0);

  const lines = list.map((item, idx) => {
    const timeStr = extractShortTime(item.occurred_at);
    const timePart = timeStr ? `\`${timeStr}\` ` : "";
    const notePart = truncateText(String(item.notes || item.shop_source || "Giao dịch").trim(), 48);
    const itemCb = Number(item.cashback_share_percent ?? 0);
    const cbPart = Number.isFinite(itemCb) && itemCb > 0 ? ` • back ${itemCb}%` : "";
    return `${idx + 1}. ${timePart}**${notePart}** — **${fmtVnd(item.amount)}**${cbPart}`;
  });

  const fields = [
    { name: "Tài khoản / Thẻ", value: `**${accountName}**`, inline: true },
    { name: "Tổng cộng", value: `**${fmtVnd(totalAmount)}** (${list.length} đơn)`, inline: true },
  ];
  if (categoryName) {
    fields.push({ name: "Danh mục", value: `\`${categoryName}\``, inline: true });
  }
  if (personName) {
    fields.push({ name: "Người", value: `**${personName}**`, inline: true });
  }
  if (Number.isFinite(cbPercent) && cbPercent > 0) {
    fields.push({ name: "CB Share", value: `**${cbPercent}%**`, inline: true });
  }
  fields.push({
    name: `📋 Danh sách giao dịch (${list.length} đơn)`,
    value: truncateText(lines.join("\n") || "-", 1024),
    inline: false,
  });
  if (warning) {
    fields.push({ name: "⚠️ Cảnh báo", value: String(warning), inline: false });
  }

  const promptLine = String(userPrompt || "").trim() ? `💬 Prompt: ${String(userPrompt).trim()}\n` : "";
  const statusLine = approvalId && accountName !== "(chưa xác định)" && accountName !== "(chưa khớp Live DB)"
    ? `Kiểm tra danh sách bên dưới và bấm **Xác nhận lưu ${list.length} đơn** trong vòng 5 phút.`
    : "Chọn **Tài khoản / Thẻ** bên dưới để kích hoạt nút xác nhận lưu.";

  return buildEmbed({
    title: `🧾 Xem trước ${list.length} giao dịch (chưa ghi sổ)`,
    description: `${promptLine}${statusLine}`,
    color: DISCORD_COLORS.warning,
    fields,
    thumbnail: imageUrl ? { url: imageUrl } : undefined,
    footer: formatVisionFooter(vision, approvalId),
    timestamp: true,
  });
}

export function buildTxnReceiptEmbed(result = {}) {
  const fields = [
    { name: "UUID", value: `\`${result.id || "-"}\``, inline: false },
    { name: "Số tiền", value: `**${fmtVnd(result.amount)}**`, inline: true },
    { name: "Loại", value: `\`${result.type || "-"}\``, inline: true },
    { name: "Tài khoản / Thẻ", value: `**${result.executed_account || result.account_name || "-"}**`, inline: true },
  ];
  if (result.category_name) {
    fields.push({ name: "Danh mục", value: `\`${result.category_name}\``, inline: true });
  }
  if (result.persisted_cycle_tag) {
    fields.push({ name: "Kỳ", value: `\`${result.persisted_cycle_tag}\``, inline: true });
  }
  const ua = result.updated_account;
  if (ua) {
    const balanceLine = ua.type === "credit_card"
      ? `KD **${fmtVnd(ua.available_balance)}** | Nợ **${fmtVnd(ua.utilized_debt)}** | HM ${fmtVnd(ua.effective_credit_limit)}`
      : `Riêng **${fmtVnd(ua.own_balance)}**${ua.yield_balance != null ? ` | Hũ **${fmtVnd(ua.yield_balance)}**` : ""} | Tổng **${fmtVnd(ua.available_balance)}**`;
    fields.push({ name: `Số dư sau ghi (${ua.account_name || "-"})`, value: balanceLine, inline: false });
  }

  return buildEmbed({
    title: "✅ Đã ghi giao dịch vào Live DB",
    color: DISCORD_COLORS.success,
    fields,
    timestamp: true,
  });
}

export function buildBatchReceiptEmbed(result = {}) {
  const results = Array.isArray(result?.results) ? result.results : [];
  const totalCount = Number(result?.count ?? results.length);
  const insertedCount = Number(result?.inserted_count ?? results.filter((r) => r?.transaction?.inserted !== false).length);
  const totalAmount = results.reduce((sum, r) => sum + Number(r?.transaction?.amount || 0), 0);

  const lines = results.map((entry, idx) => {
    const tx = entry?.transaction || {};
    const statusTag = tx.duplicate_skipped ? " (trùng - bỏ qua)" : "";
    const notePart = truncateText(String(tx.notes || tx.shop_source || "Giao dịch").trim(), 40);
    return `${idx + 1}. \`${tx.id || "-"}\` • **${fmtVnd(tx.amount)}** • ${notePart}${statusTag}`;
  });

  const fields = [
    { name: "Tổng đã lưu", value: `**${insertedCount}/${totalCount} đơn** • **${fmtVnd(totalAmount)}**`, inline: false },
    { name: "Chi tiết UUID", value: truncateText(lines.join("\n") || "-", 1024), inline: false },
  ];

  const updatedAccounts = Array.isArray(result?.updated_accounts) ? result.updated_accounts : [];
  for (const ua of updatedAccounts.slice(0, 3)) {
    const balanceLine = ua.type === "credit_card"
      ? `KD **${fmtVnd(ua.available_balance)}** | Nợ **${fmtVnd(ua.utilized_debt)}** | HM ${fmtVnd(ua.effective_credit_limit)}`
      : `Riêng **${fmtVnd(ua.own_balance)}**${ua.yield_balance != null ? ` | Hũ **${fmtVnd(ua.yield_balance)}**` : ""} | Tổng **${fmtVnd(ua.available_balance)}**`;
    fields.push({ name: `Số dư sau ghi (${ua.account_name || "-"})`, value: balanceLine, inline: false });
  }

  return buildEmbed({
    title: `✅ Đã ghi ${insertedCount}/${totalCount} giao dịch vào Live DB`,
    color: DISCORD_COLORS.success,
    fields,
    timestamp: true,
  });
}

export function buildLocalTaskWebhookPayload({
  agent = "Local Agent",
  title = "Task Completed",
  status = "success",
  summary = "",
  commit = "",
  uuid = "",
  durationMs = null,
  url = "",
} = {}) {
  const normalized = String(status || "success").toLowerCase();
  const isError = ["error", "failed", "failure"].includes(normalized);
  const isWarning = ["warning", "partial", "skipped"].includes(normalized);
  const color = isError ? DISCORD_COLORS.danger : (isWarning ? DISCORD_COLORS.warning : DISCORD_COLORS.success);
  const icon = isError ? "❌" : (isWarning ? "⚠️" : "✅");

  const fields = [
    { name: "Agent", value: `\`${agent}\``, inline: true },
    { name: "Trạng thái", value: `${icon} \`${normalized}\``, inline: true },
  ];
  if (Number.isFinite(durationMs)) {
    fields.push({ name: "Thời gian", value: `${(durationMs / 1000).toFixed(1)}s`, inline: true });
  }
  if (commit) fields.push({ name: "Commit / Branch", value: `\`${commit}\``, inline: true });
  if (uuid) fields.push({ name: "UUID", value: `\`${uuid}\``, inline: true });
  if (url) fields.push({ name: "Link", value: url, inline: false });

  return {
    username: "Finance OS Local Notifier",
    embeds: [
      buildEmbed({
        title: `${icon} [${agent}] ${title}`,
        description: summary ? truncateText(summary, 2000) : undefined,
        color,
        fields,
        timestamp: true,
      }),
    ],
  };
}
