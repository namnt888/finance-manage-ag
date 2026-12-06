/**
 * Purpose: Render and drive the deterministic Telegram /autopay experience.
 * Owns: Reminder/overview/detail/wizard message text and inline keyboards, VND amount parsing, autopay_* callback
 * routing and the per-card batch-entry wizard stored in the Telegram session.
 * Dependencies: Injected Telegram send/edit, payment-preview handoff, cycle resolver and cycle service.
 * Invariants: Never calls an AI provider and owns no SQL. autopay_exec only hands off to the reviewed payment preview
 * (the ledger write happens after explicit approval elsewhere). Toggle callbacks are absolute state assignments, so a
 * double click is idempotent; navigation callbacks only create a missing cycle row.
 */
import { addDaysIso, getVnDateParts, normText, ZERO_DEBT_NOTE } from "./cycle_resolver.mjs";

function fmtVnd(amount) {
  return `${Math.round(Number(amount || 0)).toLocaleString("vi-VN")} ₫`;
}

function matchesClusterFilter(value, normalizedFilter) {
  const valueTokens = normText(value).split(/\s+/).filter(Boolean);
  return normalizedFilter.split(/\s+/).filter(Boolean)
    .every((filterToken) => valueTokens.some((valueToken) => valueToken.startsWith(filterToken)));
}

export function formatCardLines(cards, { useDbFallback = false } = {}) {
  return cards.map((c) => {
    const amt = c.has_statement ? c.statement_amount : (useDbFallback ? c.utilized_debt_db : 0);
    if (amt > 0) {
      if (Number(c.confirmed_paid_amount || 0) === 0 && Number(c.disbursed_pending_paid_amount || 0) > 0
          && Number(c.unclassified_income_amount || 0) === 0) {
        return `• *${c.card_name}*: *${fmtVnd(amt)}* ⏳ _(Chờ confirmed paid; kiểm tra chứng từ)_`;
      }
      if (Number(c.confirmed_paid_amount || 0) === 0 && Number(c.disbursed_pending_paid_amount || 0) === 0
          && Number(c.unclassified_income_amount || 0) > 0) {
        return `• *${c.card_name}*: *${fmtVnd(amt)}* ⚠️ _(Income chưa xác minh paid)_`;
      }
      if (c.auto_paid_detected && Number(c.disbursed_pending_paid_amount || 0) === 0
          && Number(c.unclassified_income_amount || 0) === 0) {
        return `• *${c.card_name}*: *${fmtVnd(amt)}* ✅ _(Đã paid trực tiếp — không nhắc lại)_`;
      }
      if (c.item_status === "manual_paid") {
        const source = c.settlement_source === "ledger_match" ? "Đã paid qua giao dịch lẻ" : "Đã Mark Paid lẻ";
        return `• *${c.card_name}*: *${fmtVnd(amt)}* ✅ _(${source})_`;
      }
      if (c.item_status === "archived") {
        return `• *${c.card_name}*: *${fmtVnd(amt)}* 🗄️ _(Đã gỡ khỏi batch)_`;
      }
      const evidence = [];
      if (Number(c.confirmed_paid_amount || 0) > 0) {
        evidence.push(`✅ Confirmed paid: ${fmtVnd(c.confirmed_paid_amount)}`);
      }
      if (Number(c.disbursed_pending_paid_amount || 0) > 0) {
        evidence.push(`⏳ Disbursed, chờ confirmed paid: ${fmtVnd(c.disbursed_pending_paid_amount)}`);
      }
      if (Number(c.unclassified_income_amount || 0) > 0) {
        evidence.push(`⚠️ Income chưa xác minh: ${fmtVnd(c.unclassified_income_amount)}`);
      }
      if (c.auto_paid_detected) {
        evidence.push("✅ Đủ confirmed paid — không nhắc lại");
      }
      if (evidence.length) {
        return `• *${c.card_name}*: *${fmtVnd(amt)}*\n  ${evidence.join("\n  ")}`;
      }
      const suffix = !c.has_statement && useDbFallback ? " _(dư nợ DB tạm tính)_" : "";
      return `• *${c.card_name}*: *${fmtVnd(amt)}*${suffix}`;
    }
    return `• *${c.card_name}*: \`0 ₫\` — _${ZERO_DEBT_NOTE}_`;
  });
}

