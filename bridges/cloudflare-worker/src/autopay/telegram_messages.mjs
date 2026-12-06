/**
 * Purpose: Render Auto-Pay reminder and payment status messages.
 * Owns: Card lines, reminder text and their inline keyboards.
 * Dependencies: Auto-Pay cycle date and note helpers.
 * Invariants: Rendering is deterministic and never writes financial data.
 */
import { addDaysIso, ZERO_DEBT_NOTE } from "./cycle_resolver.mjs";

export function fmtVnd(amount) {
  return `${Math.round(Number(amount || 0)).toLocaleString("vi-VN")} ₫`;
}
export function formatCardLines(cards, { useDbFallback = false } = {}) {
  return cards.map((c) => {
    const amt = c.has_statement ? c.statement_amount : (useDbFallback ? c.utilized_debt_db : 0);
    if (amt <= 0 && Number(c.disbursed_pending_paid_amount || 0) > 0) {
      return `• *${c.card_name}*: ⏳ Đã rải ${fmtVnd(c.disbursed_pending_paid_amount)} — chưa có sao kê, cần đối soát`;
    }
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
