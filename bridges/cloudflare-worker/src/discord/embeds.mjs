/**
 * Purpose: Build Vietnamese Discord Embeds for balances, debts, Auto-Pay, single/batch transaction drafts, receipts and local task notifications.
 * Owns: Embed formatting, VND formatting, truncation and Vision latency footers.
 * Dependencies: Pure Vietnamese text folding from core/text.mjs.
 * Invariants: Never computes live balances mentally; never logs tokens or secrets.
 */
import { foldVietnameseText } from "../core/text.mjs";
import { formatSmartShareAdviceField } from "../finance/smart_share.mjs";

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

export function formatShopWithIcon(shopName) {
  const raw = String(shopName || "").trim();
  if (!raw) return "";
  const folded = foldVietnameseText(raw);
  if (folded === "shopee" || folded.startsWith("shopee ")) return `🧡 ${raw}`;
  if (folded === "tiktok" || folded.startsWith("tiktok ")) return `🎵 ${raw}`;
  if (folded === "lazada" || folded.startsWith("lazada ")) return `💙 ${raw}`;
  if (folded === "tiki" || folded.startsWith("tiki ")) return `🛒 ${raw}`;
  if (folded === "grab" || folded.startsWith("grab ")) return `💚 ${raw}`;
  if (folded === "be" || folded.startsWith("be ")) return `💛 ${raw}`;
  if (folded === "xanh sm" || folded.startsWith("xanh sm ")) return `🩵 ${raw}`;
  return `🛍️ ${raw}`;
}

export function buildProgressBar(current, max, { width = 6 } = {}) {
  const total = Number(max);
  if (!Number.isFinite(total) || total <= 0) return "";
  const cur = Math.max(0, Number(current || 0));
  const ratio = Math.min(1, cur / total);
  const pct = Math.round(ratio * 100);
  const filled = Math.round(ratio * width);
  const empty = Math.max(0, width - filled);
  return `[${"█".repeat(filled)}${"░".repeat(empty)}] ${pct}%`;
}

function extractValidHttpsUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  return /^https:\/\/\S+/i.test(url) ? url : "";
}

function findAccountInfo(accountName, accounts = []) {
  const target = foldVietnameseText(accountName);
  if (!target || !Array.isArray(accounts) || !accounts.length) return null;
  return accounts.find((acc) => acc && foldVietnameseText(acc.name || acc.account_name) === target) || null;
}

function resolveTxnAuthor({ personName = "", people = [], accountName = "", accounts = [] } = {}) {
  const personInfo = findPersonInfo(personName, people);
  const personAvatarUrl = extractValidHttpsUrl(personInfo?.avatar_url || personInfo?.image_url);
  if (personName && personAvatarUrl) {
    return {
      name: formatPersonDisplay(personName, personInfo),
      icon_url: personAvatarUrl,
    };
  }
  const accName = String(accountName || "").trim();
  if (!accName || accName.startsWith("(")) return undefined;
  const accInfo = findAccountInfo(accName, accounts);
  return { name: String(accInfo?.name || accInfo?.account_name || accName).trim() };
}

function resolveAccountThumbnail(accountName, accounts = [], fallbackImageUrl = "") {
  const info = findAccountInfo(accountName, accounts);
  const url = extractValidHttpsUrl(info?.image_url || fallbackImageUrl);
  return url ? { url } : undefined;
}

function resolveBillImage(attachmentUrl = "") {
  const url = extractValidHttpsUrl(attachmentUrl);
  return url ? { url } : undefined;
}

