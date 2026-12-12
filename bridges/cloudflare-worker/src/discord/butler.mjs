/**
 * Purpose: Provide the Discord /butler slash command and Personal Spending Butler handler (charts, budgets, card advisor).
 * Owns: QuickChart PNG URL builders, monthly spending summary, category budget progress/upsert, and memory-aware card advice.
 * Dependencies: Injected queryPrimary, reads, visionRouter, config; pure embed/VND helpers from embeds.mjs.
 * Invariants: Never reads Worker env bindings directly; never computes live balances mentally; never exposes secrets.
 */
import { publicErrorMessage } from "../core/errors.mjs";
import { DISCORD_COLORS, buildEmbed, fmtVnd, truncateText } from "./embeds.mjs";

const QUICKCHART_BASE = "https://quickchart.io/chart?w=600&h=360&bkg=white&c=";
const PIE_PALETTE = Object.freeze([
  "#3b82f6", "#22c55e", "#f59e0b", "#ef4444",
  "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16", "#64748b",
]);
const MEMORY_LIMIT = 15;

export const BUTLER_SLASH_COMMAND = Object.freeze({
  name: "butler",
  description: "Quản gia chi tiêu: biểu đồ, ngân sách & tư vấn",
  options: [
    {
      name: "action",
      description: "Chức năng quản gia",
      type: 3,
      required: true,
      choices: [
        { name: "summary — Biểu đồ & tổng chi theo danh mục", value: "summary" },
        { name: "budget — Tiến độ ngân sách tháng", value: "budget" },
        { name: "advisor — Tư vấn quẹt thẻ tối ưu cashback", value: "advisor" },
        { name: "set_budget — Đặt hạn mức ngân sách danh mục", value: "set_budget" },
      ],
    },
    { name: "month", description: "Tháng dạng YYYY-MM (mặc định tháng hiện tại)", type: 3, required: false },
    { name: "category", description: "Tên danh mục (dùng cho set_budget)", type: 3, required: false },
    { name: "limit", description: "Hạn mức tháng theo VND (dùng cho set_budget)", type: 4, required: false },
    { name: "query", description: "Nhu cầu ăn uống/mua sắm để tư vấn thẻ (dùng cho advisor)", type: 3, required: false },
  ],
});

function resolveMonth(rawMonth) {
  const clean = String(rawMonth || "").trim();
  return /^\d{4}-\d{2}$/.test(clean) ? clean : new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);
}

const encodeQuickChart = (cfg) => `${QUICKCHART_BASE}${encodeURIComponent(JSON.stringify(cfg))}`;

