/**
 * Purpose: Provide Discord REST API helpers, slash command schemas and Vietnamese Embed/Button builders.
 * Owns: Channel/webhook/command REST calls, VND formatting and Discord UI payload builders.
 * Dependencies: Injected fetch implementation, config accessors and core error redaction.
 * Invariants: Never logs bot tokens or webhook URLs; formatting never computes live balances mentally.
 */
import { publicErrorMessage } from "../core/errors.mjs";

export const DISCORD_API_BASE = "https://discord.com/api/v10";

export const DISCORD_COLORS = Object.freeze({
  info: 0x3b82f6,
  success: 0x22c55e,
  warning: 0xf59e0b,
  danger: 0xef4444,
  neutral: 0x64748b,
});

export const DISCORD_BUTTON_STYLES = Object.freeze({
  primary: 1,
  secondary: 2,
  success: 3,
  danger: 4,
  link: 5,
});

export const DISCORD_SLASH_COMMANDS = Object.freeze([
  {
    name: "balance",
    description: "Xem số dư tài khoản ngân hàng hoặc thẻ tín dụng từ Live DB",
    options: [
      {
        name: "account",
        description: "Tên tài khoản/thẻ (vd: VIB, VCB, all)",
        type: 3,
        required: false,
      },
    ],
  },
  {
    name: "debts",
    description: "Xem công nợ đang mở theo người và kỳ từ Live DB",
    options: [
      {
        name: "person",
        description: "Lọc theo tên người (bỏ trống để xem tất cả)",
        type: 3,
        required: false,
      },
    ],
  },
  {
    name: "autopay",
    description: "Xem tổng quan kỳ thanh toán Auto-Pay thẻ tín dụng",
    options: [
      {
        name: "cycle",
        description: "Kỳ thanh toán dạng YYYY-MM (vd: 2026-12)",
        type: 3,
        required: false,
      },
      {
        name: "cluster",
        description: "Tên cụm thẻ (vd: VIB, VCB, VPBank)",
        type: 3,
        required: false,
      },
      {
        name: "bank",
        description: "Ngân hàng xuất batch (MBB hoặc VIB)",
        type: 3,
        required: false,
        choices: [
          { name: "MBB", value: "MBB" },
          { name: "VIB", value: "VIB" },
        ],
      },
    ],
  },
  {
    name: "txn",
    description: "Tạo bản nháp giao dịch (nhập tay hoặc đính kèm ảnh bill) để xác nhận ghi sổ",
    options: [
      {
        name: "amount",
        description: "Số tiền giao dịch (VND) — bỏ trống nếu gửi ảnh bill",
        type: 10,
        required: false,
      },
      {
        name: "account",
        description: "Tên tài khoản hoặc thẻ nguồn (vd: Vcb Digi, Vib Max)",
        type: 3,
        required: false,
      },
      {
        name: "note",
        description: "Ghi chú giao dịch hoặc gợi ý thêm cho ảnh bill",
        type: 3,
        required: false,
      },
      {
        name: "image",
        description: "Ảnh chụp bill / thông báo ngân hàng để tự đọc bằng AI Vision",
        type: 11,
        required: false,
      },
      {
        name: "type",
        description: "Loại giao dịch (mặc định: expense)",
        type: 3,
        required: false,
        choices: [
          { name: "Chi tiêu (expense)", value: "expense" },
          { name: "Thu nhập (income)", value: "income" },
          { name: "Chuyển khoản (transfer)", value: "transfer" },
        ],
      },
      {
        name: "category",
        description: "Danh mục giao dịch (vd: Food & Dining)",
        type: 3,
        required: false,
      },
      {
        name: "target_account",
        description: "Tài khoản/thẻ đích (chỉ dùng cho transfer)",
        type: 3,
        required: false,
      },
      {
        name: "person",
        description: "Tên người liên quan công nợ (nếu có)",
        type: 3,
        required: false,
      },
    ],
  },
]);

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

export function buildEmbed({ title, description, color = DISCORD_COLORS.info, fields, footer, timestamp } = {}) {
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
  if (footer) {
    embed.footer = typeof footer === "string" ? { text: truncateText(footer, 2048) } : footer;
  }
  if (timestamp) {
    embed.timestamp = timestamp === true ? new Date().toISOString() : String(timestamp);
  }
  return embed;
}

