/**
 * Purpose: Provide Discord REST API helpers, slash command schemas and Vietnamese Embed/Button builders.
 * Owns: Channel/webhook/command REST calls, VND formatting and Discord UI payload builders.
 * Dependencies: Injected fetch implementation, config accessors and core error redaction.
 * Invariants: Never logs bot tokens or webhook URLs; formatting never computes live balances mentally.
 */
import { publicErrorMessage } from "../core/errors.mjs";
import { ASK_SLASH_COMMAND } from "./ask.mjs";
import { BUTLER_SLASH_COMMAND } from "./butler.mjs";
import {
  DISCORD_COLORS,
  buildAutopayEmbed,
  buildBalanceEmbed,
  buildBatchDraftEmbed,
  buildBatchReceiptEmbed,
  buildDebtsEmbed,
  buildEmbed,
  buildLocalTaskWebhookPayload,
  buildProgressBar,
  buildTxnDraftEmbed,
  buildTxnReceiptEmbed,
  fmtVnd,
  formatShopWithIcon,
  truncateText,
} from "./embeds.mjs";

export {
  ASK_SLASH_COMMAND,
  BUTLER_SLASH_COMMAND,
  DISCORD_COLORS,
  buildAutopayEmbed,
  buildBalanceEmbed,
  buildBatchDraftEmbed,
  buildBatchReceiptEmbed,
  buildDebtsEmbed,
  buildEmbed,
  buildLocalTaskWebhookPayload,
  buildProgressBar,
  buildTxnDraftEmbed,
  buildTxnReceiptEmbed,
  fmtVnd,
  formatShopWithIcon,
  truncateText,
};

export const DISCORD_API_BASE = "https://discord.com/api/v10";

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
        name: "image",
        description: "Ảnh chụp bill / thông báo ngân hàng để tự đọc bằng AI Vision",
        type: 11,
        required: false,
      },
      {
        name: "note",
        description: "Ghi chú / prompt (vd: Txn thẻ Max cho Lâm, back 8%)",
        type: 3,
        required: false,
      },
      {
        name: "prompt",
        description: "Gợi ý thêm cho ảnh bill (vd: Txn thẻ Max cho Lâm, back 8%)",
        type: 3,
        required: false,
      },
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
  ASK_SLASH_COMMAND,
  BUTLER_SLASH_COMMAND,
]);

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
  confirmDisabled = false,
  confirmEmoji = "✅",
  cancelEmoji = "❎",
  includeEdit = false,
  editLabel = "Sửa nhanh",
  editEmoji = "✏️",
  includeSmartShare = false,
  smartShareLabel = "Dùng Smart Share",
  smartShareEmoji = "💡",
  includeVolunteerShare = false,
  volunteerShareLabel = "Volunteer Share",
  volunteerShareEmoji = "🤝",
} = {}) {
  const buttons = [
    buildButton({
      customId: `${prefix}_ok:${approvalId}`,
      label: confirmLabel,
      style: DISCORD_BUTTON_STYLES.success,
      emoji: confirmEmoji,
      disabled: confirmDisabled,
    }),
    buildButton({
      customId: `${prefix}_cancel:${approvalId}`,
      label: cancelLabel,
      style: DISCORD_BUTTON_STYLES.danger,
      emoji: cancelEmoji,
    }),
  ];
  if (includeEdit) {
    buttons.push(buildButton({
      customId: `${prefix}_edit:${approvalId}`,
      label: editLabel,
      style: DISCORD_BUTTON_STYLES.secondary,
      emoji: editEmoji,
    }));
  }
  if (includeSmartShare) {
    buttons.push(buildButton({
      customId: `discord_smart_share:${approvalId}`,
      label: smartShareLabel,
      style: DISCORD_BUTTON_STYLES.primary,
      emoji: smartShareEmoji,
    }));
  }
  if (includeVolunteerShare) {
    buttons.push(buildButton({
      customId: `discord_volunteer_share:${approvalId}`,
      label: volunteerShareLabel,
      style: DISCORD_BUTTON_STYLES.secondary,
      emoji: volunteerShareEmoji,
    }));
  }
  return [buildActionRow(buttons)];
}

export function buildUndoButton(txnId, { label = "Hoàn tác", emoji = "↩️", style = DISCORD_BUTTON_STYLES.secondary } = {}) {
  const id = String(txnId || "").trim();
  if (!id) return [];
  return [
    buildActionRow([
      buildButton({
        customId: `discord_undo:${id}`,
        label,
        style,
        emoji,
      }),
    ]),
  ];
}

export function buildRefreshButton(cmd, arg = "", { label = "Làm mới", emoji = "🔄" } = {}) {
  const safeCmd = String(cmd || "").trim().toLowerCase();
  const safeArg = truncateText(String(arg || "").trim(), 70);
  if (!safeCmd) return [];
  return [
    buildActionRow([
      buildButton({
        customId: `discord_refresh:${safeCmd}:${safeArg}`,
        label,
        style: DISCORD_BUTTON_STYLES.secondary,
        emoji,
      }),
    ]),
  ];
}