export function buildSpendingPieChartUrl(rows = [], month = "") {
  const valid = (Array.isArray(rows) ? rows : [])
    .map((r) => ({
      label: String(r?.category_name || r?.name || "Khác").trim() || "Khác",
      amount: Math.round(Math.max(0, Number(r?.total_amount ?? r?.spent_amount ?? r?.amount ?? 0))),
    }))
    .filter((r) => r.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  if (!valid.length) return "";

  const top = valid.slice(0, 8);
  const rest = valid.slice(8).reduce((sum, r) => sum + r.amount, 0);
  if (rest > 0) top.push({ label: "Khác", amount: rest });

  return encodeQuickChart({
    type: "doughnut",
    data: {
      labels: top.map((r) => r.label),
      datasets: [{ data: top.map((r) => r.amount), backgroundColor: top.map((_, i) => PIE_PALETTE[i % PIE_PALETTE.length]) }],
    },
    options: { plugins: { title: { display: true, text: `Chi tiêu tháng ${month || resolveMonth()}` }, legend: { position: "right" } } },
  });
}

export function buildBudgetBarChartUrl(rows = [], month = "") {
  const valid = (Array.isArray(rows) ? rows : [])
    .map((r) => ({
      label: String(r?.category_name || "Khác").trim(),
      spent: Math.round(Math.max(0, Number(r?.spent_amount || 0))),
      limit: Math.round(Math.max(0, Number(r?.monthly_limit || 0))),
      alert: String(r?.alert_level || "ok"),
    }))
    .filter((r) => r.limit > 0)
    .slice(0, 10);
  if (!valid.length) return "";

  const spentColors = valid.map((r) => (r.alert === "over_100" ? "#ef4444" : r.alert === "warn_80" ? "#f59e0b" : "#22c55e"));
  return encodeQuickChart({
    type: "bar",
    data: {
      labels: valid.map((r) => r.label),
      datasets: [
        { label: "Đã chi", data: valid.map((r) => r.spent), backgroundColor: spentColors },
        { label: "Hạn mức", data: valid.map((r) => r.limit), backgroundColor: "#cbd5e1" },
      ],
    },
    options: { plugins: { title: { display: true, text: `Ngân sách tháng ${month || resolveMonth()}` }, legend: { position: "top" } } },
  });
}

function formatBudgetBar(spent, limit, alertLevel, usagePct) {
  const pct = Number.isFinite(Number(usagePct)) ? Math.round(Number(usagePct)) : (limit > 0 ? Math.round((spent / limit) * 100) : 0);
  const filled = Math.min(6, Math.max(0, Math.round((Math.min(100, pct) / 100) * 6)));
  const icon = alertLevel === "over_100" ? "🚨" : alertLevel === "warn_80" ? "⚠️" : "✅";
  return `[${"█".repeat(filled)}${"░".repeat(6 - filled)}] ${pct}% ${icon}`;
}

async function handleSummary(queryPrimary, env, month) {
  const rows = await queryPrimary(
    env,
    `SELECT COALESCE(c.name, 'Khác') AS category_name, SUM(ABS(t.amount)) AS total_amount, COUNT(*) AS txn_count
     FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.status = 'posted' AND t.type = 'expense' AND COALESCE(t.subtype, '') != 'repayment'
       AND t.cancelled_at IS NULL AND substr(t.occurred_at, 1, 7) = $1
     GROUP BY COALESCE(c.name, 'Khác') ORDER BY total_amount DESC LIMIT 15`,
    [month],
  );
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    return buildEmbed({
      title: `📊 Chi tiêu tháng ${month}`,
      description: `Chưa có giao dịch chi tiêu nào trong tháng \`${month}\`.`,
      color: DISCORD_COLORS.neutral,
      footer: "Finance OS • /butler summary",
      timestamp: true,
    });
  }

  const grandTotal = list.reduce((sum, r) => sum + Number(r?.total_amount || 0), 0);
  const lines = list.slice(0, 10).map((r, idx) => {
    const amt = Number(r?.total_amount || 0);
    const share = grandTotal > 0 ? ((amt / grandTotal) * 100).toFixed(1) : "0.0";
    return `${idx + 1}. **${r.category_name}**: **${fmtVnd(amt)}** (${share}% · ${r.txn_count || 0} GD)`;
  });
  const embed = buildEmbed({
    title: `📊 Chi tiêu tháng ${month}`,
    description: `Tổng chi: **${fmtVnd(grandTotal)}**\n\n${lines.join("\n")}`,
    color: DISCORD_COLORS.info,
    footer: `Finance OS • /butler summary • ${list.length} danh mục`,
    timestamp: true,
  });
  const chartUrl = buildSpendingPieChartUrl(list, month);
  if (chartUrl) embed.image = { url: chartUrl };
  return embed;
}

async function handleBudget(queryPrimary, env, month) {
  const rows = await queryPrimary(
    env,
    `SELECT category_name, monthly_limit, alert_pct, spent_amount, remaining_amount, usage_pct, alert_level
     FROM v_monthly_budget_status ORDER BY usage_pct DESC, category_name ASC`,
    [],
  );
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    return buildEmbed({
      title: `🎯 Ngân sách tháng ${month}`,
      description: "Chưa thiết lập hạn mức danh mục nào. Dùng `/butler action:set_budget category:<tên> limit:<VND>` để tạo.",
      color: DISCORD_COLORS.neutral,
      footer: "Finance OS • /butler budget",
      timestamp: true,
    });
  }

  const hasOver = list.some((r) => r.alert_level === "over_100");
  const hasWarn = list.some((r) => r.alert_level === "warn_80");
  const lines = list.map((r) => {
    const bar = formatBudgetBar(Number(r.spent_amount || 0), Number(r.monthly_limit || 0), r.alert_level, r.usage_pct);
    const rem = Number(r.remaining_amount ?? (Number(r.monthly_limit || 0) - Number(r.spent_amount || 0)));
    const remText = rem >= 0 ? `Còn ${fmtVnd(rem)}` : `Vượt ${fmtVnd(Math.abs(rem))}`;
    return `• **${r.category_name}** \`${bar}\`\n  ${fmtVnd(r.spent_amount)} / ${fmtVnd(r.monthly_limit)} (${remText})`;
  });
  const embed = buildEmbed({
    title: `🎯 Ngân sách tháng ${month}`,
    description: lines.join("\n"),
    color: hasOver ? DISCORD_COLORS.danger : hasWarn ? DISCORD_COLORS.warning : DISCORD_COLORS.success,
    footer: `Finance OS • /butler budget • ${list.length} danh mục`,
    timestamp: true,
  });
  const chartUrl = buildBudgetBarChartUrl(list, month);
  if (chartUrl) embed.image = { url: chartUrl };
  return embed;
}