export function buildButton({ customId, label, style = DISCORD_BUTTON_STYLES.primary, disabled = false, emoji } = {}) {
  const button = {
    type: 2,
    style,
    label: truncateText(label || "Chọn", 80),
    custom_id: truncateText(customId || "", 100),
  };
  if (disabled) button.disabled = true;
  if (emoji) button.emoji = typeof emoji === "string" ? { name: emoji } : emoji;
  return button;
}

export function buildActionRow(components = []) {
  return {
    type: 1,
    components: components.slice(0, 5),
  };
}

export function buildApprovalButtons(approvalId, {
  prefix = "discord_draft",
  confirmLabel = "Xác nhận ghi sổ",
  cancelLabel = "Huỷ",
} = {}) {
  return [
    buildActionRow([
      buildButton({
        customId: `${prefix}_ok:${approvalId}`,
        label: confirmLabel,
        style: DISCORD_BUTTON_STYLES.success,
        emoji: "✅",
      }),
      buildButton({
        customId: `${prefix}_cancel:${approvalId}`,
        label: cancelLabel,
        style: DISCORD_BUTTON_STYLES.danger,
        emoji: "❎",
      }),
    ]),
  ];
}

const POPULAR_ACCOUNT_ORDER = Object.freeze([
  "vpbank",
  "vcb digi",
  "vcb salad",
  "mbb bank",
  "techcombank",
  "vib max",
  "vib online 2in1",
  "vib super card",
  "vib travel elite",
  "vcb visa signature",
  "vpbank diamond world",
  "shinhan",
  "msb",
  "zalo pay",
]);

const CATEGORY_PRIORITY_BY_TYPE = Object.freeze({
  income: [
    "other income",
    "salary",
    "cashback income",
    "refund",
    "repayment",
    "saving",
    "investment",
    "claim bảo hiểm",
    "uncategorized",
  ],
  transfer: [
    "internal transfer",
    "credit pay",
    "withdraw",
    "saving",
    "repayment",
    "uncategorized",
  ],
  expense: [
    "food & dining",
    "food & drinks",
    "online shopping",
    "shopping",
    "supermarket",
    "tiktok shop",
    "bills & utilities",
    "transport",
    "travel",
    "health",
    "entertainment",
    "fashion",
    "education",
    "bank fee",
    "insurance",
    "home repair",
    "rent",
    "gold purchase",
    "investment",
    "foreign spend",
    "uncategorized",
  ],
});

export function buildStringSelect({ customId, placeholder = "Chọn...", options = [], disabled = false } = {}) {
  const seen = new Set();
  const normalized = [];
  for (const opt of Array.isArray(options) ? options : []) {
    const value = truncateText(String(opt?.value ?? "").trim(), 100);
    const label = truncateText(String(opt?.label ?? value).trim(), 100);
    if (!value || !label || seen.has(value)) continue;
    seen.add(value);
    const entry = { label, value };
    if (opt?.description) entry.description = truncateText(String(opt.description), 100);
    if (opt?.default) entry.default = true;
    normalized.push(entry);
    if (normalized.length >= 25) break;
  }
  if (!normalized.length) return null;
  const select = {
    type: 3,
    custom_id: truncateText(customId || "", 100),
    placeholder: truncateText(placeholder, 150),
    min_values: 1,
    max_values: 1,
    options: normalized,
  };
  if (disabled) select.disabled = true;
  return select;
}

