import { z } from "zod";

const ZERO_DEBT_NOTE = "Không có dư nợ kỳ này (💡 nhớ vô app check lại)";

function fmtVnd(amount) {
  return `${Math.round(Number(amount || 0)).toLocaleString("vi-VN")} ₫`;
}

export function roundUpTopup(exactShortfall) {
  const val = Number(exactShortfall || 0);
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val < 100000) return Math.ceil(val / 10000) * 10000;
  return Math.ceil(val / 100000) * 100000;
}

export function getVnDateParts(now = new Date()) {
  const vn = new Date(now.getTime() + 7 * 3600 * 1000);
  const year = vn.getUTCFullYear();
  const month = vn.getUTCMonth() + 1;
  const day = vn.getUTCDate();
  const pad = (n) => String(n).padStart(2, "0");
  return {
    year,
    month,
    day,
    cycleMonth: `${year}-${pad(month)}`,
    isoDate: `${year}-${pad(month)}-${pad(day)}`,
  };
}

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function nextMonthTag(cycleMonth) {
  const [y, m] = cycleMonth.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

function clampDueDate(cycleMonth, dueDay) {
  const [y, m] = cycleMonth.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clamped = Math.min(Math.max(1, Number(dueDay)), lastDay);
  const pad = (n) => String(n).padStart(2, "0");
  return `${y}-${pad(m)}-${pad(clamped)}`;
}

function normText(s) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

function findLinkedBankForCard(card, banks) {
  const rootBanks = banks.filter((b) => !b.parent_id);
  if (card.account_number) {
    const byAccNum = rootBanks.find((b) => b.account_number && String(b.account_number).trim() === String(card.account_number).trim());
    if (byAccNum) return byAccNum;
  }
  const cname = normText(card.name);
  const isMom = /\bmom\b/.test(cname);
  const bankPrefixes = [
    { match: /\bvib\b/, bank: isMom ? "vib mom" : "vib" },
    { match: /\bvpbank\b|\bvpb\b/, bank: "vpbank" },
    { match: /\bmsb\b/, bank: isMom ? "msb mom" : "msb" },
    { match: /\bshinhan\b/, bank: "shinhan" },
    { match: /\btechcombank\b|\btcb\b/, bank: isMom ? "techcombank - mom" : "techcombank - nam" },
    { match: /\bvcb\b/, bank: "vcb salad" },
    { match: /\bacb\b/, bank: "acb" },
    { match: /\bsacombank\b/, bank: "sacombank" },
    { match: /\bmbb\b/, bank: "mbb bank" },
  ];
  for (const rule of bankPrefixes) {
    if (rule.match.test(cname)) {
      const found = rootBanks.find((b) => normText(b.name) === rule.bank);
      if (found) return found;
    }
  }
  return null;
}

const upsertBatchSchema = z.object({
  cycle_month: z.string().regex(/^\d{4}-\d{2}$/, "cycle_month must be YYYY-MM").nullable().optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "due_date must be YYYY-MM-DD").nullable().optional(),
  cluster_key: z.string().trim().min(1).optional(),
  account_name: z.string().trim().min(1).optional(),
  card_name: z.string().trim().min(1).optional(),
  card_account_id: z.string().trim().min(1).optional(),
  source_bank_name: z.string().trim().min(1).optional().nullable(),
  source_account_name: z.string().trim().min(1).optional().nullable(),
  source_account: z.string().trim().min(1).optional().nullable(),
  source_bank_id: z.string().trim().min(1).optional().nullable(),
  statement_amount: z.number().finite().min(0).optional(),
  amount: z.number().finite().min(0).optional(),
  items: z.array(z.object({
    card_name: z.string().trim().min(1).optional(),
    account_name: z.string().trim().min(1).optional(),
    card_account_id: z.string().trim().min(1).optional(),
    amount: z.number().finite().min(0).optional(),
    statement_amount: z.number().finite().min(0).optional(),
  }).passthrough()).min(1).optional(),
  entries: z.array(z.object({
    card_name: z.string().trim().min(1).optional(),
    account_name: z.string().trim().min(1).optional(),
    card_account_id: z.string().trim().min(1).optional(),
    amount: z.number().finite().min(0).optional(),
    statement_amount: z.number().finite().min(0).optional(),
  }).passthrough()).min(1).optional(),
  cards: z.array(z.object({
    card_name: z.string().trim().min(1).optional(),
    account_name: z.string().trim().min(1).optional(),
    card_account_id: z.string().trim().min(1).optional(),
    amount: z.number().finite().min(0).optional(),
    statement_amount: z.number().finite().min(0).optional(),
  }).passthrough()).min(1).optional(),
  notes: z.string().trim().optional().nullable(),
  confirm: z.boolean().optional().default(false),
}).passthrough();

const getCyclesSchema = z.object({
  cycle_month: z.string().regex(/^\d{4}-\d{2}$/, "cycle_month must be YYYY-MM").nullable().optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "due_date must be YYYY-MM-DD").nullable().optional(),
  from_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from_due_date must be YYYY-MM-DD").nullable().optional(),
  cluster_filter: z.string().trim().optional(),
}).passthrough();

function formatZodIssues(error) {
  return error.issues.map((issue) => {
    const path = Array.isArray(issue.path) && issue.path.length ? issue.path.map(String).join(".") : "<root>";
    const received = issue.received === undefined ? "" : `; received=${issue.received}`;
    const expected = issue.expected === undefined ? "" : `; expected=${issue.expected}`;
    return `${path}: ${issue.message}${expected}${received}`;
  }).join(" | ");
}

const toolDefinitions = [
  {
    name: "get_card_autopay_cycles",
    description: "List credit card auto-pay clusters using the next due date. Use from_due_date for the same upcoming-cycle view as Telegram /autopay, or an explicit cycle_month/due_date.",
    inputSchema: {
      type: "object",
      additionalProperties: true,
      properties: {
        cycle_month: { type: ["string", "null"], description: "Payment-due YYYY-MM. Null is treated as omitted when resolving upcoming due dates." },
        due_date: { type: ["string", "null"], description: "Explicit payment due date YYYY-MM-DD; takes precedence over cycle_month; null means omitted" },
        from_due_date: { type: ["string", "null"], description: "Resolve clusters whose due date is on/after this YYYY-MM-DD, matching Telegram /autopay; null means today" },
        cluster_filter: { type: "string", description: "Keyword filter matched against cluster, source bank, and card names" },
      },
    },
  },
  {
    name: "upsert_card_autopay_batch",
    description: "Preview/save an auto-pay batch shared by MCP and Telegram. Resolve by cluster_key or account/card name; accept items/entries with amount/statement_amount and root-level single-card shorthand. confirm=false never writes.",
    inputSchema: {
      type: "object",
      additionalProperties: true,
      properties: {
        cycle_month: { type: ["string", "null"], description: "Payment-due YYYY-MM; null is omitted and inferred from due_date" },
        due_date: { type: ["string", "null"], description: "Exact payment due date YYYY-MM-DD; drives cycle_month; null means omitted" },
        cluster_key: { type: "string", description: "Existing/discovered cluster key; alternative to account/card name" },
        account_name: { type: "string", description: "Friendly account/card name used to resolve its cluster" },
        card_name: { type: "string", description: "Alias of account_name" },
        card_account_id: { type: "string", description: "Single-card shorthand UUID; alternative to account_name/card_name" },
        source_bank_name: { type: ["string", "null"], description: "Optional source bank; also accepts source_account_name" },
        source_account_name: { type: ["string", "null"], description: "Alias of source_bank_name" },
        source_account: { type: ["string", "null"], description: "Alias of source_bank_name/source_account_name" },
        source_bank_id: { type: ["string", "null"], description: "Optional source bank UUID" },
        statement_amount: { type: "number", minimum: 0, description: "Single-card shorthand amount" },
        amount: { type: "number", minimum: 0, description: "Alias of single-card statement_amount" },
        items: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            additionalProperties: true,
            properties: {
              card_name: { type: "string" },
              account_name: { type: "string" },
              card_account_id: { type: "string" },
              amount: { type: "number", minimum: 0 },
              statement_amount: { type: "number", minimum: 0 },
            },
          },
        },
        entries: { type: "array", description: "Alias of items with the same item shape" },
        cards: { type: "array", description: "Alias of items/entries with the same item shape" },
        notes: { type: ["string", "null"] },
        confirm: { type: "boolean", default: false },
      },
    },
  },
];