async function handleSetBudget(queryPrimary, env, options) {
  const category = String(options?.category || "").trim();
  const limit = Math.round(Number(options?.limit));
  if (!category || !Number.isFinite(limit) || limit <= 0) {
    return buildEmbed({
      title: "🎯 Đặt ngân sách danh mục",
      description: "Vui lòng nhập đủ `category` và `limit > 0` (vd: `category:Ăn uống limit:5000000`).",
      color: DISCORD_COLORS.warning,
      footer: "Finance OS • /butler set_budget",
      timestamp: true,
    });
  }

  const id = typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `budget-${Date.now()}`;
  await queryPrimary(
    env,
    `INSERT INTO category_budgets (id, category_name, monthly_limit, alert_pct, is_active, updated_at)
     VALUES ($1, $2, $3, 80, 1, datetime('now'))
     ON CONFLICT(category_name) DO UPDATE SET
       monthly_limit = excluded.monthly_limit, is_active = 1, updated_at = datetime('now')`,
    [id, category, limit],
  );
  return buildEmbed({
    title: "✅ Đã lưu ngân sách danh mục",
    description: `• Danh mục: **${category}**\n• Hạn mức tháng: **${fmtVnd(limit)}**\n• Cảnh báo sớm: **80%**`,
    color: DISCORD_COLORS.success,
    footer: "Finance OS • /butler set_budget",
    timestamp: true,
  });
}

async function loadAdvisorContext(queryPrimary, reads, env) {
  const memories = await queryPrimary(
    env,
    `SELECT scope, key, content FROM agent_memories ORDER BY updated_at DESC LIMIT $1`,
    [MEMORY_LIMIT],
  ).then((r) => (Array.isArray(r) ? r : [])).catch(() => []);

  let cards = [];
  if (typeof reads?.listCardCashback === "function") {
    cards = (await reads.listCardCashback(env).catch(() => [])) || [];
  } else if (typeof reads?.getCardCashbackStatus === "function") {
    cards = (await reads.getCardCashbackStatus(env).catch(() => [])) || [];
  } else {
    cards = await queryPrimary(
      env,
      `SELECT account_name, cycle_tag, spent_amount, min_spend_needed, remaining_cb_cap, max_cashback_cap
       FROM v_card_cycle_cashback WHERE cycle_tag IS NOT NULL ORDER BY cycle_tag DESC, remaining_cb_cap DESC LIMIT 20`,
      [],
    ).catch(() => queryPrimary(
      env,
      `SELECT account_name, cycle_tag, spent_amount, min_spend_needed, remaining_cb_cap, max_cashback_cap
       FROM v_card_cashback_status LIMIT 20`,
      [],
    )).catch(() => []);
  }
  return { memories, cards: Array.isArray(cards) ? cards : [] };
}