export function buildDraftAccountSelect(approvalId, accounts = [], selectedAccountName = "", { prefix = "discord_draft" } = {}) {
  const list = (Array.isArray(accounts) ? accounts : []).filter((acc) => acc && String(acc.name || "").trim());
  if (!list.length) return null;

  const selectedLower = String(selectedAccountName || "").trim().toLowerCase();
  const rankAccount = (acc) => {
    const lower = String(acc.name || "").trim().toLowerCase();
    if (selectedLower && lower === selectedLower) return -1000;
    const popIdx = POPULAR_ACCOUNT_ORDER.indexOf(lower);
    if (popIdx !== -1) return popIdx;
    if (acc.type === "bank") return 100;
    if (acc.type === "credit_card") return 200;
    return 300;
  };

  const sorted = [...list].sort((a, b) => {
    const diff = rankAccount(a) - rankAccount(b);
    return diff !== 0 ? diff : String(a.name || "").localeCompare(String(b.name || ""));
  });

  const options = sorted.slice(0, 25).map((acc) => {
    const name = String(acc.name).trim();
    const isSelected = Boolean(selectedLower && name.toLowerCase() === selectedLower);
    const desc = acc.type === "credit_card"
      ? "Thẻ tín dụng"
      : acc.type === "bank"
        ? "Tài khoản ngân hàng"
        : (acc.type || "Tài khoản");
    return { label: name, value: name, description: desc, default: isSelected };
  });

  return buildStringSelect({
    customId: `${prefix}_acc:${approvalId}`,
    placeholder: selectedAccountName
      ? `🏦 Tài khoản: ${truncateText(selectedAccountName, 60)}`
      : "🏦 Đổi tài khoản / thẻ...",
    options,
  });
}

export function buildDraftCategorySelect(approvalId, categories = [], {
  selectedCategoryName = "",
  type = "expense",
  prefix = "discord_draft",
} = {}) {
  const selectedLower = String(selectedCategoryName || "").trim().toLowerCase();
  const normalizedType = String(type || "expense").trim().toLowerCase();
  const priorityList = CATEGORY_PRIORITY_BY_TYPE[normalizedType] || CATEGORY_PRIORITY_BY_TYPE.expense;

  const list = (Array.isArray(categories) ? categories : [])
    .map((cat) => (typeof cat === "string" ? { name: cat, type: null } : cat))
    .filter((cat) => {
      const name = String(cat?.name || "").trim();
      if (!name) return false;
      const isSelected = Boolean(selectedLower && name.toLowerCase() === selectedLower);
      if (String(cat?.type || "").toLowerCase() === "system" && !isSelected) return false;
      return true;
    });
  if (!list.length) return null;

  const rankCategory = (cat) => {
    const lower = String(cat.name || "").trim().toLowerCase();
    if (selectedLower && lower === selectedLower) return -1000;
    const catType = String(cat.type || "").trim().toLowerCase();
    const prioIdx = priorityList.indexOf(lower);
    if (prioIdx !== -1) return prioIdx;
    if (catType && catType === normalizedType) return 100;
    return 200;
  };

  const sorted = [...list].sort((a, b) => {
    const diff = rankCategory(a) - rankCategory(b);
    return diff !== 0 ? diff : String(a.name || "").localeCompare(String(b.name || ""));
  });

  const options = sorted.slice(0, 25).map((cat) => {
    const name = String(cat.name).trim();
    const isSelected = Boolean(selectedLower && name.toLowerCase() === selectedLower);
    return { label: name, value: name, default: isSelected };
  });

  return buildStringSelect({
    customId: `${prefix}_cat:${approvalId}`,
    placeholder: selectedCategoryName
      ? `🏷️ Danh mục: ${truncateText(selectedCategoryName, 60)}`
      : "🏷️ Đổi danh mục...",
    options,
  });
}