const POPULAR_ACCOUNT_ORDER = Object.freeze([
  "vpbank",
  "vcb salad",
  "vcb digi",
  "mbb bank",
  "vib bank",
  "techcombank",
  "vib max",
  "vib super card",
  "vcb visa signature",
  "vpbank diamond world",
  "shinhan supreme",
  "acb platinum",
  "sacombank cashback",
  "vib online 2in1",
  "vib travel elite",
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
    const exactIdx = POPULAR_ACCOUNT_ORDER.indexOf(lower);
    if (exactIdx !== -1) return exactIdx;
    const subIdx = POPULAR_ACCOUNT_ORDER.findIndex((p) => lower.includes(p));
    if (subIdx !== -1) return 50 + subIdx;
    if (acc.type === "bank") return 200;
    if (acc.type === "credit_card") return 300;
    return 400;
  };

  const sorted = [...list].sort((a, b) => {
    const diff = rankAccount(a) - rankAccount(b);
    return diff !== 0 ? diff : String(a.name || "").localeCompare(String(b.name || ""));
  });

  const options = sorted.slice(0, 25).map((acc) => {
    const name = String(acc.name).trim();
    const isSelected = Boolean(selectedLower && name.toLowerCase() === selectedLower);
    const typeLower = String(acc.type || "").toLowerCase();
    const emoji = typeLower === "credit_card" ? "💳" : typeLower === "bank" ? "🏦" : "📈";
    const desc = typeLower === "credit_card"
      ? "Thẻ tín dụng"
      : typeLower === "bank"
        ? "Tài khoản ngân hàng"
        : (acc.type || "Đầu tư / Tiết kiệm");
    return { label: `${emoji} ${name}`, value: name, description: desc, default: isSelected };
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
  confirmLabel,
  cancelLabel,
  confirmDisabled = false,
  confirmEmoji,
  cancelEmoji,
  includeEdit = true,
  includeSmartShare = false,
  smartShareLabel,
  includeVolunteerShare = false,
  volunteerShareLabel,
} = {}) {
  const rows = [
    ...buildApprovalButtons(approvalId, {
      prefix,
      ...(confirmLabel ? { confirmLabel } : {}),
      ...(cancelLabel ? { cancelLabel } : {}),
      confirmDisabled,
      ...(confirmEmoji ? { confirmEmoji } : {}),
      ...(cancelEmoji ? { cancelEmoji } : {}),
      includeEdit,
      includeSmartShare,
      ...(smartShareLabel ? { smartShareLabel } : {}),
      includeVolunteerShare,
      ...(volunteerShareLabel ? { volunteerShareLabel } : {}),
    }),
  ];
  const accountSelect = buildDraftAccountSelect(approvalId, accounts, selectedAccountName, { prefix });
  if (accountSelect) rows.push(buildActionRow([accountSelect]));
  const categorySelect = buildDraftCategorySelect(approvalId, categories, { selectedCategoryName, type, prefix });
  if (categorySelect) rows.push(buildActionRow([categorySelect]));
  return rows;
}

export function buildDraftEditModal(approvalId, {
  prefix = "discord_draft",
  account = "",
  person = "",
  back = "",
  personCb = "",
  notes = "",
} = {}) {
  const textInput = ({ customId, label, placeholder, value }) => {
    const field = {
      type: 4,
      custom_id: customId,
      label: truncateText(label, 45),
      style: 1,
      required: false,
      placeholder: truncateText(placeholder, 100),
    };
    const trimmed = String(value ?? "").trim();
    if (trimmed) field.value = truncateText(trimmed, 200);
    return buildActionRow([field]);
  };

  return {
    custom_id: `${prefix}_modal:${approvalId}`,
    title: "✏️ Sửa nhanh giao dịch",
    components: [
      textInput({
        customId: "account",
        label: "Tài khoản / Thẻ — VD: max, vcb, vpb",
        placeholder: "Gõ tắt VD: max, vcb, vpb, shinhan",
        value: account,
      }),
      textInput({
        customId: "person",
        label: "Người mượn — VD: Lam hoặc để trống",
        placeholder: "VD: Lam hoặc để trống",
        value: person || personCb,
      }),
      textInput({
        customId: "back",
        label: "Back % hoặc tiền cố định (VD: 7%, 80k)",
        placeholder: "VD: 7%, 80k, 80000, 0",
        value: back,
      }),
      textInput({
        customId: "notes",
        label: "Ghi chú",
        placeholder: "Ghi chú giao dịch",
        value: notes,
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
    const body = typeof payload === "string"
      ? { content: payload }
      : { ...(payload || {}) };
    if (body.message_reference) {
      const refId = typeof body.message_reference === "string"
        ? body.message_reference.trim()
        : String(body.message_reference.message_id || "").trim();
      if (refId) {
        body.message_reference = typeof body.message_reference === "object"
          ? { ...body.message_reference, message_id: refId }
          : { message_id: refId };
      } else {
        delete body.message_reference;
      }
    } else {
      delete body.message_reference;
    }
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

  async function fetchRecentChannelMessages(env, channelId, limit = 5) {
    const token = typeof config?.discordBotToken === "function" ? config.discordBotToken(env) : null;
    if (!token || !channelId) return [];
    const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 5), 1), 100);
    try {
      const data = await discordRequest(
        `${apiBase}/channels/${encodeURIComponent(String(channelId))}/messages?limit=${safeLimit}`,
        { method: "GET", token, env },
      );
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  return {
    sendChannelMessage,
    sendWebhookMessage,
    registerGuildCommands,
    editInteractionResponse,
    fetchRecentChannelMessages,
  };
}
