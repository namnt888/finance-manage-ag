/**
 * Purpose: Provide the Discord /ask slash command definition and Memory-aware Vietnamese Finance Q&A handler.
 * Owns: Loading recent Turso agent_memories + compact Live DB balances/debts and querying visionRouter text fallback.
 * Dependencies: Injected queryPrimary, visionRouter, reads, config; pure embed formatting helpers from embeds.mjs.
 * Invariants: Strictly read-only (never mutates ledger or memory); never exposes secrets; never computes live balances mentally.
 */
import { publicErrorMessage } from "../core/errors.mjs";
import { DISCORD_COLORS, buildEmbed, fmtVnd, truncateText } from "./embeds.mjs";

export const ASK_SLASH_COMMAND = Object.freeze({
  name: "ask",
  description: "Hỏi trợ lý tài chính (có Memory Turso)",
  options: [
    {
      name: "question",
      description: "Câu hỏi tài chính của bạn",
      type: 3,
      required: true,
    },
  ],
});

const MEMORY_LIMIT = 15;
const BALANCE_LIMIT = 24;
const DEBT_LIMIT = 12;

async function loadRecentMemories(queryPrimary, env) {
  if (typeof queryPrimary !== "function") return [];
  try {
    const rows = await queryPrimary(
      env,
      `SELECT scope, key, content, confidence, updated_at
       FROM agent_memories
       ORDER BY updated_at DESC
       LIMIT $1`,
      [MEMORY_LIMIT],
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function loadCompactBalances(reads, env) {
  if (!reads) return [];
  try {
    if (typeof reads.listAccountBalances === "function") {
      const rows = await reads.listAccountBalances(env);
      return Array.isArray(rows) ? rows.slice(0, BALANCE_LIMIT) : [];
    }
    if (typeof reads.listActiveAccounts === "function" && typeof reads.getBalances === "function") {
      const accounts = await reads.listActiveAccounts(env);
      const names = (Array.isArray(accounts) ? accounts : []).slice(0, BALANCE_LIMIT).map((a) => a.name).filter(Boolean);
      if (!names.length) return [];
      const rows = await reads.getBalances(env, names);
      return Array.isArray(rows) ? rows : [];
    }
  } catch {
    return [];
  }
  return [];
}

async function loadCompactDebts(reads, env) {
  if (!reads || typeof reads.getOpenDebts !== "function") return [];
  try {
    const rows = await reads.getOpenDebts(env, "");
    return Array.isArray(rows) ? rows.slice(0, DEBT_LIMIT) : [];
  } catch {
    return [];
  }
}

function formatContextBlock({ memories, balances, debts }) {
  const sections = [];

  if (memories.length) {
    const lines = memories.map((m) => {
      const scope = String(m?.scope || "global").trim();
      const key = String(m?.key || "").trim();
      const content = truncateText(String(m?.content || "").trim(), 240);
      return `- [${scope}/${key}] ${content}`;
    });
    sections.push(`Turso Memory (${memories.length}):\n${lines.join("\n")}`);
  } else {
    sections.push("Turso Memory: (trống)");
  }

  if (balances.length) {
    const lines = balances.map((b) => {
      const name = b?.account_name || b?.name || "-";
      const type = b?.type || "account";
      const avail = fmtVnd(b?.available_balance ?? b?.own_balance ?? 0);
      const debtPart = b?.type === "credit_card" && b?.utilized_debt != null
        ? ` | Nợ: ${fmtVnd(b.utilized_debt)}`
        : "";
      return `- ${name} (${type}): KD ${avail}${debtPart}`;
    });
    sections.push(`Số dư Live DB (${balances.length}):\n${lines.join("\n")}`);
  } else {
    sections.push("Số dư Live DB: (không có dữ liệu)");
  }

  if (debts.length) {
    const lines = debts.map((d) => {
      const person = d?.person_name || "-";
      const cycle = d?.debt_cycle_tag || "-";
      const net = fmtVnd(d?.net_debt ?? 0);
      return `- ${person} (${cycle}): Còn ${net}`;
    });
    sections.push(`Công nợ mở (${debts.length}):\n${lines.join("\n")}`);
  } else {
    sections.push("Công nợ mở: (không có)");
  }

  return sections.join("\n\n");
}

function buildAskSystemPrompt() {
  return [
    "Bạn là trợ lý tài chính cá nhân Finance OS trên Discord.",
    "Quy tắc bắt buộc:",
    "- Trả lời bằng tiếng Việt, ngắn gọn (tối đa 4-8 dòng hoặc bảng Markdown gọn), đi thẳng vào câu trả lời.",
    "- Format mọi số tiền dạng `1.234.567 ₫`.",
    "- Chỉ sử dụng số liệu từ Live DB và Turso Memory được cung cấp; tuyệt đối không tự bịa số dư hay tự tính nhẩm khi thiếu dữ liệu.",
    "- Đây là chế độ chỉ đọc (read-only), không thực hiện ghi sổ.",
  ].join("\n");
}

function formatAskFooter({ provider, latencyMs, memoryCount }) {
  const parts = [];
  const providerName = provider?.name || "ai";
  const modelName = provider?.model ? `/${provider.model}` : "";
  if (Number.isFinite(latencyMs)) {
    parts.push(`${providerName}${modelName} • ${(latencyMs / 1000).toFixed(1)}s`);
  } else {
    parts.push(`${providerName}${modelName}`);
  }
  parts.push(`Turso Memory: ${memoryCount}`);
  return parts.join(" • ");
}

export async function handleDiscordAsk({ queryPrimary, visionRouter, reads, config } = {}, env, question) {
  const cleanQuestion = String(question || "").trim();
  if (!cleanQuestion) {
    return buildEmbed({
      title: "💬 Hỏi Finance OS",
      description: "Vui lòng nhập câu hỏi sau lệnh `/ask` (vd: `/ask số dư VCB hiện tại bao nhiêu?`).",
      color: DISCORD_COLORS.warning,
      footer: "Finance OS • /ask",
      timestamp: true,
    });
  }

  if (!visionRouter || typeof visionRouter.callWithFallback !== "function") {
    return buildEmbed({
      title: `💬 ${truncateText(cleanQuestion, 240)}`,
      description: "AI router chưa được cấu hình cho lệnh `/ask`.",
      color: DISCORD_COLORS.danger,
      footer: "Finance OS • /ask",
      timestamp: true,
    });
  }

  const startedAt = Date.now();
  const [memories, balances, debts] = await Promise.all([
    loadRecentMemories(queryPrimary, env),
    loadCompactBalances(reads, env),
    loadCompactDebts(reads, env),
  ]);

  const contextBlock = formatContextBlock({ memories, balances, debts });
  const messages = [
    { role: "system", content: buildAskSystemPrompt() },
    {
      role: "user",
      content: `Ngữ cảnh Live DB & Memory:\n${contextBlock}\n\nCâu hỏi: ${cleanQuestion}`,
    },
  ];

  try {
    const aiResult = await visionRouter.callWithFallback(env, {
      hasImage: false,
      messages,
      perProviderTimeoutMs: 12000,
      totalBudgetMs: 22000,
    });
    const rawAnswer = String(aiResult?.data?.choices?.[0]?.message?.content || "").trim();
    const answer = rawAnswer || "Chưa nhận được nội dung trả lời từ AI provider.";
    const latencyMs = Number.isFinite(aiResult?.latencyMs) ? aiResult.latencyMs : (Date.now() - startedAt);

    return buildEmbed({
      title: `💬 ${truncateText(cleanQuestion, 240)}`,
      description: truncateText(answer, 4000),
      color: DISCORD_COLORS.info,
      footer: formatAskFooter({
        provider: aiResult?.provider,
        latencyMs,
        memoryCount: memories.length,
      }),
      timestamp: true,
    });
  } catch (err) {
    const secrets = typeof config?.sensitiveValues === "function" && env ? config.sensitiveValues(env) : [];
    const safeMsg = publicErrorMessage(err, secrets);
    return buildEmbed({
      title: `💬 ${truncateText(cleanQuestion, 240)}`,
      description: `⚠️ Không thể trả lời lúc này: ${truncateText(safeMsg, 500)}`,
      color: DISCORD_COLORS.danger,
      footer: `error • ${((Date.now() - startedAt) / 1000).toFixed(1)}s • Turso Memory: ${memories.length}`,
      timestamp: true,
    });
  }
}