export function buildDraftComponents(approvalId, {
  prefix = "discord_draft",
  accounts = [],
  categories = [],
  selectedAccountName = "",
  selectedCategoryName = "",
  type = "expense",
} = {}) {
  const rows = [...buildApprovalButtons(approvalId, { prefix })];
  const accountSelect = buildDraftAccountSelect(approvalId, accounts, selectedAccountName, { prefix });
  if (accountSelect) rows.push(buildActionRow([accountSelect]));
  const categorySelect = buildDraftCategorySelect(approvalId, categories, { selectedCategoryName, type, prefix });
  if (categorySelect) rows.push(buildActionRow([categorySelect]));
  return rows;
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

export function buildTxnDraftEmbed({ draft = {}, preview = null, approvalId = "", vision = null, warning = null } = {}) {
  const tx = preview?.transaction || draft;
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
  fields.push({ name: "Ghi chú", value: String(tx.notes || draft.notes || "-"), inline: false });
  if (warning) {
    fields.push({ name: "⚠️ Cảnh báo", value: String(warning), inline: false });
  }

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

  return buildEmbed({
    title: "🧾 Xem trước giao dịch (chưa ghi sổ)",
    description: approvalId
      ? "Kiểm tra thông tin bên dưới và bấm **Xác nhận ghi sổ** trong vòng 5 phút."
      : "Bản nháp chỉ xem trước — cần tài khoản hợp lệ trước khi ghi sổ.",
    color: DISCORD_COLORS.warning,
    fields,
    footer: footerParts.join(" • "),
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

export function createDiscordClient({ fetch = globalThis.fetch, config = {}, apiBase = DISCORD_API_BASE } = {}) {
  async function discordRequest(url, { method = "POST", token = null, body = null, env = null } = {}) {
    const headers = {
      "Content-Type": "application/json",
      "User-Agent": "FinanceOS-DiscordBridge/1.0",
    };
    if (token) headers.Authorization = `Bot ${token}`;
    const response = await fetch(url, {
      method,
      headers,
      body: body == null ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text };
      }
    }
    if (!response.ok) {
      const secrets = typeof config?.sensitiveValues === "function" && env ? config.sensitiveValues(env) : [];
      if (token) secrets.push(token);
      const detail = parsed?.message || `HTTP ${response.status}`;
      const err = new Error(`Discord API error (${response.status}): ${detail}`);
      err.status = response.status;
      err.publicMessage = publicErrorMessage(err, secrets);
      throw err;
    }
    return parsed ?? { ok: true, status: response.status };
  }

  async function sendChannelMessage(env, channelId, payload) {
    const token = typeof config?.discordBotToken === "function" ? config.discordBotToken(env) : null;
    if (!token) throw new Error("DISCORD_BOT_TOKEN is not configured");
    if (!channelId) throw new Error("Discord channelId is required");
    const body = typeof payload === "string" ? { content: payload } : payload;
    return discordRequest(`${apiBase}/channels/${encodeURIComponent(String(channelId))}/messages`, {
      method: "POST",
      token,
      body,
      env,
    });
  }

  async function sendWebhookMessage(webhookUrl, payload, { wait = false, env = null } = {}) {
    const target = String(webhookUrl || "").trim();
    if (!/^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/i.test(target)) {
      throw new Error("Invalid Discord webhook URL");
    }
    const separator = target.includes("?") ? "&" : "?";
    const url = wait ? `${target}${separator}wait=true` : target;
    const body = typeof payload === "string" ? { content: payload } : payload;
    return discordRequest(url, { method: "POST", body, env });
  }

  async function registerGuildCommands(env, {
    applicationId,
    guildId,
    botToken,
    commands = DISCORD_SLASH_COMMANDS,
  } = {}) {
    const appId = applicationId || (typeof config?.discordApplicationId === "function" ? config.discordApplicationId(env) : null);
    const gId = guildId || (typeof config?.discordGuildId === "function" ? config.discordGuildId(env) : null);
    const token = botToken || (typeof config?.discordBotToken === "function" ? config.discordBotToken(env) : null);
    if (!appId || !gId || !token) {
      throw new Error("Missing Discord credentials (DISCORD_APPLICATION_ID, DISCORD_GUILD_ID, DISCORD_BOT_TOKEN)");
    }
    return discordRequest(
      `${apiBase}/applications/${encodeURIComponent(String(appId))}/guilds/${encodeURIComponent(String(gId))}/commands`,
      { method: "PUT", token, body: commands, env },
    );
  }

  async function editInteractionResponse(env, applicationId, interactionToken, payload) {
    if (!applicationId || !interactionToken) throw new Error("Missing interaction response identifiers");
    return discordRequest(
      `${apiBase}/webhooks/${encodeURIComponent(String(applicationId))}/${encodeURIComponent(String(interactionToken))}/messages/@original`,
      { method: "PATCH", body: payload, env },
    );
  }

  return {
    sendChannelMessage,
    sendWebhookMessage,
    registerGuildCommands,
    editInteractionResponse,
  };
}