async function handleAdvisor({ queryPrimary, reads, visionRouter }, env, options) {
  const query = String(options?.query || "").trim() || "chi tiêu chung";
  const startedAt = Date.now();
  const { memories, cards } = await loadAdvisorContext(queryPrimary, reads, env);

  const memText = memories.length
    ? memories.map((m) => `- [${m.scope}/${m.key}] ${truncateText(m.content, 180)}`).join("\n")
    : "(trống)";
  const cardText = cards.length
    ? cards.slice(0, 12).map((c) => {
      const minNeed = Number(c?.min_spend_needed || 0);
      const minPart = minNeed > 0 ? ` | Thiếu min spend: ${fmtVnd(minNeed)}` : " | Đủ min spend";
      return `- **${c.account_name || c.name}** (${c.cycle_tag || "-"}): CB còn **${fmtVnd(c?.remaining_cb_cap ?? 0)}**${minPart}`;
    }).join("\n")
    : "(không có dữ liệu thẻ)";

  if (visionRouter && typeof visionRouter.callWithFallback === "function") {
    const aiResult = await visionRouter.callWithFallback(env, {
      hasImage: false,
      messages: [
        {
          role: "system",
          content: "Bạn là chuyên gia tư vấn quẹt thẻ tín dụng Finance OS. Trả lời tiếng Việt ngắn gọn (3-6 dòng), format tiền `1.234.567 ₫`, chọn thẻ có CB còn và rule phù hợp nhất từ Live DB & Turso Memory.",
        },
        { role: "user", content: `Turso Memory:\n${memText}\n\nTrạng thái Cashback thẻ:\n${cardText}\n\nNhu cầu chi tiêu: ${query}` },
      ],
      perProviderTimeoutMs: 12000,
      totalBudgetMs: 20000,
    });
    const answer = String(aiResult?.data?.choices?.[0]?.message?.content || "").trim() || `Gợi ý thẻ cho "${query}":\n${cardText}`;
    const latency = ((Number(aiResult?.latencyMs ?? (Date.now() - startedAt))) / 1000).toFixed(1);
    return buildEmbed({
      title: `💳 Tư vấn thẻ: ${truncateText(query, 200)}`,
      description: truncateText(answer, 4000),
      color: DISCORD_COLORS.info,
      footer: `${aiResult?.provider?.name || "ai"} • ${latency}s • Memory: ${memories.length} • Thẻ: ${cards.length}`,
      timestamp: true,
    });
  }

  const ranked = [...cards].sort((a, b) => Number(b?.remaining_cb_cap || 0) - Number(a?.remaining_cb_cap || 0));
  const summaryLines = ranked.slice(0, 5).map((c, idx) => `${idx + 1}. **${c.account_name || c.name}** — CB còn **${fmtVnd(c.remaining_cb_cap || 0)}**`);
  return buildEmbed({
    title: `💳 Tư vấn thẻ: ${truncateText(query, 200)}`,
    description: summaryLines.length ? `Top thẻ còn hạn mức cashback:\n${summaryLines.join("\n")}` : "Chưa có dữ liệu hạn mức cashback thẻ trên Live DB.",
    color: DISCORD_COLORS.info,
    footer: `Finance OS • /butler advisor • Memory: ${memories.length} • Thẻ: ${cards.length}`,
    timestamp: true,
  });
}

export async function handleDiscordButler({ queryPrimary, reads, visionRouter, config } = {}, env, options = {}) {
  const action = String(options?.action || "summary").trim().toLowerCase();
  const month = resolveMonth(options?.month);

  if (typeof queryPrimary !== "function") {
    return buildEmbed({
      title: "🎩 Quản gia chi tiêu",
      description: "Live DB chưa được kết nối cho lệnh `/butler`.",
      color: DISCORD_COLORS.danger,
      footer: "Finance OS • /butler",
      timestamp: true,
    });
  }

  try {
    if (action === "summary") return await handleSummary(queryPrimary, env, month);
    if (action === "budget") return await handleBudget(queryPrimary, env, month);
    if (action === "set_budget") return await handleSetBudget(queryPrimary, env, options);
    if (action === "advisor") return await handleAdvisor({ queryPrimary, reads, visionRouter }, env, options);
    return buildEmbed({
      title: "🎩 Quản gia chi tiêu",
      description: `Hành động \`${action}\` chưa được hỗ trợ. Chọn: \`summary\`, \`budget\`, \`advisor\`, hoặc \`set_budget\`.`,
      color: DISCORD_COLORS.warning,
      footer: "Finance OS • /butler",
      timestamp: true,
    });
  } catch (err) {
    const secrets = typeof config?.sensitiveValues === "function" && env ? config.sensitiveValues(env) : [];
    return buildEmbed({
      title: `🎩 /butler ${action}`,
      description: `⚠️ Không thể xử lý lúc này: ${truncateText(publicErrorMessage(err, secrets), 500)}`,
      color: DISCORD_COLORS.danger,
      footer: "Finance OS • /butler error",
      timestamp: true,
    });
  }
}