export function createAutopayCycleTools({
  queryPrimary,
  executeSqlTransaction,
  assertPrimaryWritable,
  submitRepayLeg,
  sendTgText,
  editTgText,
}) {
  let tablesEnsured = false;

  async function ensureAutopayTables(env) {
    if (tablesEnsured) return;
    await executeSqlTransaction(env, [
      {
        sql: `CREATE TABLE IF NOT EXISTS public.card_autopay_cycles (
          id TEXT PRIMARY KEY,
          cycle_month TEXT NOT NULL,
          cluster_key TEXT NOT NULL,
          cluster_name TEXT NOT NULL,
          source_bank_id TEXT,
          payment_due_day INTEGER NOT NULL,
          due_date TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'missing_batch',
          total_amount REAL DEFAULT 0,
          funded_confirmed_at TEXT,
          completed_at TEXT,
          last_notified_stage TEXT,
          notes TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          UNIQUE(cycle_month, cluster_key)
        )`,
        params: [],
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS public.card_autopay_items (
          id TEXT PRIMARY KEY,
          cycle_id TEXT NOT NULL,
          card_account_id TEXT NOT NULL,
          statement_amount REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending',
          bank_out_txn_id TEXT,
          card_in_txn_id TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(cycle_id, card_account_id)
        )`,
        params: [],
      },
    ]);
    tablesEnsured = true;
  }

  async function discoverCardClusters(env, cycleMonth) {
    const [cards, banks, balances, savedCycles, savedItems, cardIncomes] = await Promise.all([
      queryPrimary(env, "SELECT id, name, parent_id, billing_day, payment_due_day, account_number FROM public.accounts WHERE type = 'credit_card' AND is_active = 1 ORDER BY name"),
      queryPrimary(env, "SELECT id, name, parent_id, account_number FROM public.accounts WHERE type = 'bank' AND is_active = 1 ORDER BY name"),
      queryPrimary(env, "SELECT account_id, account_name, type, own_balance, available_balance, effective_credit_limit FROM public.v_account_available_balance WHERE is_active = 1"),
      queryPrimary(env, "SELECT * FROM public.card_autopay_cycles WHERE cycle_month = $1", [cycleMonth]).catch(() => []),
      queryPrimary(
        env,
        `SELECT i.* FROM public.card_autopay_items i
         JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
         WHERE c.cycle_month = $1`,
        [cycleMonth],
      ).catch(() => []),
      queryPrimary(
        env,
        `SELECT account_id, SUM(amount) AS paid_amount
         FROM public.transactions
         WHERE status = 'posted' AND type = 'income' AND substr(occurred_at, 1, 7) = $1
         GROUP BY account_id`,
        [cycleMonth],
      ).catch(() => []),
    ]);

    const paidByCardId = new Map(cardIncomes.map((r) => [r.account_id, Number(r.paid_amount || 0)]));

    const cardById = new Map(cards.map((c) => [c.id, c]));
    const balById = new Map(balances.map((b) => [b.account_id, b]));
    const cycleByKey = new Map(savedCycles.map((c) => [c.cluster_key, c]));
    const itemsByCycleId = new Map();
    for (const item of savedItems) {
      if (!itemsByCycleId.has(item.cycle_id)) itemsByCycleId.set(item.cycle_id, new Map());
      itemsByCycleId.get(item.cycle_id).set(item.card_account_id, item);
    }

    const clusterMap = new Map();
    for (const card of cards) {
      const parentCard = card.parent_id ? cardById.get(card.parent_id) : null;
      const dueDay = Number(card.payment_due_day || parentCard?.payment_due_day || 0);
      if (!dueDay) continue;
      const linkedBank = findLinkedBankForCard(card, banks);
      const bankKey = linkedBank ? linkedBank.id : `STANDALONE_${card.id}`;
      const clusterKey = `${bankKey}_DUE${String(dueDay).padStart(2, "0")}`;
      if (!clusterMap.has(clusterKey)) {
        clusterMap.set(clusterKey, {
          cluster_key: clusterKey,
          source_bank: linkedBank || null,
          payment_due_day: dueDay,
          due_date: clampDueDate(cycleMonth, dueDay),
          cards: [],
        });
      }
      clusterMap.get(clusterKey).cards.push(card);
    }

    const clusters = [];
    for (const raw of clusterMap.values()) {
      const saved = cycleByKey.get(raw.cluster_key) || null;
      const savedItemMap = saved ? (itemsByCycleId.get(saved.id) || new Map()) : new Map();
      const clusterName = saved?.cluster_name || (
        raw.cards.length > 1
          ? `Cụm ${raw.cards.length} thẻ ${raw.source_bank ? raw.source_bank.name : raw.cards[0].name}`
          : raw.cards[0].name
      );

      const cardDetails = raw.cards.map((card) => {
        const bal = balById.get(card.id);
        const utilizedDebt = bal
          ? Math.max(0, Math.round(Number(bal.effective_credit_limit || 0) - Number(bal.available_balance || 0)))
          : 0;
        const savedItem = savedItemMap.get(card.id) || null;
        const statementAmount = savedItem ? Number(savedItem.statement_amount || 0) : 0;
        const hasStatement = Boolean(savedItem);
        const paidInMonth = Number(paidByCardId.get(card.id) || 0);
        const autoPaidDetected = statementAmount > 0 && paidInMonth >= statementAmount;
        return {
          card_account_id: card.id,
          card_name: card.name,
          statement_amount: statementAmount,
          has_statement: hasStatement,
          utilized_debt_db: utilizedDebt,
          paid_in_month: paidInMonth,
          auto_paid_detected: autoPaidDetected,
          item_status: autoPaidDetected ? "paid" : (savedItem?.status || "pending"),
          bank_out_txn_id: savedItem?.bank_out_txn_id || null,
          card_in_txn_id: savedItem?.card_in_txn_id || null,
          zero_debt_reminder: statementAmount <= 0 ? ZERO_DEBT_NOTE : null,
        };
      });

      const totalBatch = saved
        ? cardDetails.reduce((sum, c) => sum + Number(c.statement_amount || 0), 0)
        : 0;
      const remainingUnpaid = saved
        ? cardDetails.filter((c) => !c.auto_paid_detected && c.item_status !== "paid").reduce((sum, c) => sum + Number(c.statement_amount || 0), 0)
        : 0;
      const allDirectPaid = totalBatch > 0 && remainingUnpaid === 0;
      const effectiveStatus = allDirectPaid ? "completed" : (saved?.status || "missing_batch");
      const bankBal = raw.source_bank ? balById.get(raw.source_bank.id) : null;
      const bankOwnBalance = bankBal ? Number(bankBal.own_balance || 0) : 0;
      const bankAvailableBalance = bankBal ? Number(bankBal.available_balance || 0) : 0;
      const bankYieldBalance = Math.max(0, bankAvailableBalance - bankOwnBalance);
      const exactShortfall = remainingUnpaid > 0 ? Math.max(0, Math.round(remainingUnpaid - bankOwnBalance)) : 0;
      const roundedShortfall = roundUpTopup(exactShortfall);

      clusters.push({
        cycle_id: saved?.id || null,
        cycle_month: cycleMonth,
        cluster_key: raw.cluster_key,
        cluster_name: clusterName,
        source_bank_id: raw.source_bank?.id || null,
        source_bank_name: raw.source_bank?.name || null,
        payment_due_day: raw.payment_due_day,
        due_date: raw.due_date,
        status: effectiveStatus,
        all_direct_paid: allDirectPaid,
        remaining_unpaid_amount: remainingUnpaid,
        total_amount: totalBatch,
        bank_own_balance: bankOwnBalance,
        bank_yield_balance: bankYieldBalance,
        bank_available_balance: bankAvailableBalance,
        exact_shortfall: exactShortfall,
        rounded_shortfall: roundedShortfall,
        funded_confirmed_at: saved?.funded_confirmed_at || null,
        completed_at: saved?.completed_at || null,
        last_notified_stage: saved?.last_notified_stage || null,
        cards: cardDetails,
      });
    }

    clusters.sort((a, b) => a.payment_due_day - b.payment_due_day || a.cluster_name.localeCompare(b.cluster_name));
    return clusters;
  }

  async function ensureCycleRow(env, cluster) {
    if (cluster.cycle_id) return cluster.cycle_id;
    const cycleId = crypto.randomUUID();
    await executeSqlTransaction(env, [
      {
        sql: `INSERT OR IGNORE INTO public.card_autopay_cycles
                (id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status, total_amount)
              VALUES ($1, $2, $3, $4, $5, $6, $7, 'missing_batch', 0)`,
        params: [
          cycleId,
          cluster.cycle_month,
          cluster.cluster_key,
          cluster.cluster_name,
          cluster.source_bank_id,
          cluster.payment_due_day,
          cluster.due_date,
        ],
      },
    ]);
    const rows = await queryPrimary(
      env,
      "SELECT id FROM public.card_autopay_cycles WHERE cycle_month = $1 AND cluster_key = $2 LIMIT 1",
      [cluster.cycle_month, cluster.cluster_key],
    );
    cluster.cycle_id = rows?.[0]?.id || cycleId;
    return cluster.cycle_id;
  }

  function formatCardLines(cards, { useDbFallback = false } = {}) {
    return cards.map((c) => {
      const amt = c.has_statement ? c.statement_amount : (useDbFallback ? c.utilized_debt_db : 0);
      if (amt > 0) {
        if (c.auto_paid_detected) {
          return `• *${c.card_name}*: *${fmtVnd(amt)}* ✅ _(Đã paid trực tiếp — không nhắc lại)_`;
        }
        const suffix = !c.has_statement && useDbFallback ? " _(dư nợ DB tạm tính)_" : "";
        return `• *${c.card_name}*: *${fmtVnd(amt)}*${suffix}`;
      }
      return `• *${c.card_name}*: \`0 ₫\` — _${ZERO_DEBT_NOTE}_`;
    });
  }

  function formatFundingCheckMessage(cluster, { isDueToday = false } = {}) {
    const header = isDueToday
      ? `🚨 *[HÔM NAY ĐẾN HẠN - ${cluster.due_date}] ${cluster.cluster_name}*`
      : `⏰ *[Nhắc trước 1 ngày - Hạn ${cluster.due_date}] ${cluster.cluster_name}*`;
    const missingBanner = cluster.status === "missing_batch"
      ? `\n⚠️ _Chưa nhập Batch sao kê kỳ \`${cluster.cycle_month}\` (đang hiển thị dư nợ DB để đối chiếu)._`
      : "";
    const cardLines = formatCardLines(cluster.cards, { useDbFallback: cluster.status === "missing_batch" });
    const bankLabel = cluster.source_bank_name || "Chưa gắn Bank nguồn";
    const lines = [
      header + missingBanner,
      ...cardLines,
      `──────────────`,
      `∑ *Tổng Batch cần trả:* *${fmtVnd(cluster.total_amount)}*`,
      `🏦 *Số dư riêng \`${bankLabel}\` (DB):* *${fmtVnd(cluster.bank_own_balance)}*`,
    ];
    if (cluster.bank_yield_balance > 0) {
      lines.push(`🌱 *Tiền đang trong Hũ:* *${fmtVnd(cluster.bank_yield_balance)}* (Tổng: ${fmtVnd(cluster.bank_available_balance)})`);
    }
    if (cluster.total_amount > 0) {
      if (cluster.exact_shortfall > 0) {
        lines.push(`⚠️ *Cần bổ sung vào \`${bankLabel}\`:*`);
        lines.push(`  • Thiếu thực tế: \`${fmtVnd(cluster.exact_shortfall)}\``);
        lines.push(`  • Làm tròn gợi ý nạp: *${fmtVnd(cluster.rounded_shortfall)}*`);
        if (cluster.bank_available_balance >= cluster.total_amount && cluster.bank_yield_balance > 0) {
          lines.push(`💡 _Tổng cả Hũ đã đủ — nhớ rút từ Hũ ra TK chính trước giờ Auto-Pay!_`);
        }
      } else {
        lines.push(`✅ *Số dư \`${bankLabel}\` đã đủ để Auto-Pay!*`);
      }
    } else {
      lines.push(`ℹ️ _Tổng Batch hiện là \`0 ₫\` — nếu kỳ này không phát sinh nợ hãy bấm nút bên dưới để 17:00 không nhắc lại._`);
    }
    const markup = {
      inline_keyboard: [
        [{ text: "✅ Đã đủ tiền ở TK thanh toán", callback_data: `autopay_funded:${cluster.cycle_id}` }],
        [
          { text: "⚪ Kỳ này không nợ (0đ)", callback_data: `autopay_skip:${cluster.cycle_id}` },
          { text: "🔄 Check lại số dư", callback_data: `autopay_refresh:${cluster.cycle_id}` },
        ],
      ],
    };
    return { text: lines.join("\n"), replyMarkup: markup };
  }

  function formatPreConditionMessage(cluster) {
    const cardLines = formatCardLines(cluster.cards, { useDbFallback: true });
    const text = [
      `📣 *[Pre-Condition T-10] Sắp đến hạn thanh toán (${cluster.due_date}): ${cluster.cluster_name}*`,
      `🏦 Bank nguồn dự kiến: *${cluster.source_bank_name || "Chưa gắn"}*`,
      ``,
      `Danh sách đầy đủ các thẻ trong cụm (kỳ \`${cluster.cycle_month}\`):`,
      ...cardLines,
      ``,
      `👉 Bạn hãy nhắn Gemini Agent nhập Batch sao kê cho cụm này (ví dụ: *"Lưu batch ${cluster.cluster_name} kỳ ${cluster.cycle_month}..."*) để hệ thống tự động đối chiếu số dư vào ngày ${addDaysIso(cluster.due_date, -1)}.`,
    ].join("\n");
    return {
      text,
      replyMarkup: {
        inline_keyboard: [[
          { text: "⚪ Kỳ này không nợ (0đ)", callback_data: `autopay_skip:${cluster.cycle_id}` },
        ]],
      },
    };
  }

  function format17hConfirmMessage(cluster) {
    const cardLines = formatCardLines(cluster.cards, { useDbFallback: false });
    const text = [
      `🕔 *[17:00 - Kiểm tra Auto-Pay] ${cluster.cluster_name} (${cluster.cycle_month})*`,
      `Ngân hàng đã quét auto-debit xong tất cả các thẻ chưa?`,
      ...cardLines,
      `──────────────`,
      `💸 Tổng trích từ *${cluster.source_bank_name || "Bank nguồn"}*: *${fmtVnd(cluster.total_amount)}*`,
      ``,
      `Bấm xác nhận bên dưới để tự động tạo các luồng giao dịch Repay (Bank → Thẻ) trong Turso DB:`,
    ].join("\n");
    return {
      text,
      replyMarkup: {
        inline_keyboard: [
          [{ text: "✅ Đã trả xong — Tạo luồng Txn Repay", callback_data: `autopay_exec:${cluster.cycle_id}` }],
          [{ text: "⏳ Chưa quét xong (Để sau)", callback_data: `autopay_snooze:${cluster.cycle_id}` }],
        ],
      },
    };
  }

  async function handleGetCycles(env, rawArgs) {
    const parsed = getCyclesSchema.safeParse(rawArgs || {});
    if (!parsed.success) throw new Error(`VALIDATION_ERROR: ${formatZodIssues(parsed.error)}`);
    const fromDueDate = parsed.data.from_due_date || (!parsed.data.cycle_month && !parsed.data.due_date ? getVnDateParts().isoDate : null);
    const cycleMonth = parsed.data.due_date?.slice(0, 7) || parsed.data.cycle_month || null;
    let clusters = cycleMonth
      ? await discoverCardClusters(env, cycleMonth)
      : (await discoverUpcomingClusters(env, null, new Date(), fromDueDate)).clusters;
    if (parsed.data.due_date) {
      clusters = clusters.filter((cluster) => cluster.due_date === parsed.data.due_date);
    }
    if (parsed.data.cluster_filter) {
      const f = normText(parsed.data.cluster_filter);
      clusters = clusters.filter((c) =>
        normText(c.cluster_name).includes(f)
        || normText(c.source_bank_name || "").includes(f)
        || c.cards.some((card) => normText(card.card_name).includes(f))
      );
    }
    return {
      cycle_month: cycleMonth,
      due_date: parsed.data.due_date || null,
      from_due_date: fromDueDate,
      cluster_count: clusters.length,
      clusters,
    };
  }

  async function handleUpsertBatch(env, rawArgs) {
    const parsed = upsertBatchSchema.safeParse(rawArgs || {});
    if (!parsed.success) throw new Error(`VALIDATION_ERROR: ${formatZodIssues(parsed.error)}`);
    const input = parsed.data;
    const cycleMonth = input.due_date?.slice(0, 7) || input.cycle_month || getVnDateParts().cycleMonth;
    const clusters = await discoverCardClusters(env, cycleMonth);

    const rootCardName = String(input.account_name || input.card_name || "").trim();
    const rootCardId = String(input.card_account_id || "").trim();
    const rootAmount = input.statement_amount ?? input.amount;
    const rawItems = [...(input.items || []), ...(input.entries || []), ...(input.cards || [])];
    if (!rawItems.length && (rootCardName || rootCardId) && rootAmount !== undefined) {
      rawItems.push({
        ...(rootCardId ? { card_account_id: rootCardId } : { card_name: rootCardName }),
        statement_amount: rootAmount,
      });
    }
    if (!rawItems.length && (input.cluster_key || rootCardName || rootCardId)) {
      throw new Error("VALIDATION_ERROR: statement_amount: Required for single-card root shorthand; or provide items/entries/cards");
    }
    if (!rawItems.length) {
      throw new Error("VALIDATION_ERROR: items: Required (or entries/cards); alternative root fields: account_name/card_account_id + statement_amount");
    }

    const resolvedItems = [];
    let matchedCluster = input.cluster_key
      ? clusters.find((cluster) => cluster.cluster_key === input.cluster_key) || null
      : null;
    if (input.cluster_key && !matchedCluster) {
      throw new Error(`Cluster not found for cycle ${cycleMonth}: ${input.cluster_key}`);
    }
    for (const item of rawItems) {
      const wantedName = normText(item.card_name || item.account_name);
      const wantedId = String(item.card_account_id || "").trim();
      const amount = item.statement_amount ?? item.amount;
      if ((!wantedName && !wantedId) || amount === undefined) {
        throw new Error("VALIDATION_ERROR: each item requires card_name/account_name/card_account_id and amount/statement_amount");
      }
      let foundCard = null;
      let foundCluster = null;
      for (const cl of matchedCluster ? [matchedCluster] : clusters) {
        const exact = cl.cards.find((c) =>
          (wantedId && String(c.card_account_id) === wantedId)
          || (wantedName && normText(c.card_name) === wantedName));
        const partial = exact || (wantedName
          ? cl.cards.find((c) => normText(c.card_name).includes(wantedName))
          : null);
        if (partial) {
          foundCard = partial;
          foundCluster = cl;
          break;
        }
      }
      if (!foundCard || !foundCluster) {
        throw new Error(`Card not found or missing payment_due_day: ${item.card_name || item.account_name || item.card_account_id}`);
      }
      if (!matchedCluster) matchedCluster = foundCluster;
      else if (matchedCluster.cluster_key !== foundCluster.cluster_key) {
        throw new Error(`Cards belong to different clusters (${matchedCluster.cluster_name} vs ${foundCluster.cluster_name}). Submit one cluster per batch.`);
      }
      resolvedItems.push({ card_account_id: foundCard.card_account_id, card_name: foundCard.card_name, amount: Number(amount) });
    }
    if (input.due_date && matchedCluster.due_date !== input.due_date) {
      throw new Error(`DUE_DATE_MISMATCH: ${matchedCluster.cluster_name} resolves to ${matchedCluster.due_date}, not ${input.due_date}`);
    }

    let sourceBankId = matchedCluster.source_bank_id;
    let sourceBankName = matchedCluster.source_bank_name;
    const sourceBankRef = input.source_bank_name || input.source_account_name || input.source_account || null;
    if (input.source_bank_id || sourceBankRef) {
      const bRows = await queryPrimary(
        env,
        `SELECT id, name
         FROM public.accounts
         WHERE type = 'bank' AND is_active = 1
           AND (($1 <> '' AND CAST(id AS TEXT) = $1) OR ($2 <> '' AND LOWER(name) = LOWER(TRIM($2))))
         LIMIT 1`,
        [input.source_bank_id || "", sourceBankRef || ""],
      );
      if (!bRows.length) throw new Error(`Source bank not found: ${input.source_bank_id || sourceBankRef}`);
      sourceBankId = bRows[0].id;
      sourceBankName = bRows[0].name;
    }

    const amountByCardId = new Map(resolvedItems.map((i) => [i.card_account_id, i.amount]));
    const fullClusterItems = matchedCluster.cards.map((c) => {
      const amt = amountByCardId.has(c.card_account_id) ? amountByCardId.get(c.card_account_id) : 0;
      return {
        card_account_id: c.card_account_id,
        card_name: c.card_name,
        statement_amount: amt,
        zero_debt_reminder: amt <= 0 ? ZERO_DEBT_NOTE : null,
      };
    });
    const totalAmount = fullClusterItems.reduce((sum, i) => sum + i.statement_amount, 0);
    const exactShortfall = Math.max(0, Math.round(totalAmount - matchedCluster.bank_own_balance));
    const roundedShortfall = roundUpTopup(exactShortfall);

    if (input.confirm !== true) {
      return {
        status: "confirmation_required",
        cycle_month: cycleMonth,
        cluster_key: matchedCluster.cluster_key,
        cluster_name: matchedCluster.cluster_name,
        due_date: matchedCluster.due_date,
        source_bank_name: sourceBankName,
        total_amount: totalAmount,
        bank_own_balance: matchedCluster.bank_own_balance,
        exact_shortfall: exactShortfall,
        rounded_shortfall: roundedShortfall,
        items: fullClusterItems,
        warning: "No data changed. Review items (all cluster cards included), then repeat with confirm=true.",
      };
    }

    await assertPrimaryWritable(env);
    await ensureAutopayTables(env);
    const cycleId = matchedCluster.cycle_id || crypto.randomUUID();
    const statements = [
      {
        sql: `INSERT INTO public.card_autopay_cycles
                (id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status, total_amount, notes, updated_at)
              VALUES ($1, $2, $3, $4, $5, $6, $7, 'batch_ready', $8, $9, datetime('now'))
              ON CONFLICT(cycle_month, cluster_key) DO UPDATE SET
                cluster_name = excluded.cluster_name,
                source_bank_id = excluded.source_bank_id,
                payment_due_day = excluded.payment_due_day,
                due_date = excluded.due_date,
                total_amount = excluded.total_amount,
                status = CASE WHEN card_autopay_cycles.status = 'completed' THEN 'completed' ELSE 'batch_ready' END,
                notes = COALESCE(excluded.notes, card_autopay_cycles.notes),
                updated_at = datetime('now')`,
        params: [
          cycleId,
          cycleMonth,
          matchedCluster.cluster_key,
          matchedCluster.cluster_name,
          sourceBankId,
          matchedCluster.payment_due_day,
          matchedCluster.due_date,
          totalAmount,
          input.notes || null,
        ],
      },
    ];

    const existingRow = await queryPrimary(
      env,
      "SELECT id FROM public.card_autopay_cycles WHERE cycle_month = $1 AND cluster_key = $2 LIMIT 1",
      [cycleMonth, matchedCluster.cluster_key],
    );
    const effectiveCycleId = existingRow?.[0]?.id || cycleId;

    for (const item of fullClusterItems) {
      statements.push({
        sql: `INSERT INTO public.card_autopay_items
                (id, cycle_id, card_account_id, statement_amount, status)
              VALUES ($1, $2, $3, $4, $5)
              ON CONFLICT(cycle_id, card_account_id) DO UPDATE SET
                statement_amount = excluded.statement_amount,
                status = CASE WHEN card_autopay_items.status = 'paid' THEN 'paid' ELSE excluded.status END`,
        params: [
          crypto.randomUUID(),
          effectiveCycleId,
          item.card_account_id,
          item.statement_amount,
          item.statement_amount > 0 ? "pending" : "skipped",
        ],
      });
    }
    await executeSqlTransaction(env, statements);

    return {
      status: "saved",
      cycle_id: effectiveCycleId,
      cycle_month: cycleMonth,
      cluster_key: matchedCluster.cluster_key,
      cluster_name: matchedCluster.cluster_name,
      due_date: matchedCluster.due_date,
      source_bank_name: sourceBankName,
      total_amount: totalAmount,
      exact_shortfall: exactShortfall,
      rounded_shortfall: roundedShortfall,
      items: fullClusterItems,
    };
  }

  async function resolveDefaultChatId(env) {
    if (env?.TELEGRAM_CHAT_ID) return String(env.TELEGRAM_CHAT_ID).trim();
    const rows = await queryPrimary(
      env,
      "SELECT chat_id FROM public.telegram_sessions ORDER BY updated_at DESC LIMIT 1",
    ).catch(() => []);
    return rows?.[0]?.chat_id ? String(rows[0].chat_id) : null;
  }

  async function runAutopayCron(env, { stage = "08h", now = new Date() } = {}) {
    if (!env?.TELEGRAM_BOT_TOKEN) return { status: "skipped", reason: "TELEGRAM_BOT_TOKEN missing" };
    const chatId = await resolveDefaultChatId(env);
    if (!chatId) return { status: "skipped", reason: "No Telegram chat_id found" };
    await assertPrimaryWritable(env);
    await ensureAutopayTables(env);

    const vn = getVnDateParts(now);
    const todayIso = vn.isoDate;
    const tomorrowIso = addDaysIso(todayIso, 1);
    const in10DaysIso = addDaysIso(todayIso, 10);
    const targetMonths = Array.from(new Set([
      todayIso.slice(0, 7),
      tomorrowIso.slice(0, 7),
      in10DaysIso.slice(0, 7),
    ]));

    const allClusters = [];
    for (const m of targetMonths) {
      allClusters.push(...(await discoverCardClusters(env, m)));
    }

    const sent = [];
    for (const cluster of allClusters) {
      if (stage === "08h") {
        // Pre-condition T-10
        if (cluster.due_date === in10DaysIso && cluster.status === "missing_batch") {
          await ensureCycleRow(env, cluster);
          const msg = formatPreConditionMessage(cluster);
          await sendTgText(env, chatId, msg.text, msg.replyMarkup);
          await executeSqlTransaction(env, [{
            sql: "UPDATE public.card_autopay_cycles SET last_notified_stage = 'T-10', updated_at = datetime('now') WHERE id = $1",
            params: [cluster.cycle_id],
          }]);
          sent.push({ stage: "T-10", cluster: cluster.cluster_name, due_date: cluster.due_date });
          continue;
        }
        // Funding check T-1 & T-0
        const isTomorrow = cluster.due_date === tomorrowIso;
        const isToday = cluster.due_date === todayIso;
        if ((isTomorrow || isToday) && !["funded_ready", "skipped_zero", "completed"].includes(cluster.status)) {
          await ensureCycleRow(env, cluster);
          const msg = formatFundingCheckMessage(cluster, { isDueToday: isToday });
          await sendTgText(env, chatId, msg.text, msg.replyMarkup);
          const stageTag = isToday ? "T-0_08H" : "T-1_08H";
          await executeSqlTransaction(env, [{
            sql: "UPDATE public.card_autopay_cycles SET last_notified_stage = $1, updated_at = datetime('now') WHERE id = $2",
            params: [stageTag, cluster.cycle_id],
          }]);
          sent.push({ stage: stageTag, cluster: cluster.cluster_name, due_date: cluster.due_date });
        }
      } else if (stage === "17h") {
        if (cluster.due_date === todayIso && ["funded_ready", "batch_ready"].includes(cluster.status)) {
          await ensureCycleRow(env, cluster);
          const msg = format17hConfirmMessage(cluster);
          await sendTgText(env, chatId, msg.text, msg.replyMarkup);
          await executeSqlTransaction(env, [{
            sql: "UPDATE public.card_autopay_cycles SET last_notified_stage = 'T-0_17H', updated_at = datetime('now') WHERE id = $1",
            params: [cluster.cycle_id],
          }]);
          sent.push({ stage: "T-0_17H", cluster: cluster.cluster_name, due_date: cluster.due_date });
        }
      }
    }
    return { status: "ok", stage, today: todayIso, sent_count: sent.length, sent };
  }

  async function handleAutopayCallback(env, { chatId, msgId, data, loadTgSession, saveTgSession }) {
    await ensureAutopayTables(env);
    const parts = String(data || "").split(":");
    const action = parts[0];

    if (action === "autopay_home") {
      const navScope = parts[1] === "UPCOMING" ? null : (parts[1] || null);
      const home = await formatAutopayOverviewCard(env, navScope);
      await editTgText(env, chatId, msgId, home.text, home.replyMarkup);
      return;
    }

    if (action === "autopay_view") {
      const navScope = parts[1] === "UPCOMING" ? null : (parts[1] || null);
      const idx = Number(parts[2]);
      const { clusters } = await discoverUpcomingClusters(env, navScope);
      const cluster = clusters[idx];
      if (!cluster) {
        await editTgText(env, chatId, msgId, "⚠️ Không tìm thấy cụm thẻ này.");
        return;
      }
      await ensureCycleRow(env, cluster);
      const detail = formatClusterDetailCard(cluster);
      await editTgText(env, chatId, msgId, detail.text, detail.replyMarkup);
      return;
    }

    if (action === "autopay_wiz_cancel") {
      if (loadTgSession && saveTgSession) {
        const session = await loadTgSession(env, chatId);
        await saveTgSession(env, chatId, session.history || [], null);
      }
      await editTgText(env, chatId, msgId, "❎ Đã dừng phiên nhập Batch.");
      return;
    }

    if (action === "autopay_wiz_zero" || action === "autopay_wiz_db") {
      if (!loadTgSession || !saveTgSession) return;
      const session = await loadTgSession(env, chatId);
      const wiz = session?.pending_action;
      if (!wiz || wiz.type !== "autopay_input") {
        await editTgText(env, chatId, msgId, "⚠️ Phiên nhập Batch đã hết hạn. Gõ `/autopay` để mở lại.");
        return;
      }
      const card = wiz.cards[wiz.idx];
      const amount = action === "autopay_wiz_db" ? Number(card.utilized_debt_db || 0) : 0;
      await advanceWizardStep(env, { chatId, msgId, amount, session, saveTgSession });
      return;
    }

    if (action === "autopay_wiz_next") {
      const navScope = parts[1] === "UPCOMING" ? null : (parts[1] || null);
      const { displayLabel, clusters } = await discoverUpcomingClusters(env, navScope);
      const nextMissing = clusters.find((c) => c.status === "missing_batch");
      if (!nextMissing) {
        const home = formatAutopayHomeCard(clusters, displayLabel, navScope || "UPCOMING");
        await editTgText(env, chatId, msgId, `🎉 *Tất cả cụm thẻ sắp tới (${displayLabel}) đã được xử lý!*\n\n${home.text}`, home.replyMarkup);
        return;
      }
      await ensureCycleRow(env, nextMissing);
      const wiz = {
        type: "autopay_input",
        cycle_id: nextMissing.cycle_id,
        cycle_month: nextMissing.cycle_month,
        cluster_key: nextMissing.cluster_key,
        cluster_name: nextMissing.cluster_name,
        idx: 0,
        amounts: {},
        msg_id: msgId,
        cards: nextMissing.cards.map((c) => ({
          card_account_id: c.card_account_id,
          card_name: c.card_name,
          utilized_debt_db: c.utilized_debt_db,
        })),
      };
      if (loadTgSession && saveTgSession) {
        const session = await loadTgSession(env, chatId);
        await saveTgSession(env, chatId, session.history || [], wiz);
      }
      const stepUi = formatWizardStepPrompt(wiz);
      await editTgText(env, chatId, msgId, stepUi.text, stepUi.replyMarkup);
      return;
    }

    if (action === "autopay_input") {
      const cycleId = parts[1];
      const cycleRows = await queryPrimary(env, "SELECT * FROM public.card_autopay_cycles WHERE id = $1 LIMIT 1", [cycleId]);
      if (!cycleRows.length) {
        await editTgText(env, chatId, msgId, "⚠️ Không tìm thấy chu kỳ thanh toán này trong DB.");
        return;
      }
      const clusters = await discoverCardClusters(env, cycleRows[0].cycle_month);
      const cluster = clusters.find((c) => c.cycle_id === cycleId || c.cluster_key === cycleRows[0].cluster_key);
      if (!cluster) {
        await editTgText(env, chatId, msgId, "⚠️ Không tìm thấy cụm thẻ.");
        return;
      }
      const wiz = {
        type: "autopay_input",
        cycle_id: cycleId,
        cycle_month: cluster.cycle_month,
        cluster_key: cluster.cluster_key,
        cluster_name: cluster.cluster_name,
        idx: 0,
        amounts: {},
        msg_id: msgId,
        cards: cluster.cards.map((c) => ({
          card_account_id: c.card_account_id,
          card_name: c.card_name,
          utilized_debt_db: c.utilized_debt_db,
        })),
      };
      if (loadTgSession && saveTgSession) {
        const session = await loadTgSession(env, chatId);
        await saveTgSession(env, chatId, session.history || [], wiz);
      }
      const stepUi = formatWizardStepPrompt(wiz);
      await editTgText(env, chatId, msgId, stepUi.text, stepUi.replyMarkup);
      return;
    }

    const cycleId = parts[1];
    if (!cycleId) return;

    const cycleRows = await queryPrimary(env, "SELECT * FROM public.card_autopay_cycles WHERE id = $1 LIMIT 1", [cycleId]);
    if (!cycleRows.length) {
      await editTgText(env, chatId, msgId, "⚠️ Không tìm thấy chu kỳ thanh toán này trong DB.");
      return;
    }
    const cycleRow = cycleRows[0];

    if (action === "autopay_funded") {
      await executeSqlTransaction(env, [{
        sql: "UPDATE public.card_autopay_cycles SET status = 'funded_ready', funded_confirmed_at = datetime('now'), updated_at = datetime('now') WHERE id = $1",
        params: [cycleId],
      }]);
      await editTgText(
        env,
        chatId,
        msgId,
        `✅ *Đã đánh dấu đủ tiền ở TK thanh toán:* *${cycleRow.cluster_name}* (\`${cycleRow.cycle_month}\`)\n⏳ Tạm lưu trạng thái chờ đến *17:00 chiều ngày ${cycleRow.due_date}* để xác nhận Auto-Pay và tạo luồng Txn Repay.`,
      );
      return;
    }

    if (action === "autopay_skip") {
      await executeSqlTransaction(env, [{
        sql: "UPDATE public.card_autopay_cycles SET status = 'skipped_zero', updated_at = datetime('now') WHERE id = $1",
        params: [cycleId],
      }]);
      if (loadTgSession && saveTgSession) {
        const session = await loadTgSession(env, chatId);
        if (session?.pending_action?.type === "autopay_input") {
          await saveTgSession(env, chatId, session.history || [], null);
        }
      }
      await editTgText(
        env,
        chatId,
        msgId,
        `⚪ *Đã đánh dấu kỳ này không nợ (0đ):* *${cycleRow.cluster_name}* (\`${cycleRow.cycle_month}\`)\n🔕 Tin nhắn nhắc lúc 17:00 chiều sẽ không hiển thị cho cụm này.`,
        {
          inline_keyboard: [[
            { text: "➡️ Cụm 0đ tiếp theo", callback_data: `autopay_wiz_next:${cycleRow.cycle_month}` },
            { text: "⬅️ Tất cả cụm", callback_data: `autopay_home:${cycleRow.cycle_month}` },
          ]],
        },
      );
      return;
    }

    if (action === "autopay_snooze") {
      await editTgText(
        env,
        chatId,
        msgId,
        `⏳ *Đã tạm hoãn hạch toán:* *${cycleRow.cluster_name}* (\`${cycleRow.cycle_month}\`)\nKhi nào ngân hàng quét xong bạn bấm nút bên dưới hoặc gõ \`/autopay\`.`,
        {
          inline_keyboard: [[
            { text: "✅ Đã trả xong — Tạo luồng Txn Repay", callback_data: `autopay_exec:${cycleId}` },
          ]],
        },
      );
      return;
    }

    if (action === "autopay_refresh") {
      const clusters = await discoverCardClusters(env, cycleRow.cycle_month);
      const found = clusters.find((c) => c.cycle_id === cycleId || c.cluster_key === cycleRow.cluster_key);
      if (!found) {
        await editTgText(env, chatId, msgId, "⚠️ Không tải lại được dữ liệu cụm thẻ.");
        return;
      }
      const isDueToday = found.due_date === getVnDateParts().isoDate;
      const refreshed = formatFundingCheckMessage(found, { isDueToday });
      await editTgText(env, chatId, msgId, `${refreshed.text}\n\n_🔄 Đã cập nhật số dư lúc ${new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(11, 16)} VN_`, refreshed.replyMarkup);
      return;
    }

    if (action === "autopay_exec") {
      if (cycleRow.status === "completed") {
        await editTgText(env, chatId, msgId, `✅ Cụm *${cycleRow.cluster_name}* (\`${cycleRow.cycle_month}\`) đã được hạch toán Repay trước đó rồi.`);
        return;
      }
      const clusters = await discoverCardClusters(env, cycleRow.cycle_month);
      const cluster = clusters.find((c) => c.cycle_id === cycleId || c.cluster_key === cycleRow.cluster_key);
      if (!cluster || !cluster.source_bank_name) {
        await editTgText(env, chatId, msgId, "⚠️ Thiếu thông tin Bank nguồn để tạo luồng giao dịch Repay.");
        return;
      }
      const payableCards = cluster.cards.filter((c) => c.statement_amount > 0 && !c.bank_out_txn_id);
      if (!payableCards.length) {
        await executeSqlTransaction(env, [{
          sql: "UPDATE public.card_autopay_cycles SET status = 'completed', completed_at = datetime('now'), updated_at = datetime('now') WHERE id = $1",
          params: [cycleId],
        }]);
        await editTgText(env, chatId, msgId, `✅ Không còn thẻ nào cần tạo giao dịch cho *${cluster.cluster_name}* (\`${cluster.cycle_month}\`). Đã đánh dấu hoàn tất!`);
        return;
      }

      await editTgText(env, chatId, msgId, `⏳ Đang tạo ${payableCards.length * 2} giao dịch Repay (Bank → Thẻ) trên Turso Live DB...`);
      const receiptLines = [];
      for (const card of payableCards) {
        const outLeg = await submitRepayLeg(env, {
          account_name: cluster.source_bank_name,
          type: "expense",
          amount: card.statement_amount,
          category_name: "Internal Transfer",
          notes: `Auto-pay thanh toán thẻ ${card.card_name} kỳ ${cluster.cycle_month}`,
        });
        const inLeg = await submitRepayLeg(env, {
          account_name: card.card_name,
          type: "income",
          amount: card.statement_amount,
          category_name: "Internal Transfer",
          notes: `Từ ${cluster.source_bank_name} thanh toán sao kê kỳ ${cluster.cycle_month}`,
        });
        await executeSqlTransaction(env, [{
          sql: `UPDATE public.card_autopay_items
                SET status = 'paid', bank_out_txn_id = $1, card_in_txn_id = $2
                WHERE cycle_id = $3 AND card_account_id = $4`,
          params: [outLeg.id, inLeg.id, cycleId, card.card_account_id],
        }]);
        receiptLines.push(`• *${card.card_name}* (${fmtVnd(card.statement_amount)})\n  ↳ Bank Out: \`${outLeg.id}\`\n  ↳ Card In: \`${inLeg.id}\``);
      }

      await executeSqlTransaction(env, [{
        sql: "UPDATE public.card_autopay_cycles SET status = 'completed', completed_at = datetime('now'), updated_at = datetime('now') WHERE id = $1",
        params: [cycleId],
      }]);

      const zeroCards = cluster.cards.filter((c) => c.statement_amount <= 0);
      const zeroLines = zeroCards.map((c) => `• *${c.card_name}*: \`0 ₫\` — _${ZERO_DEBT_NOTE}_`);
      const summary = [
        `✅ *Đã tạo xong luồng Repay cho ${cluster.cluster_name} (${cluster.cycle_month}):*`,
        ...receiptLines,
        ...(zeroLines.length ? ["", ...zeroLines] : []),
        ``,
        `_⚡ Fast-Path Auto-Pay (0 token)_`,
      ].join("\n");
      await editTgText(env, chatId, msgId, summary);
    }
  }

  function parseVndInput(raw) {
    const cleaned = String(raw || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!cleaned) return null;
    if (/^(0|0đ|0d|khong|không|no|skip)$/.test(cleaned)) return 0;
    const trMatch = cleaned.match(/^(\d+(?:[.,]\d+)?)tr(?:(\d+))?$/);
    if (trMatch) {
      const base = Number(trMatch[1].replace(",", ".")) * 1000000;
      const tail = trMatch[2] ? Number(trMatch[2].padEnd(3, "0").slice(0, 3)) * 1000 : 0;
      return Math.round(base + tail);
    }
    const kMatch = cleaned.match(/^(\d+(?:[.,]\d+)?)k$/);
    if (kMatch) {
      return Math.round(Number(kMatch[1].replace(",", ".")) * 1000);
    }
    const digits = cleaned.replace(/[.,₫đd]/g, "");
    if (/^\d+$/.test(digits)) return Number(digits);
    return null;
  }

  function formatAutopayHomeCard(clusters, displayLabel, navScope = "UPCOMING") {
    if (!clusters.length) {
      return {
        text: `ℹ️ Không tìm thấy cụm thẻ nào có \`payment_due_day\` trong kỳ \`${displayLabel}\`.`,
        replyMarkup: null,
      };
    }
    const counts = {
      missing: clusters.filter((c) => c.status === "missing_batch").length,
      ready: clusters.filter((c) => c.status === "batch_ready").length,
      funded: clusters.filter((c) => c.status === "funded_ready").length,
      skipped: clusters.filter((c) => c.status === "skipped_zero").length,
      done: clusters.filter((c) => c.status === "completed").length,
    };
    const totalPendingAmt = clusters
      .filter((c) => c.status !== "completed" && c.status !== "skipped_zero")
      .reduce((s, c) => s + Number(c.total_amount || 0), 0);
    const shortIcon = {
      missing_batch: "📝",
      batch_ready: "📦",
      funded_ready: "✅",
      skipped_zero: "⚪",
      completed: "🎉",
    };

    const text = [
      `💳 *Auto-Pay Dashboard — ${displayLabel}*`,
      `────────────────────`,
      `📊 Tổng: *${clusters.length} cụm thẻ sắp tới hạn*`,
      `• 📝 Chưa nhập Batch: *${counts.missing}* | 📦 Đã nhập: *${counts.ready}*`,
      `• ✅ Đủ tiền: *${counts.funded}* | ⚪ Không nợ: *${counts.skipped}* | 🎉 Xong: *${counts.done}*`,
      `💰 Tổng Batch chờ trả: *${fmtVnd(totalPendingAmt)}*`,
      ``,
      `👇 *Chọn 1 cụm thẻ để xem chi tiết & thao tác:*`,
    ].join("\n");

    const rows = [];
    for (let i = 0; i < clusters.length; i += 2) {
      const row = [];
      for (const offset of [0, 1]) {
        const cl = clusters[i + offset];
        if (!cl) break;
        const icon = shortIcon[cl.status] || "📝";
        const dm = `${cl.due_date.slice(8, 10)}/${cl.due_date.slice(5, 7)}`;
        const shortName = cl.cluster_name.replace(/^Cụm \d+ thẻ /i, "").slice(0, 14);
        row.push({
          text: `${icon} ${dm}•${shortName}`,
          callback_data: `autopay_view:${navScope}:${i + offset}`,
        });
      }
      if (row.length) rows.push(row);
    }
    if (counts.missing > 0) {
      rows.push([{ text: `➕ Nhập Batch nhanh (${counts.missing} cụm chưa nhập)`, callback_data: `autopay_wiz_next:${navScope}` }]);
    }
    return { text, replyMarkup: { inline_keyboard: rows } };
  }

  function formatClusterDetailCard(cluster) {
    const statusLabel = {
      missing_batch: "📝 Chưa nhập Batch",
      batch_ready: "📦 Đã nhập Batch",
      funded_ready: "✅ Đã đủ tiền (chờ 17h)",
      skipped_zero: "⚪ Kỳ này không nợ (0đ)",
      completed: "🎉 Đã tất toán xong",
    }[cluster.status] || cluster.status;

    const cardLines = formatCardLines(cluster.cards, { useDbFallback: cluster.status === "missing_batch" });
    const bankLabel = cluster.source_bank_name || "Chưa gắn Bank";
    const lines = [
      `💳 *${cluster.cluster_name}*`,
      `📅 Hạn TT: *${cluster.due_date}* • Trạng thái: *${statusLabel}*`,
      `────────────────────`,
      ...cardLines,
      `────────────────────`,
      `∑ *Tổng Batch:* *${fmtVnd(cluster.total_amount)}*`,
      `🏦 *Số dư riêng \`${bankLabel}\`:* *${fmtVnd(cluster.bank_own_balance)}*`,
    ];
    if (cluster.bank_yield_balance > 0) {
      lines.push(`🌱 *Hũ sinh lời:* *${fmtVnd(cluster.bank_yield_balance)}* (Tổng: ${fmtVnd(cluster.bank_available_balance)})`);
    }
    if (cluster.total_amount > 0) {
      if (cluster.exact_shortfall > 0) {
        lines.push(`⚠️ *Thiếu thực tế:* \`${fmtVnd(cluster.exact_shortfall)}\` → *Nạp tròn:* *${fmtVnd(cluster.rounded_shortfall)}*`);
      } else {
        lines.push(`✅ *Số dư \`${bankLabel}\` đã đủ!*`);
      }
    }

    const kb = [
      [{ text: "✏️ Nhập / Sửa Batch cho cụm này", callback_data: `autopay_input:${cluster.cycle_id}` }],
      [
        { text: "✅ Đủ tiền TK", callback_data: `autopay_funded:${cluster.cycle_id}` },
        { text: "⚪ Không nợ (0đ)", callback_data: `autopay_skip:${cluster.cycle_id}` },
      ],
    ];
    if (cluster.total_amount > 0 && cluster.status !== "completed") {
      kb.push([{ text: "💳 Đã trả xong — Tạo luồng Txn Repay", callback_data: `autopay_exec:${cluster.cycle_id}` }]);
    }
    kb.push([
      { text: "🔄 Check số dư", callback_data: `autopay_refresh:${cluster.cycle_id}` },
      { text: "⬅️ Tất cả cụm", callback_data: `autopay_home:${cluster.cycle_month}` },
    ]);
    return { text: lines.join("\n"), replyMarkup: { inline_keyboard: kb } };
  }

  function formatWizardStepPrompt(wiz) {
    const card = wiz.cards[wiz.idx];
    const doneLines = wiz.cards.slice(0, wiz.idx).map((c) => {
      const a = Number(wiz.amounts[c.card_account_id] || 0);
      return `  ✓ ${c.card_name}: *${fmtVnd(a)}*`;
    });
    const text = [
      `✏️ *Nhập Batch — ${wiz.cluster_name}* (\`${wiz.cycle_month}\`)`,
      `📌 Đang nhập thẻ *${wiz.idx + 1}/${wiz.cards.length}*: *${card.card_name}*`,
      ...(doneLines.length ? ["", ...doneLines] : []),
      ``,
      `📊 Dư nợ DB tạm tính: *${fmtVnd(card.utilized_debt_db || 0)}*`,
      `👉 *Nhắn số tiền cần trả* (VD: \`3000000\`, \`3tr\`, \`500k\`, hoặc \`0\`), hoặc bấm nút bên dưới:`,
    ].join("\n");

    const row1 = [{ text: "⚪ Dư nợ = 0 ₫", callback_data: "autopay_wiz_zero" }];
    if (Number(card.utilized_debt_db || 0) > 0) {
      row1.push({ text: `📋 Lấy DB (${fmtVnd(card.utilized_debt_db)})`, callback_data: "autopay_wiz_db" });
    }
    return {
      text,
      replyMarkup: {
        inline_keyboard: [
          row1,
          [
            { text: "⚪ Cả cụm không nợ (0đ)", callback_data: `autopay_skip:${wiz.cycle_id}` },
            { text: "❌ Dừng nhập", callback_data: "autopay_wiz_cancel" },
          ],
        ],
      },
    };
  }

  async function finalizeWizardBatch(env, wiz, chatId, msgId, saveTgSession, sessionHistory) {
    const items = wiz.cards.map((c) => ({
      card_name: c.card_name,
      amount: Number(wiz.amounts[c.card_account_id] || 0),
    }));
    const total = items.reduce((s, i) => s + i.amount, 0);
    await handleUpsertBatch(env, {
      cycle_month: wiz.cycle_month,
      items,
      confirm: true,
    });
    if (total === 0) {
      await executeSqlTransaction(env, [{
        sql: "UPDATE public.card_autopay_cycles SET status = 'skipped_zero', updated_at = datetime('now') WHERE id = $1",
        params: [wiz.cycle_id],
      }]);
    }
    await saveTgSession(env, chatId, sessionHistory, null);
    const clusters = await discoverCardClusters(env, wiz.cycle_month);
    const updated = clusters.find((c) => c.cycle_id === wiz.cycle_id || c.cluster_key === wiz.cluster_key);
    if (!updated) {
      await editTgText(env, chatId, msgId, `✅ Đã lưu Batch cho *${wiz.cluster_name}* (\`${fmtVnd(total)}\`).`);
      return;
    }
    const cardView = formatClusterDetailCard(updated);
    const remainingMissing = clusters.filter((c) => c.status === "missing_batch").length;
    if (remainingMissing > 0 && cardView.replyMarkup?.inline_keyboard) {
      cardView.replyMarkup.inline_keyboard.push([
        { text: `➡️ Nhập cụm 0đ tiếp theo (còn ${remainingMissing})`, callback_data: `autopay_wiz_next:${wiz.cycle_month}` },
      ]);
    }
    await editTgText(env, chatId, msgId, `✅ *Đã lưu Batch thành công!*\n\n${cardView.text}`, cardView.replyMarkup);
  }

  async function advanceWizardStep(env, { chatId, msgId, amount, session, saveTgSession }) {
    const wiz = session?.pending_action;
    if (!wiz || wiz.type !== "autopay_input") return false;
    const card = wiz.cards[wiz.idx];
    const nextAmounts = { ...(wiz.amounts || {}), [card.card_account_id]: amount };
    const nextIdx = wiz.idx + 1;
    const targetMsgId = msgId || wiz.msg_id;
    if (nextIdx >= wiz.cards.length) {
      await finalizeWizardBatch(env, { ...wiz, amounts: nextAmounts }, chatId, targetMsgId, saveTgSession, session.history || []);
      return true;
    }
    const nextWiz = { ...wiz, idx: nextIdx, amounts: nextAmounts, msg_id: targetMsgId };
    await saveTgSession(env, chatId, session.history || [], nextWiz);
    const stepUi = formatWizardStepPrompt(nextWiz);
    await editTgText(env, chatId, targetMsgId, stepUi.text, stepUi.replyMarkup);
    return true;
  }

  async function handleAutopayTextInput(env, { chatId, text, session, saveTgSession }) {
    const wiz = session?.pending_action;
    if (!wiz || wiz.type !== "autopay_input") return false;
    const norm = String(text || "").trim().toLowerCase();
    if (/^(huỷ|hủy|huy|cancel|dừng|dung|thôi|thoi)$/i.test(norm)) {
      await saveTgSession(env, chatId, session.history || [], null);
      await sendTgText(env, chatId, "❎ Đã dừng nhập Batch.");
      return true;
    }
    const parsedAmt = parseVndInput(text);
    if (parsedAmt === null) {
      await sendTgText(env, chatId, `⚠️ Chưa nhận diện được số tiền \`${text}\`. Hãy nhập số (VD: \`3000000\`, \`3tr\`, \`500k\`, \`0\`) hoặc bấm nút bên trên.`);
      return true;
    }
    await advanceWizardStep(env, { chatId, msgId: wiz.msg_id, amount: parsedAmt, session, saveTgSession });
    return true;
  }

  async function discoverUpcomingClusters(env, explicitMonth = null, now = new Date(), fromDueDate = null) {
    const nowVn = getVnDateParts(now);
    const anchorIsoDate = fromDueDate || nowVn.isoDate;
    const curMonth = anchorIsoDate.slice(0, 7);
    const vn = { ...nowVn, isoDate: anchorIsoDate, cycleMonth: curMonth };
    if (explicitMonth) {
      return {
        displayLabel: explicitMonth,
        clusters: await discoverCardClusters(env, explicitMonth),
      };
    }
    const nxtMonth = nextMonthTag(curMonth);
    const [curClusters, nxtClusters] = await Promise.all([
      discoverCardClusters(env, curMonth),
      discoverCardClusters(env, nxtMonth),
    ]);
    const nxtByKey = new Map(nxtClusters.map((c) => [c.cluster_key, c]));
    const merged = curClusters.map((c) => {
      if (c.due_date < anchorIsoDate && nxtByKey.has(c.cluster_key)) {
        return nxtByKey.get(c.cluster_key);
      }
      return c;
    });
    merged.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.cluster_name.localeCompare(b.cluster_name));
    return { displayLabel: `Từ ${anchorIsoDate}`, clusters: merged };
  }

  async function formatAutopayOverviewCard(env, cycleMonth = null, options = {}) {
    const { clusterFilter = "", fromDueDate = null } = options || {};
    const discovered = await discoverUpcomingClusters(env, cycleMonth || null, new Date(), fromDueDate);
    const f = normText(clusterFilter);
    const clusters = f
      ? discovered.clusters.filter((cluster) =>
          normText(cluster.cluster_name).includes(f)
          || normText(cluster.source_bank_name || "").includes(f)
          || cluster.cards.some((card) => normText(card.card_name).includes(f)))
      : discovered.clusters;
    if (!clusters.length) {
      return {
        text: `⚠️ Không tìm thấy cụm Auto-Pay cho \`${clusterFilter || discovered.displayLabel}\`.`,
        replyMarkup: null,
      };
    }
    if (f && clusters.length === 1) {
      return formatClusterDetailCard(clusters[0]);
    }
    return formatAutopayHomeCard(clusters, discovered.displayLabel, cycleMonth || "UPCOMING");
  }

  async function formatAutopayOverviewText(env, cycleMonth = getVnDateParts().cycleMonth) {
    const card = await formatAutopayOverviewCard(env, cycleMonth, {});
    return card.text;
  }

  return {
    tools: toolDefinitions,
    handlers: {
      get_card_autopay_cycles: (env, args) => handleGetCycles(env, args),
      upsert_card_autopay_batch: (env, args) => handleUpsertBatch(env, args),
    },
    runAutopayCron,
    handleAutopayCallback,
    handleAutopayTextInput,
    formatAutopayOverviewCard,
    formatAutopayOverviewText,
    discoverCardClusters,
  };
}