export function buildEmbed({ title, description, color = DISCORD_COLORS.info, fields, footer, timestamp, thumbnail, image, author } = {}) {
  const embed = { color };
  if (author && author.name) {
    const iconUrl = extractValidHttpsUrl(author.icon_url);
    embed.author = {
      name: truncateText(author.name, 256),
      ...(iconUrl ? { icon_url: iconUrl } : {}),
    };
  }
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
  if (image) {
    embed.image = typeof image === "string" ? { url: image } : image;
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
      const bars = [];
      if (Number(row.max_cashback_cap) > 0) {
        const usedCb = row.est_cashback != null
          ? Number(row.est_cashback)
          : Math.max(0, Number(row.max_cashback_cap) - Number(row.remaining_cb_cap ?? 0));
        const cbBar = buildProgressBar(usedCb, row.max_cashback_cap);
        if (cbBar) bars.push(`CB \`${cbBar}\``);
      }
      if (Number(row.min_spend_required) > 0 && row.spent_amount != null) {
        const minBar = buildProgressBar(row.spent_amount, row.min_spend_required);
        if (minBar) bars.push(`Min \`${minBar}\``);
      }
      const barPart = bars.length ? ` • ${bars.join(" · ")}` : "";
      return `• **${row.account_name}**: KD **${fmtVnd(row.available_balance)}** | Nợ **${fmtVnd(row.utilized_debt)}** | HM ${fmtVnd(row.effective_credit_limit)}${cbPart}${barPart}`;
    });
    fields.push({ name: "💳 Thẻ tín dụng", value: lines.join("\n"), inline: false });
  }

  const singleRow = rows.length === 1 ? rows[0] : null;
  const singleCardImageUrl = extractValidHttpsUrl(singleRow?.image_url);
  const author = singleRow ? { name: singleRow.account_name } : undefined;
  const thumbnail = singleCardImageUrl ? { url: singleCardImageUrl } : undefined;

  const footerParts = ["Live DB • Fast-Path (0 token)"];
  if (Number.isFinite(elapsedMs)) footerParts.push(`${Math.max(0, Math.round(elapsedMs))}ms`);
  return buildEmbed({
    title: query ? `💰 Số dư: ${query}` : "💰 Tổng quan số dư Live DB",
    color: DISCORD_COLORS.info,
    author,
    thumbnail,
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

  const fields = rows.slice(0, 12).map((row) => {
    const repayBar = Number(row.total_final_price) > 0
      ? buildProgressBar(row.total_repaid, row.total_final_price)
      : "";
    return {
      name: `${row.person_name} (${row.debt_cycle_tag || "-"})`,
      value: [
        `Gốc: **${fmtVnd(row.total_original)}** | CB Share: **${fmtVnd(row.total_cashback)}**`,
        `Final: **${fmtVnd(row.total_final_price)}** | Đã trả: **${fmtVnd(row.total_repaid)}**`,
        `Còn lại: **${fmtVnd(row.net_debt)}**${repayBar ? ` • Trả \`${repayBar}\`` : ""}`,
      ].join("\n"),
      inline: false,
    };
  });

  const uniquePeople = new Set(rows.map((r) => String(r.person_name || "").trim()).filter(Boolean));
  const singleAvatar = uniquePeople.size === 1
    ? extractValidHttpsUrl(rows[0]?.avatar_url || rows[0]?.image_url)
    : "";
  const author = singleAvatar ? { name: rows[0].person_name, icon_url: singleAvatar } : undefined;
  const thumbnail = singleAvatar ? { url: singleAvatar } : undefined;

  const footerParts = ["Live DB • v_person_cycle_debt"];
  if (Number.isFinite(elapsedMs)) footerParts.push(`${Math.max(0, Math.round(elapsedMs))}ms`);
  return buildEmbed({
    title: person ? `📒 Công nợ: ${person}` : "📒 Công nợ đang mở",
    color: DISCORD_COLORS.warning,
    author,
    thumbnail,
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

function extractValidSheetUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!/^https:\/\//i.test(url)) return "";
  if (/^https:\/\/script\.google\.com\//i.test(url)) return "";
  return url;
}

function findPersonInfo(personName, people = []) {
  const target = foldVietnameseText(personName);
  if (!target || !Array.isArray(people) || !people.length) return null;
  return people.find((p) => {
    if (!p) return false;
    return foldVietnameseText(p.name) === target || (p.label && foldVietnameseText(p.label) === target);
  }) || null;
}

function formatPersonDisplay(personName, personInfo) {
  const name = String(personInfo?.name || personName || "").trim();
  const label = String(personInfo?.label || "").trim();
  if (label && name && label.toLowerCase() !== name.toLowerCase()) {
    return `${label} (${name})`;
  }
  return label || name || "-";
}

function computeFinalPrice(amount, cbPercent, explicitFinalPrice = null, cbFixed = 0) {
  if (explicitFinalPrice != null && Number.isFinite(Number(explicitFinalPrice))) {
    return Math.round(Number(explicitFinalPrice));
  }
  const base = Number(amount || 0);
  const fixed = Number(cbFixed || 0);
  if (Number.isFinite(base) && Number.isFinite(fixed) && fixed > 0) {
    return Math.max(0, Math.round(base - fixed));
  }
  const pct = Number(cbPercent || 0);
  if (Number.isFinite(base) && Number.isFinite(pct) && pct > 0) {
    return Math.round(base * (1 - pct / 100));
  }
  return Math.round(Number.isFinite(base) ? base : 0);
}

function buildDraftPersonFieldValue({ personName, cbPercent, cbFixed = 0, finalPrice, isSyncSheet = true, people = [] }) {
  const info = findPersonInfo(personName, people);
  const display = formatPersonDisplay(personName, info);
  const sheetUrl = extractValidSheetUrl(info?.sheet_url);
  const parts = [`**${display}**`];
  if (Number.isFinite(cbFixed) && cbFixed > 0) {
    parts.push(`Back cố định **${fmtVnd(cbFixed)}**`);
  } else if (Number.isFinite(cbPercent) && cbPercent > 0) {
    parts.push(`Back **${cbPercent}%**`);
  }
  if (Number.isFinite(finalPrice) && finalPrice > 0) {
    parts.push(`Final: **${fmtVnd(finalPrice)}**`);
  }
  if (isSyncSheet === false) {
    parts.push("Sync Sheet: Tắt");
  } else if (sheetUrl) {
    parts.push(`Sync Sheet: [📊 Mở Sheet](${sheetUrl})`);
  } else {
    parts.push("Sync Sheet: Bật");
  }
  return parts.join(" • ");
}

function formatSheetSyncValue(syncObj, sheetUrl, isSyncEnabled = true) {
  const status = String(syncObj?.status || "").trim().toLowerCase();
  let statusText;
  if (status === "ok") statusText = "✅ ok";
  else if (status === "queued") statusText = "⏳ queued";
  else if (status === "skipped_duplicate") statusText = "⏭️ skipped_duplicate";
  else if (status === "skipped") statusText = "⏭️ skipped";
  else if (status === "error") statusText = `⚠️ error${syncObj?.error ? ` (${truncateText(syncObj.error, 60)})` : ""}`;
  else if (isSyncEnabled === false) statusText = "Tắt";
  else statusText = "⏳ queued";

  return sheetUrl ? `${statusText} • [📊 Mở Google Sheet](${sheetUrl})` : statusText;
}

export function buildTxnDraftEmbed({
  draft = {},
  preview = null,
  approvalId = "",
  vision = null,
  warning = null,
  imageUrl = "",
  userPrompt = "",
  people = [],
  accounts = [],
  smartShareAdvice = null,
  volunteerConfirmed = false,
} = {}) {
  const tx = preview?.transaction || draft;
  const amount = Number(tx.amount ?? draft.amount ?? 0);
  const cbPercent = Number(tx.cashback_share_percent ?? draft.cashback_share_percent ?? 0);
  const cbFixed = Number(tx.cashback_share_fixed ?? draft.cashback_share_fixed ?? 0);
  const personName = String(tx.person_name || draft.person_name || "").trim();
  const accountName = String(tx.account_name || draft.account_name || "").trim();
  const shopSource = String(tx.shop_source || draft.shop_source || "").trim();
  const finalPrice = computeFinalPrice(amount, cbPercent, tx.final_price ?? draft.final_price, cbFixed);
  const fields = [
    { name: "Số tiền", value: `**${fmtVnd(amount)}**`, inline: true },
    { name: "Loại", value: `\`${tx.type || draft.type || "expense"}\``, inline: true },
    { name: "Tài khoản / Thẻ", value: `**${accountName || "(chưa xác định)"}**`, inline: true },
  ];
  if (tx.target_account_name || draft.target_account_name) {
    fields.push({ name: "TK nhận", value: `**${tx.target_account_name || draft.target_account_name}**`, inline: true });
  }
  if (tx.category_name || draft.category_name) {
    fields.push({ name: "Danh mục", value: `\`${tx.category_name || draft.category_name}\``, inline: true });
  }
  if (shopSource) {
    fields.push({ name: "🛍️ Cửa hàng", value: formatShopWithIcon(shopSource), inline: true });
  }
  if (personName) {
    fields.push({
      name: "👤 Người mượn",
      value: buildDraftPersonFieldValue({
        personName,
        cbPercent,
        cbFixed,
        finalPrice,
        isSyncSheet: (tx.is_sync_sheet ?? draft.is_sync_sheet) !== false,
        people,
      }),
      inline: false,
    });
  } else if (Number.isFinite(cbFixed) && cbFixed > 0) {
    fields.push({ name: "CB Share", value: `**${fmtVnd(cbFixed)}** • Final: **${fmtVnd(finalPrice)}**`, inline: true });
  } else if (Number.isFinite(cbPercent) && cbPercent > 0) {
    fields.push({ name: "CB Share", value: `**${cbPercent}%** • Final: **${fmtVnd(finalPrice)}**`, inline: true });
  }
  fields.push({ name: "Ghi chú", value: String(tx.notes || draft.notes || "-"), inline: false });
  if (smartShareAdvice) {
    fields.push(formatSmartShareAdviceField(smartShareAdvice, { volunteerConfirmed }));
  }
  if (warning) {
    fields.push({ name: "⚠️ Cảnh báo", value: String(warning), inline: false });
  }

  const promptLine = String(userPrompt || "").trim() ? `💬 Prompt: ${String(userPrompt).trim()}\n` : "";
  const statusLine = approvalId
    ? "Kiểm tra thông tin bên dưới và bấm **Xác nhận ghi sổ** trong vòng 5 phút."
    : "Bản nháp chỉ xem trước — cần tài khoản hợp lệ trước khi ghi sổ.";

  const author = resolveTxnAuthor({ personName, people, accountName, accounts });
  const thumbnail = resolveAccountThumbnail(accountName, accounts);
  const image = resolveBillImage(imageUrl);

  return buildEmbed({
    title: "🧾 Xem trước giao dịch (chưa ghi sổ)",
    description: `${promptLine}${statusLine}`,
    color: smartShareAdvice?.severity === "loss" ? DISCORD_COLORS.danger : DISCORD_COLORS.warning,
    author,
    fields,
    thumbnail,
    image,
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
  people = [],
  accounts = [],
  smartShareAdvice = null,
  volunteerConfirmed = false,
} = {}) {
  const list = Array.isArray(items) ? items : [];
  const totalAmount = list.reduce((sum, item) => sum + Number(item?.amount || 0), 0);
  const first = list[0] || {};
  const accountName = first.account_name || "(chưa xác định)";
  const categoryName = first.category_name || "";
  const shopSource = String(first.shop_source || list.find((it) => it?.shop_source)?.shop_source || "").trim();
  const personName = String(first.person_name || list.find((it) => it?.person_name)?.person_name || "").trim();
  const cbFixed = list.reduce((sum, item) => sum + Number(item?.cashback_share_fixed || 0), 0);
  const cbPercent = cbFixed > 0
    ? 0
    : Number(
      first.cashback_share_percent
      ?? list.find((it) => Number(it?.cashback_share_percent) > 0)?.cashback_share_percent
      ?? 0,
    );
  const totalFinalPrice = list.reduce(
    (sum, item) => sum + computeFinalPrice(item?.amount, item?.cashback_share_percent ?? cbPercent, item?.final_price, item?.cashback_share_fixed),
    0,
  );

  const lines = list.map((item, idx) => {
    const timeStr = extractShortTime(item.occurred_at);
    const timePart = timeStr ? `\`${timeStr}\` ` : "";
    const notePart = truncateText(String(item.notes || item.shop_source || "Giao dịch").trim(), 48);
    const itemFixed = Number(item.cashback_share_fixed ?? 0);
    const itemCb = Number(item.cashback_share_percent ?? 0);
    const cbPart = Number.isFinite(itemFixed) && itemFixed > 0
      ? ` • back ${fmtVnd(itemFixed)}`
      : (Number.isFinite(itemCb) && itemCb > 0 ? ` • back ${itemCb}%` : "");
    return `${idx + 1}. ${timePart}**${notePart}** — **${fmtVnd(item.amount)}**${cbPart}`;
  });

  const fields = [
    { name: "Tài khoản / Thẻ", value: `**${accountName}**`, inline: true },
    { name: "Tổng cộng", value: `**${fmtVnd(totalAmount)}** (${list.length} đơn)`, inline: true },
  ];
  if (categoryName) {
    fields.push({ name: "Danh mục", value: `\`${categoryName}\``, inline: true });
  }
  if (shopSource) {
    fields.push({ name: "🛍️ Cửa hàng", value: formatShopWithIcon(shopSource), inline: true });
  }
  if (personName) {
    fields.push({
      name: "👤 Người mượn",
      value: buildDraftPersonFieldValue({
        personName,
        cbPercent,
        cbFixed,
        finalPrice: totalFinalPrice,
        isSyncSheet: first.is_sync_sheet !== false,
        people,
      }),
      inline: false,
    });
  } else if (Number.isFinite(cbFixed) && cbFixed > 0) {
    fields.push({ name: "CB Share", value: `**${fmtVnd(cbFixed)}** • Final: **${fmtVnd(totalFinalPrice)}**`, inline: true });
  } else if (Number.isFinite(cbPercent) && cbPercent > 0) {
    fields.push({ name: "CB Share", value: `**${cbPercent}%** • Final: **${fmtVnd(totalFinalPrice)}**`, inline: true });
  }
  fields.push({
    name: `📋 Danh sách giao dịch (${list.length} đơn)`,
    value: truncateText(lines.join("\n") || "-", 1024),
    inline: false,
  });
  if (smartShareAdvice) {
    fields.push(formatSmartShareAdviceField(smartShareAdvice, { volunteerConfirmed }));
  }
  if (warning) {
    fields.push({ name: "⚠️ Cảnh báo", value: String(warning), inline: false });
  }

  const promptLine = String(userPrompt || "").trim() ? `💬 Prompt: ${String(userPrompt).trim()}\n` : "";
  const statusLine = approvalId && accountName !== "(chưa xác định)" && accountName !== "(chưa khớp Live DB)"
    ? `Kiểm tra danh sách bên dưới và bấm **Xác nhận lưu ${list.length} đơn** trong vòng 5 phút.`
    : "Chọn **Tài khoản / Thẻ** bên dưới để kích hoạt nút xác nhận lưu.";

  const author = resolveTxnAuthor({ personName, people, accountName, accounts });
  const thumbnail = resolveAccountThumbnail(accountName, accounts);
  const image = resolveBillImage(imageUrl);

  return buildEmbed({
    title: `🧾 Xem trước ${list.length} giao dịch (chưa ghi sổ)`,
    description: `${promptLine}${statusLine}`,
    color: smartShareAdvice?.severity === "loss" ? DISCORD_COLORS.danger : DISCORD_COLORS.warning,
    author,
    fields,
    thumbnail,
    image,
    footer: formatVisionFooter(vision, approvalId),
    timestamp: true,
  });
}

export function buildTxnReceiptEmbed(result = {}, { people = [], accounts = [], draft = null, imageUrl = "" } = {}) {
  const amount = Number(result.amount ?? draft?.amount ?? 0);
  const personName = String(result.person_name || draft?.person_name || "").trim();
  const accountName = String(result.executed_account || result.account_name || draft?.account_name || "").trim();
  const cbPercent = Number(result.cashback_share_percent ?? draft?.cashback_share_percent ?? 0);
  const finalPrice = computeFinalPrice(amount, cbPercent, result.final_price);
  const fields = [
    { name: "UUID", value: `\`${result.id || "-"}\``, inline: false },
    { name: "Số tiền", value: `**${fmtVnd(amount)}**`, inline: true },
    { name: "Loại", value: `\`${result.type || "-"}\``, inline: true },
    { name: "Tài khoản / Thẻ", value: `**${accountName || "-"}**`, inline: true },
  ];
  if (result.category_name) {
    fields.push({ name: "Danh mục", value: `\`${result.category_name}\``, inline: true });
  }
  const shopSource = String(result.shop_source || draft?.shop_source || "").trim();
  if (shopSource) {
    fields.push({ name: "🛍️ Cửa hàng", value: formatShopWithIcon(shopSource), inline: true });
  }
  if (result.persisted_cycle_tag) {
    fields.push({ name: "Kỳ", value: `\`${result.persisted_cycle_tag}\``, inline: true });
  }
  if (personName) {
    const info = findPersonInfo(personName, people);
    const display = formatPersonDisplay(personName, info);
    const personParts = [`**${display}**`];
    if (Number.isFinite(cbPercent) && cbPercent > 0) personParts.push(`Back **${cbPercent}%**`);
    personParts.push(`Final: **${fmtVnd(finalPrice)}**`);
    fields.push({ name: "👤 Người mượn", value: personParts.join(" • "), inline: false });

    const sheetUrl = extractValidSheetUrl(result.sheet_sync?.spreadsheet_url || info?.sheet_url);
    fields.push({
      name: "📊 Sync Sheet",
      value: formatSheetSyncValue(result.sheet_sync, sheetUrl, (result.is_sync_sheet ?? draft?.is_sync_sheet) !== false),
      inline: false,
    });
  } else if (Number.isFinite(cbPercent) && cbPercent > 0) {
    fields.push({ name: "CB Share", value: `Back **${cbPercent}%** • Final: **${fmtVnd(finalPrice)}**`, inline: true });
  }
  const ua = result.updated_account;
  if (ua) {
    const balanceLine = ua.type === "credit_card"
      ? `KD **${fmtVnd(ua.available_balance)}** | Nợ **${fmtVnd(ua.utilized_debt)}** | HM ${fmtVnd(ua.effective_credit_limit)}`
      : `Riêng **${fmtVnd(ua.own_balance)}**${ua.yield_balance != null ? ` | Hũ **${fmtVnd(ua.yield_balance)}**` : ""} | Tổng **${fmtVnd(ua.available_balance)}**`;
    fields.push({ name: `Số dư sau ghi (${ua.account_name || "-"})`, value: balanceLine, inline: false });
  }

  const author = resolveTxnAuthor({ personName, people, accountName, accounts });
  const thumbnail = resolveAccountThumbnail(accountName, accounts, result.account_image_url || ua?.image_url);
  const image = resolveBillImage(imageUrl);

  return buildEmbed({
    title: "✅ Đã ghi giao dịch vào Live DB",
    color: DISCORD_COLORS.success,
    author,
    fields,
    thumbnail,
    image,
    timestamp: true,
  });
}

export function buildBatchReceiptEmbed(result = {}, { people = [], accounts = [], items = [], imageUrl = "" } = {}) {
  const results = Array.isArray(result?.results) ? result.results : [];
  const draftItems = Array.isArray(items) ? items : [];
  const totalCount = Number(result?.count ?? results.length);
  const insertedCount = Number(result?.inserted_count ?? results.filter((r) => r?.transaction?.inserted !== false).length);
  const totalAmount = results.reduce((sum, r) => sum + Number(r?.transaction?.amount || 0), 0);

  const firstTx = results[0]?.transaction || {};
  const firstDraft = draftItems[0] || {};
  const accountName = String(
    firstTx.executed_account
    || firstTx.account_name
    || firstDraft.account_name
    || result?.updated_accounts?.[0]?.account_name
    || "",
  ).trim();
  const personName = String(
    firstTx.person_name
    || results.find((r) => r?.transaction?.person_name)?.transaction?.person_name
    || firstDraft.person_name
    || draftItems.find((it) => it?.person_name)?.person_name
    || "",
  ).trim();
  const cbPercent = Number(
    firstTx.cashback_share_percent
    ?? firstDraft.cashback_share_percent
    ?? 0,
  );
  const totalFinalPrice = results.reduce((sum, r, idx) => {
    const tx = r?.transaction || {};
    const dItem = draftItems[idx] || {};
    const itemCb = Number(tx.cashback_share_percent ?? dItem.cashback_share_percent ?? cbPercent ?? 0);
    return sum + computeFinalPrice(tx.amount ?? dItem.amount, itemCb, tx.final_price);
  }, 0);

  const lines = results.map((entry, idx) => {
    const tx = entry?.transaction || {};
    const statusTag = tx.duplicate_skipped ? " (trùng - bỏ qua)" : "";
    const notePart = truncateText(String(tx.notes || tx.shop_source || "Giao dịch").trim(), 40);
    return `${idx + 1}. \`${tx.id || "-"}\` • **${fmtVnd(tx.amount)}** • ${notePart}${statusTag}`;
  });

  const fields = [
    { name: "Tổng đã lưu", value: `**${insertedCount}/${totalCount} đơn** • **${fmtVnd(totalAmount)}**`, inline: false },
  ];
  const shopSource = String(
    firstTx.shop_source
    || results.find((r) => r?.transaction?.shop_source)?.transaction?.shop_source
    || firstDraft.shop_source
    || draftItems.find((it) => it?.shop_source)?.shop_source
    || "",
  ).trim();
  if (shopSource) {
    fields.push({ name: "🛍️ Cửa hàng", value: formatShopWithIcon(shopSource), inline: true });
  }
  fields.push({ name: "Chi tiết UUID", value: truncateText(lines.join("\n") || "-", 1024), inline: false });

  if (personName) {
    const info = findPersonInfo(personName, people);
    const display = formatPersonDisplay(personName, info);
    const personParts = [`**${display}**`];
    if (Number.isFinite(cbPercent) && cbPercent > 0) personParts.push(`Back **${cbPercent}%**`);
    personParts.push(`Final: **${fmtVnd(totalFinalPrice)}**`);
    fields.push({ name: "👤 Người mượn", value: personParts.join(" • "), inline: false });

    const syncList = Array.isArray(result?.sheet_syncs)
      ? result.sheet_syncs
      : (result?.sheet_syncs ? [result.sheet_syncs] : []);
    const matchedSync = syncList.find(
      (s) => s && (!s.person || foldVietnameseText(s.person) === foldVietnameseText(personName)),
    ) || syncList[0] || null;
    const syncObj = matchedSync?.result || matchedSync || null;
    const sheetUrl = extractValidSheetUrl(syncObj?.spreadsheet_url || matchedSync?.spreadsheet_url || info?.sheet_url);
    const isSyncEnabled = (firstTx.is_sync_sheet ?? firstDraft.is_sync_sheet) !== false;
    fields.push({
      name: "📊 Sync Sheet",
      value: formatSheetSyncValue(syncObj, sheetUrl, isSyncEnabled),
      inline: false,
    });
  } else if (Number.isFinite(cbPercent) && cbPercent > 0) {
    fields.push({ name: "CB Share", value: `Back **${cbPercent}%** • Final: **${fmtVnd(totalFinalPrice)}**`, inline: true });
  }

  const updatedAccounts = Array.isArray(result?.updated_accounts) ? result.updated_accounts : [];
  for (const ua of updatedAccounts.slice(0, 3)) {
    const balanceLine = ua.type === "credit_card"
      ? `KD **${fmtVnd(ua.available_balance)}** | Nợ **${fmtVnd(ua.utilized_debt)}** | HM ${fmtVnd(ua.effective_credit_limit)}`
      : `Riêng **${fmtVnd(ua.own_balance)}**${ua.yield_balance != null ? ` | Hũ **${fmtVnd(ua.yield_balance)}**` : ""} | Tổng **${fmtVnd(ua.available_balance)}**`;
    fields.push({ name: `Số dư sau ghi (${ua.account_name || "-"})`, value: balanceLine, inline: false });
  }

  const author = resolveTxnAuthor({ personName, people, accountName, accounts });
  const thumbnail = resolveAccountThumbnail(accountName, accounts, updatedAccounts[0]?.image_url);
  const image = resolveBillImage(imageUrl);

  return buildEmbed({
    title: `✅ Đã ghi ${insertedCount}/${totalCount} giao dịch vào Live DB`,
    color: DISCORD_COLORS.success,
    author,
    fields,
    thumbnail,
    image,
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