export function formatFundingCheckMessage(cluster, { isDueToday = false } = {}) {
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
    if (cluster.funding_review_required) lines.push("⚠️ _Đã có income; đối soát trước khi nạp hoặc chuyển thêm._");
    if (cluster.exact_shortfall > 0) {
      lines.push(`⚠️ *Cần bổ sung vào \`${bankLabel}\`:*`);
      lines.push(`  • Thiếu thực tế: \`${fmtVnd(cluster.exact_shortfall)}\``);
      lines.push(`  • Làm tròn gợi ý nạp: *${fmtVnd(cluster.rounded_shortfall)}*`);
      if (cluster.bank_available_balance >= cluster.total_amount && cluster.bank_yield_balance > 0) {
        lines.push(`💡 _Tổng cả Hũ đã đủ — nhớ rút từ Hũ ra TK chính trước giờ Auto-Pay!_`);
      }
    } else if (!cluster.funding_review_required) {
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

export function formatPreConditionMessage(cluster) {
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

export function format17hConfirmMessage(cluster) {
  const cardLines = formatCardLines(cluster.cards, { useDbFallback: false });
  if (Number(cluster.total_amount) === 0) {
    return {
      text: [
        `🕔 *[17:00 - Kiểm tra Auto-Pay] ${cluster.cluster_name} (${cluster.cycle_month})*`,
        ...cardLines,
        `──────────────`,
        `ℹ️ Tổng Batch: *0 ₫*. Hãy kiểm tra sao kê trong ứng dụng ngân hàng.`,
        `Nếu xác nhận không nợ kỳ này, bấm nút bên dưới; không tạo giao dịch Repay.`,
      ].join("\n"),
      replyMarkup: {
        inline_keyboard: [[
          { text: "⚪ Đã kiểm tra app — kỳ này không nợ", callback_data: `autopay_zero17_skip:${cluster.cycle_id}` },
        ]],
      },
    };
  }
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

export function parseVndInput(raw) {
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

export function formatAutopayHomeCard(clusters, displayLabel, navScope = "UPCOMING", options = {}) {
  const staleRows = Array.isArray(options.staleRows) ? options.staleRows : [];
  if (!clusters.length && !staleRows.length) {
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
    archived: clusters.filter((c) => c.status === "archived").length,
  };
  const totalPendingAmt = clusters
    .filter((c) => c.status !== "completed" && c.status !== "skipped_zero")
    .reduce((s, c) => s + Number(c.remaining_unpaid_amount || 0), 0);
  const shortIcon = {
    missing_batch: "📝",
    batch_ready: "📦",
    funded_ready: "✅",
    skipped_zero: "⚪",
    completed: "🎉",
    archived: "🗄️",
  };
  const today = getVnDateParts().isoDate;
  const shortageCount = clusters.filter((c) => Number(c.exact_shortfall || 0) > 0
    && !["completed", "archived", "skipped_zero"].includes(c.status)).length;
  const oldCount = clusters.filter((c) => c.status === "archived"
    || (c.status === "missing_batch" && c.due_date < today)).length
    + (Array.isArray(options.staleRows) ? options.staleRows.length : 0);
  const activeMissing = counts.missing - clusters.filter((c) => c.status === "missing_batch" && c.due_date < today).length;
  const paidAmount = clusters.flatMap((c) => c.cards)
    .reduce((sum, card) => sum + (["paid", "manual_paid"].includes(card.item_status)
      ? Number(card.statement_amount || 0) : Math.min(Number(card.statement_amount || 0), Number(card.confirmed_paid_amount || 0))), 0);
  const paidRows = clusters.filter((c) => c.status === "completed");
  const pendingConfirmation = clusters.flatMap((c) => c.cards.filter((card) => Number(card.disbursed_pending_paid_amount || 0) > 0));
  const unverified = clusters.flatMap((c) => c.cards.filter((card) => Number(card.unclassified_income_amount || 0) > 0));
  const confirmedPaidAmount = clusters.flatMap((c) => c.cards)
    .reduce((sum, card) => sum + Number(card.confirmed_paid_amount || 0), 0);
  const staleTotal = staleRows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0);

  const text = [
    `💳 *Auto-Pay Dashboard — ${displayLabel}*`,
    `────────────────────`,
    `📊 Tổng: *${clusters.length} cụm thẻ${navScope === "UPCOMING" ? " sắp tới hạn" : " trong kỳ"}*`,
    `• ⏳ Batch cần nhập/đã nhập: *${activeMissing + counts.ready}* | ⚠️ Thiếu tiền: *${shortageCount}*`,
    `• ✅ Đã paid: *${counts.done}* cụm (*${fmtVnd(paidAmount)}*) | 🗄️ Cũ/gỡ: *${oldCount}*`,
    ...(confirmedPaidAmount > 0 ? [`• ✅ Confirmed paid: *${fmtVnd(confirmedPaidAmount)}*`] : []),
    `• ⏳ Chờ confirmed paid: *${pendingConfirmation.length}* thẻ`,
    ...(unverified.length ? [`• ⚠️ Income chưa xác minh: *${unverified.length}* thẻ`] : []),
    `• Đủ tiền chờ 17h: *${counts.funded}* | ⚪ Không nợ: *${counts.skipped}* | Archived: *${counts.archived}*`,
    `💰 Tổng chưa xác nhận paid: *${fmtVnd(totalPendingAmt)}*`,
    ...(paidRows.length ? [
      `✅ Đã paid: ${paidRows.map((row) => `${row.cluster_name} (${fmtVnd(row.cards.filter((card) => ["paid", "manual_paid"].includes(card.item_status)).reduce((sum, card) => sum + Number(card.statement_amount || 0), 0))})`).join("; ")}`,
    ] : []),
    ...(staleRows.length ? [
      `🗄️ *Còn trên Sheet, ngoài kỳ hiện tại:* *${fmtVnd(staleTotal)}*`,
      ...staleRows.map((row) => `• ${row.cluster_name} — ${row.cycle_month}: ${fmtVnd(row.total_amount)} — cần gỡ hoặc xử lý`),
    ] : []),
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
        callback_data: `autopay_view:${navScope}:${options.clusterIndices?.[i + offset] ?? i + offset}`,
      });
    }
    if (row.length) rows.push(row);
  }
  if (counts.missing > 0 && !options.filtered) {
    rows.push([{ text: `➕ Nhập Batch nhanh (${counts.missing} cụm chưa nhập)`, callback_data: `autopay_wiz_next:${navScope}` }]);
  }
  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function formatClusterDetailCard(cluster, { missingCycleIndex = null, navScope = null } = {}) {
  const statusLabel = {
    missing_batch: "📝 Chưa nhập Batch",
    batch_ready: "📦 Đã nhập Batch",
    funded_ready: "✅ Đã đủ tiền (chờ 17h)",
    skipped_zero: "⚪ Kỳ này không nợ (0đ)",
    completed: "🎉 Đã tất toán xong",
    archived: "🗄️ Đã gỡ khỏi batch",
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
    if (cluster.funding_review_required) lines.push("⚠️ _Đã có income; đối soát trước khi nạp hoặc chuyển thêm._");
    if (cluster.exact_shortfall > 0) {
      lines.push(`⚠️ *Thiếu thực tế:* \`${fmtVnd(cluster.exact_shortfall)}\` → *Nạp tròn:* *${fmtVnd(cluster.rounded_shortfall)}*`);
    } else if (!cluster.funding_review_required) {
      lines.push(`✅ *Số dư \`${bankLabel}\` đã đủ!*`);
    }
  }

  if (!cluster.cycle_id) {
    const viewAction = missingCycleIndex === null
      ? `autopay_home:${navScope || cluster.cycle_month}`
      : `autopay_view:${navScope || cluster.cycle_month}:${missingCycleIndex}`;
    return {
      text: lines.join("\n"),
      replyMarkup: {
        inline_keyboard: [
          [{ text: "✏️ Mở thao tác Batch cho cụm này", callback_data: viewAction }],
          [{ text: "⬅️ Tất cả cụm", callback_data: `autopay_home:${navScope || cluster.cycle_month}` }],
        ],
      },
    };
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
  if (!["missing_batch", "archived"].includes(cluster.status)) {
    const actions = [];
    if (cluster.status !== "completed") {
      actions.push({ text: "✅ Mark Paid lẻ", callback_data: `autopay_settle_preview:mark_paid:${cluster.cycle_id}` });
    }
    actions.push({ text: "🗑 Gỡ batch/Sheet", callback_data: `autopay_settle_preview:remove:${cluster.cycle_id}` });
    kb.push(actions);
  }
  kb.push([
    { text: "🔄 Check số dư", callback_data: `autopay_refresh:${cluster.cycle_id}` },
    { text: "⬅️ Tất cả cụm", callback_data: `autopay_home:${cluster.cycle_month}` },
  ]);
  return { text: lines.join("\n"), replyMarkup: { inline_keyboard: kb } };
}

export function formatWizardStepPrompt(wiz) {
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

export function createAutopayTelegram({ resolver, cycles, previewPayment, previewCreditPay, syncBatchSheet, sendTgText, editTgText }) {
  const creditPayCandidates = (preview) => preview.items.flatMap((item) => item.unconfirmed_credit_pay_transactions || []);
  function creditPayPicker(pending, page = 0) {
    const pageSize = 8;
    const pages = Math.ceil(pending.candidates.length / pageSize);
    if (!Number.isInteger(page) || page < 0 || page >= pages) throw new Error("Trang lựa chọn không hợp lệ.");
    const start = page * pageSize;
    const slice = pending.candidates.slice(start, start + pageSize);
    const lines = slice.map((txn, index) =>
      `${start + index + 1}. ${txn.card_name} — ${fmtVnd(txn.amount)} — ${txn.settlement_stage || "none"}\n   \`${txn.id}\` • ${txn.occurred_at}`);
    const buttons = slice.map((txn, index) => [{
      text: `${start + index + 1}. ${txn.card_name} • ${fmtVnd(txn.amount)} • ${txn.id.slice(-8)}`.slice(0, 60),
      callback_data: `autopay_pick:${pending.id}:${start + index}`,
    }]);
    const nav = [];
    if (page > 0) nav.push({ text: "⬅️ Trước", callback_data: `autopay_page:${pending.id}:${page - 1}` });
    if (page + 1 < pages) nav.push({ text: "Tiếp ➡️", callback_data: `autopay_page:${pending.id}:${page + 1}` });
    if (nav.length) buttons.push(nav);
    buttons.push([{ text: "❌ Hủy", callback_data: `autopay_pick_cancel:${pending.id}` }]);
    return {
      text: [`⚠️ *Chọn đúng giao dịch Credit Pay cần xác minh* (${page + 1}/${pages})`,
        ...lines, "Chỉ chọn khi có chứng từ thanh toán; không tạo giao dịch mới."].join("\n"),
      replyMarkup: { inline_keyboard: buttons },
    };
  }
  function settlementPreviewText(preview, note = "") {
    const actionLabel = preview.action === "mark_paid" ? "đánh dấu đã paid lẻ" : "gỡ khỏi batch/Sheet";
    const rows = preview.items.map((item) => `• ${item.card_name}: ${fmtVnd(item.statement_amount)}`);
    const candidates = preview.items.flatMap((item) => (item.unconfirmed_credit_pay_transactions || []).map((txn) =>
      `  • UUID \`${txn.id}\` — ${fmtVnd(txn.amount)} — ${txn.settlement_stage || "none"} — ${txn.occurred_at}`,
    ));
    if (preview.status === "payment_evidence_required") {
      return [
        `⚠️ *Chưa thể xác nhận paid:* ${preview.cycle.cluster_name}`,
        `Kỳ \`${preview.cycle.cycle_month}\` có Credit Pay chưa confirmed.`,
        ...preview.items.map((item) => `• ${item.card_name}: ${fmtVnd(item.statement_amount)}`),
        ...candidates,
        "Chọn đúng UUID, cung cấp chứng từ, xem preview rồi mới xác nhận qua update_finance_transaction.",
        "Chưa sửa item/cycle, không tạo ledger transaction.",
      ].join("\n");
    }
    return [
      `📝 *Xác nhận ${actionLabel}:* ${preview.cycle.cluster_name}`,
      `Kỳ \`${preview.cycle.cycle_month}\``,
      ...rows,
      note ? `🧾 Bằng chứng/ref: ${note}` : (preview.action === "mark_paid"
        ? "🧾 Reply mã tham chiếu hoặc mô tả chứng từ thanh toán trước khi xác nhận."
        : "🧾 Reply ghi chú nếu cần, hoặc xác nhận gỡ batch."),
      "Thao tác này không sửa số dư, không tạo ledger transaction.",
    ].join("\n");
  }

  /**
   * Routes an autopay_* callback_data value. Navigation (home/view/refresh/snooze/wizard) only reads, edits the message
   * or creates a missing cycle row; autopay_funded/autopay_skip set absolute statuses (idempotent); autopay_exec
   * delegates to previewPayment and writes nothing here. Wizard steps persist through loadTgSession/saveTgSession.
   */
  async function handleAutopayCallback(env, { chatId, msgId, data, loadTgSession, saveTgSession }) {
    const parts = String(data || "").split(":");
    const action = parts[0];
    if (action === "autopay_exec") return previewPayment(env, chatId, msgId, parts[1]);
    await cycles.ensureAutopayTables(env);

    if (["autopay_pick", "autopay_page", "autopay_pick_cancel"].includes(action)) {
      const session = await loadTgSession(env, chatId);
      const pending = session?.pending_action;
      if (pending?.type !== "autopay_credit_pay" || pending.id !== parts[1] || pending.msg_id !== msgId
          || !(pending.expires_at > Date.now())) throw new Error("Lựa chọn đã hết hạn. Hãy mở lại Mark Paid.");
      if (action === "autopay_pick_cancel") {
        await saveTgSession(env, chatId, session.history || [], null);
        return editTgText(env, chatId, msgId, "❎ Đã hủy. DB không thay đổi.");
      }
      const index = Number(parts[2]);
      if (action === "autopay_page") {
        const view = creditPayPicker(pending, index);
        return editTgText(env, chatId, msgId, view.text, view.replyMarkup);
      }
      if (!Number.isInteger(index) || index < 0 || index >= pending.candidates.length) throw new Error("UUID lựa chọn không hợp lệ.");
      const selected = pending.candidates[index];
      const fresh = await cycles.previewSettlement(env, pending.cycle_id, "mark_paid");
      const candidate = creditPayCandidates(fresh).find((row) => row.id === selected.id);
      if (!candidate || JSON.stringify(candidate) !== JSON.stringify(selected)) throw new Error("Giao dịch đã thay đổi. Hãy mở lại Mark Paid.");
      await saveTgSession(env, chatId, session.history || [], { ...pending, selected });
      return editTgText(env, chatId, msgId,
        `🧾 *Chứng từ thanh toán cho UUID* \`${selected.id}\`\n${selected.card_name} • ${fmtVnd(selected.amount)}\nReply mã tham chiếu hoặc mô tả bằng chứng thanh toán; chưa ghi DB.`,
        { inline_keyboard: [[{ text: "❌ Hủy", callback_data: `autopay_pick_cancel:${pending.id}` }]] });
    }

    if (action === "autopay_settle_preview") {
      const settlementAction = parts[1];
      const cycleId = parts[2];
      const preview = await cycles.previewSettlement(env, cycleId, settlementAction);
      if (preview.status === "nothing_to_settle") {
        await editTgText(env, chatId, msgId, "ℹ️ Batch này không còn item chờ xử lý.");
        return;
      }
      if (preview.status === "payment_evidence_required") {
        if (!loadTgSession || !saveTgSession || typeof previewCreditPay !== "function") {
          await editTgText(env, chatId, msgId, settlementPreviewText(preview));
          return;
        }
        const session = await loadTgSession(env, chatId);
        const pending = { type: "autopay_credit_pay", id: crypto.randomUUID(), cycle_id: cycleId, msg_id: msgId,
          expires_at: Date.now() + 5 * 60_000, candidates: creditPayCandidates(preview) };
        await saveTgSession(env, chatId, session.history || [], pending);
        const view = creditPayPicker(pending);
        await editTgText(env, chatId, msgId, view.text, view.replyMarkup);
        return;
      }
      if (loadTgSession && saveTgSession) {
        const session = await loadTgSession(env, chatId);
        await saveTgSession(env, chatId, session.history || [], {
          type: "autopay_settlement",
          cycle_id: cycleId,
          action: settlementAction,
          reviewed_preview: preview,
          expires_at: Date.now() + 5 * 60_000,
          note: "",
          msg_id: msgId,
        });
      }
      await editTgText(env, chatId, msgId, settlementPreviewText(preview), {
        inline_keyboard: settlementAction === "mark_paid"
          ? [[{ text: "❌ Hủy", callback_data: `autopay_settle_cancel:${settlementAction}:${cycleId}` }]]
          : [
            [{ text: "✅ Xác nhận", callback_data: `autopay_settle_confirm:${settlementAction}:${cycleId}` }],
            [{ text: "❌ Hủy", callback_data: `autopay_settle_cancel:${settlementAction}:${cycleId}` }],
          ],
      });
      return;
    }

    if (action === "autopay_settle_cancel") {
      if (loadTgSession && saveTgSession) {
        const session = await loadTgSession(env, chatId);
        await saveTgSession(env, chatId, session.history || [], null);
      }
      await editTgText(env, chatId, msgId, "❎ Đã hủy thao tác batch.");
      return;
    }

    if (action === "autopay_settle_confirm") {
      const settlementAction = parts[1];
      const cycleId = parts[2];
      const session = loadTgSession ? await loadTgSession(env, chatId) : null;
      const pending = session?.pending_action;
      if (pending?.type !== "autopay_settlement" || pending.cycle_id !== cycleId
          || pending.action !== settlementAction || pending.msg_id !== msgId || !pending.reviewed_preview
          || !(pending.expires_at > Date.now())) {
        throw new Error("Bản xem trước settlement không còn hợp lệ. Hãy xem lại trước khi xác nhận.");
      }
      const note = pending.note;
      const cycleRow = (await cycles.getCycleRows(env, cycleId))[0];
      const result = await cycles.settleItems(env, { cycleId, action: settlementAction, note, confirm: true, reviewedPreview: pending.reviewed_preview });
      let sheet = null;
      if (cycleRow?.export_bank && typeof syncBatchSheet === "function") {
        sheet = await syncBatchSheet(env, cycleRow.cycle_month, { bank: cycleRow.export_bank, cycle_id: cycleId });
      }
      if (saveTgSession) await saveTgSession(env, chatId, session?.history || [], null);
      const refreshedClusters = cycleRow?.cycle_month ? await resolver.discoverCardClusters(env, cycleRow.cycle_month) : [];
      const refreshedCluster = refreshedClusters.find((cluster) => cluster.cycle_id === cycleId);
      const refreshedCard = refreshedCluster ? formatClusterDetailCard(refreshedCluster) : null;
      await editTgText(env, chatId, msgId, [
        `✅ *Đã ${settlementAction === "mark_paid" ? "Mark Paid lẻ" : "Remove khỏi batch"}:* ${cycleRow?.cluster_name || cycleId}`,
        `• Items: *${result.items.length}*`,
        `• Ledger writes: *0*`,
        `• Audit: *${result.audit ? "đã lưu" : "không"}*`,
        `• Sheet: *${sheet?.status || "skipped"}*`,
        "",
        ...(refreshedCard ? [refreshedCard.text] : []),
      ].join("\n"), refreshedCard?.replyMarkup);
      return;
    }

    if (action === "autopay_home") {
      const navScope = parts[1] === "UPCOMING" ? null : (parts[1] || null);
      const home = await formatAutopayOverviewCard(env, navScope);
      await editTgText(env, chatId, msgId, home.text, home.replyMarkup);
      return;
    }

    if (action === "autopay_view") {
      const navScope = parts[1] === "UPCOMING" ? null : (parts[1] || null);
      const idx = Number(parts[2]);
      const { clusters } = await resolver.discoverUpcomingClusters(env, navScope);
      const cluster = clusters[idx];
      if (!cluster) {
        await editTgText(env, chatId, msgId, "⚠️ Không tìm thấy cụm thẻ này.");
        return;
      }
      await cycles.ensureCycleRow(env, cluster);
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
      const { displayLabel, clusters } = await resolver.discoverUpcomingClusters(env, navScope);
      const nextMissing = clusters.find((c) => c.status === "missing_batch");
      if (!nextMissing) {
        const home = formatAutopayHomeCard(clusters, displayLabel, navScope || "UPCOMING");
        await editTgText(env, chatId, msgId, `🎉 *Tất cả cụm thẻ sắp tới (${displayLabel}) đã được xử lý!*\n\n${home.text}`, home.replyMarkup);
        return;
      }
      await cycles.ensureCycleRow(env, nextMissing);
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
      const cycleRows = await cycles.getCycleRows(env, cycleId);
      if (!cycleRows.length) {
        await editTgText(env, chatId, msgId, "⚠️ Không tìm thấy chu kỳ thanh toán này trong DB.");
        return;
      }
      const clusters = await resolver.discoverCardClusters(env, cycleRows[0].cycle_month);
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

    const cycleRows = await cycles.getCycleRows(env, cycleId);
    if (!cycleRows.length) {
      await editTgText(env, chatId, msgId, "⚠️ Không tìm thấy chu kỳ thanh toán này trong DB.");
      return;
    }
    const cycleRow = cycleRows[0];

    if (action === "autopay_funded") {
      await cycles.markFunded(env, cycleId);
      await editTgText(
        env,
        chatId,
        msgId,
        `✅ *Đã đánh dấu đủ tiền ở TK thanh toán:* *${cycleRow.cluster_name}* (\`${cycleRow.cycle_month}\`)\n⏳ Tạm lưu trạng thái chờ đến *17:00 chiều ngày ${cycleRow.due_date}* để xác nhận Auto-Pay và tạo luồng Txn Repay.`,
      );
      return;
    }

    if (action === "autopay_skip" || action === "autopay_zero17_skip") {
      if (action === "autopay_zero17_skip") {
        const skipped = await cycles.markSkippedZeroIfEmpty(env, cycleId);
        if (!skipped) {
          await editTgText(env, chatId, msgId, "⚠️ Batch đã thay đổi hoặc không còn hợp lệ. Hãy mở lại /autopay để kiểm tra.");
          return;
        }
      } else {
        await cycles.markSkippedZero(env, cycleId);
      }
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
      const clusters = await resolver.discoverCardClusters(env, cycleRow.cycle_month);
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

  }

  async function finalizeWizardBatch(env, wiz, chatId, msgId, saveTgSession, sessionHistory) {
    const items = wiz.cards.map((c) => ({
      card_name: c.card_name,
      amount: Number(wiz.amounts[c.card_account_id] || 0),
    }));
    const total = items.reduce((s, i) => s + i.amount, 0);
    await cycles.handleUpsertBatch(env, {
      cycle_month: wiz.cycle_month,
      items,
      confirm: true,
    });
    if (total === 0) {
      await cycles.markSkippedZero(env, wiz.cycle_id);
    }
    await saveTgSession(env, chatId, sessionHistory, null);
    const clusters = await resolver.discoverCardClusters(env, wiz.cycle_month);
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
    if (wiz?.type === "autopay_credit_pay") {
      if (!(wiz.expires_at > Date.now()) || !wiz.selected) throw new Error("Chọn UUID còn hiệu lực trước khi nhập chứng từ.");
      const evidence = String(text || "").trim();
      if (!evidence || evidence.length > 500) throw new Error("Mã hoặc mô tả chứng từ phải có 1–500 ký tự.");
      const fresh = await cycles.previewSettlement(env, wiz.cycle_id, "mark_paid");
      const candidate = creditPayCandidates(fresh).find((row) => row.id === wiz.selected.id);
      if (!candidate || JSON.stringify(candidate) !== JSON.stringify(wiz.selected)) throw new Error("Giao dịch đã thay đổi. Hãy mở lại Mark Paid.");
      await previewCreditPay(env, chatId, wiz.msg_id, wiz.cycle_id, candidate, evidence, session.history || []);
      return true;
    }
    if (wiz?.type === "autopay_settlement") {
      const note = String(text || "").trim();
      const preview = await cycles.previewSettlement(env, wiz.cycle_id, wiz.action);
      if (preview.status === "payment_evidence_required") {
        await editTgText(env, chatId, wiz.msg_id, settlementPreviewText(preview, note), {
          inline_keyboard: [[{ text: "❌ Đóng", callback_data: `autopay_settle_cancel:${wiz.action}:${wiz.cycle_id}` }]],
        });
        return true;
      }
      const next = { ...wiz, note, reviewed_preview: preview, expires_at: Date.now() + 5 * 60_000 };
      await saveTgSession(env, chatId, session.history || [], next);
      await editTgText(env, chatId, wiz.msg_id, settlementPreviewText(preview, note), {
        inline_keyboard: (wiz.action === "mark_paid" && !note)
          ? [[{ text: "❌ Hủy", callback_data: `autopay_settle_cancel:${wiz.action}:${wiz.cycle_id}` }]]
          : [
            [{ text: "✅ Xác nhận", callback_data: `autopay_settle_confirm:${wiz.action}:${wiz.cycle_id}` }],
            [{ text: "❌ Hủy", callback_data: `autopay_settle_cancel:${wiz.action}:${wiz.cycle_id}` }],
          ],
      });
      return true;
    }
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

  async function resolveAutopayOverview(env, cycleMonth = null, options = {}) {
    const { clusterFilter = "", fromDueDate = null, exportBank = null } = options || {};
    const discovered = await resolver.discoverUpcomingClusters(env, cycleMonth || null, new Date(), fromDueDate);
    const f = normText(clusterFilter);
    const bank = String(exportBank || "").trim().toUpperCase();
    let clusters = discovered.clusters;
    if (bank) {
      clusters = clusters.filter((cluster) => String(cluster.export_bank || "").toUpperCase() === bank && Number(cluster.total_amount || 0) > 0);
    }
    clusters = f
      ? clusters.filter((cluster) =>
          matchesClusterFilter(cluster.cluster_name, f)
          || matchesClusterFilter(cluster.source_bank_name || "", f)
          || cluster.cards.some((card) => matchesClusterFilter(card.card_name, f)))
      : clusters;
    const staleRows = bank
      ? await resolver.discoverStaleExportCycles(env, bank, cycleMonth || getVnDateParts().cycleMonth)
      : [];
    return { clusters, discovered, filter: f, cycleMonth, clusterFilter, exportBank: bank, staleRows };
  }

  /** /autopay and /batch fast path: overview card (or a single cluster detail when the filter matches one). Read-only. */
  async function formatAutopayOverviewCard(env, cycleMonth = null, options = {}) {
    const { rejectUnknown = false } = options || {};
    const { clusters, discovered, filter: f, clusterFilter, exportBank, staleRows } = await resolveAutopayOverview(env, cycleMonth, options);
    if (!clusters.length && !staleRows.length) {
      if (rejectUnknown) return false;
      return {
        text: exportBank
          ? `⚠️ Không tìm thấy batch ${exportBank} cho \`${clusterFilter || discovered.displayLabel}\`.`
          : `⚠️ Không tìm thấy cụm Auto-Pay cho \`${clusterFilter || discovered.displayLabel}\`.`,
        replyMarkup: null,
      };
    }
    if (f && clusters.length === 1) {
      const cluster = clusters[0];
      const missingCycleIndex = discovered.clusters.findIndex((item) => item.cluster_key === cluster.cluster_key);
      return formatClusterDetailCard(cluster, { missingCycleIndex, navScope: cycleMonth || "UPCOMING" });
    }
    const label = exportBank ? `${discovered.displayLabel} • Batch ${exportBank}` : discovered.displayLabel;
    const clusterIndices = clusters.map((cluster) => discovered.clusters.indexOf(cluster));
    return formatAutopayHomeCard(clusters, label, cycleMonth || "UPCOMING", {
      staleRows, clusterIndices, filtered: Boolean(exportBank || f),
    });
  }

  async function formatAutopayOverviewText(env, cycleMonth = getVnDateParts().cycleMonth) {
    const card = await formatAutopayOverviewCard(env, cycleMonth, {});
    return card.text;
  }

  return { handleAutopayCallback, handleAutopayTextInput, formatAutopayOverviewCard, formatAutopayOverviewText };
}
