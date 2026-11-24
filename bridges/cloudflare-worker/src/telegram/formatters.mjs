/**
 * Purpose: Render Telegram finance results and provider telemetry.
 * Owns: Amounts, transaction receipts, compact tool outputs and status text.
 * Dependencies: Response data supplied by services.
 * Invariants: Formatting never calculates or mutates a live balance.
 */
export function fmtVnd(n) {
  return Math.round(Number(n || 0)).toLocaleString("vi-VN") + " ₫";
}

export function formatDeleteResultMessage(res) {
  if (!res || res.status === "not_found") {
    return `⚠️ Không tìm thấy giao dịch \`${res?.txn_id || ""}\` (có thể đã được xoá trước đó).`;
  }
  if (res.status !== "deleted") {
    return `⚠️ Không thể xoá: ${res?.message || JSON.stringify(res)}`;
  }
  const b = res.deleted_backup || {};
  const ua = res.updated_account;
  const ss = res.sheet_sync;
  const lines = [
    `✅ *Đã xoá giao dịch thành công!*`,
    `• ID: \`${b.id}\``,
    `• Số tiền: *${fmtVnd(b.amount)}* (${b.type || ""}${b.subtype ? " / " + b.subtype : ""})`,
    `• Thẻ/TK: *${b.account_name || "-"}*${b.person_name ? " • Người: *" + b.person_name + "*" : ""}${b.debt_cycle_tag ? " • Kỳ: `" + b.debt_cycle_tag + "`" : ""}`,
    `• Nguồn: ${b.shop_name || b.shop_source || "-"} • Ghi chú: ${b.notes || "-"}`,
  ];
  if (ua) {
    lines.push("");
    if (ua.type === "credit_card") {
      lines.push(`💳 *${ua.account_name}* (SK ngày ${ua.billing_day || "-"} • Hạn TT ngày ${ua.payment_due_day || "-"})`);
      lines.push(`• Khả dụng: *${fmtVnd(ua.available_balance)}* | Dư nợ: *${fmtVnd(ua.utilized_debt)}* | HM: ${fmtVnd(ua.effective_credit_limit)}`);
    } else {
      lines.push(`🏦 *${ua.account_name}*`);
      const yBal = ua.yield_balance != null ? ` | Hũ: *${fmtVnd(ua.yield_balance)}*` : "";
      lines.push(`• Số dư riêng: *${fmtVnd(ua.own_balance)}*${yBal} | Tổng: *${fmtVnd(ua.available_balance)}*`);
    }
  }
  if (ss) {
    lines.push(ss.status === "ok" || ss.ok ? `📄 Google Sheet (${b.person_name}): Đã đồng bộ lại ✅` : `⚠️ Sheet sync: ${ss.error || JSON.stringify(ss)}`);
  }
  return lines.join("\n");
}

export function extractWriteReceipts(fnName, fnArgs, out) {
  if (!out || out.error) return [];
  if (fnName === "submit_finance_transaction" && out.id) {
    return [{
      action: "submit",
      id: out.id,
      type: out.type || fnArgs.type,
      amount: out.amount ?? fnArgs.amount,
      account: out.executed_account || fnArgs.account_name,
      category: out.category_name || fnArgs.category_name || null,
      notes: fnArgs.notes || out.notes || null,
      person: fnArgs.person_name || null,
      cycle: out.persisted_cycle_tag || null,
      updated_account: out.updated_account || null,
    }];
  }
  if (fnName === "submit_finance_transactions_batch" && Array.isArray(out.results)) {
    return out.results
      .map((r) => (r && r.transaction ? r.transaction : r))
      .filter((tx) => tx && tx.id && !tx.error)
      .map((tx) => ({
        action: "batch_submit",
        id: tx.id,
        type: tx.type,
        amount: tx.amount,
        account: tx.executed_account,
        cycle: tx.persisted_cycle_tag || null,
        updated_account: tx.updated_account || null,
      }));
  }
  if (fnName === "set_account_opening_balance" && out.id) {
    return [{
      action: "balance_adjustment",
      id: out.id,
      type: out.transaction?.type || null,
      amount: out.transaction?.amount || 0,
      account: out.transaction?.account_name || out.before?.account_name || null,
      category: out.transaction?.category_name || "Balance Adjustment",
      cycle: out.transaction?.persisted_cycle_tag || null,
      updated_account: out.updated_account || null,
    }];
  }
  if (fnName === "update_finance_transaction" && out.after?.id) {
    return [{
      action: "update",
      id: out.after.id,
      type: out.after.type,
      amount: out.after.amount,
      account: out.updated_account?.account_name || null,
      cycle: out.after.persisted_cycle_tag || null,
      updated_account: out.updated_account || null,
    }];
  }
  if (fnName === "delete_finance_transaction" && out.status === "deleted") {
    return [{
      action: "delete",
      id: fnArgs.txn_id || out.id || "deleted",
      type: out.deleted_backup?.type || null,
      amount: out.deleted_backup?.amount ?? null,
      account: out.deleted_backup?.account_name || null,
      updated_account: out.updated_account || null,
    }];
  }
  return [];
}

export function formatCompactWriteSummary(receipts) {
  if (!receipts.length) return "";
  if (receipts.length > 1) {
    const lines = receipts.map((r) => `• *${fmtVnd(r.amount)}* (${r.account || "-"}) — \`${r.id}\``);
    return `✅ *Đã ghi ${receipts.length} giao dịch:*\n${lines.join("\n")}`;
  }
  const r = receipts[0];
  const actLabel = r.action === "update" ? "Đã cập nhật" : (r.action === "delete" ? "Đã xoá" : "Đã ghi");
  const catTxt = r.category ? ` (\`${r.category}\`)` : "";
  const noteTxt = r.notes ? ` (\`${r.notes}\`)` : "";
  const personTxt = r.person ? ` • 👤 *${r.person}*` : "";
  const lines = [
    `✅ *${actLabel}:* *${fmtVnd(r.amount)}* • ${r.type || ""}${catTxt}`,
    `🏦 *${r.account || "-"}*${noteTxt}${personTxt}`,
  ];
  const u = r.updated_account;
  if (u && u.available_balance != null) {
    if (u.type === "credit_card") {
      lines.push(`💳 Khả dụng: *${fmtVnd(u.available_balance)}* | Dư nợ: *${fmtVnd(u.utilized_debt)}*`);
    } else {
      const yld = u.yield_balance != null ? ` | Hũ: *${fmtVnd(u.yield_balance)}*` : "";
      lines.push(`💰 Riêng: *${fmtVnd(u.own_balance)}*${yld} | Tổng: *${fmtVnd(u.available_balance)}*`);
    }
  }
  lines.push(`🆔 \`${r.id}\``);
  return lines.join("\n");
}

export function formatWriteReceiptsBlock(receipts) {
  if (!receipts.length) return "";
  const lines = receipts.map((r) => {
    const amt = r.amount != null ? `${Number(r.amount).toLocaleString("en-US")} ₫` : "";
    const meta = [r.action, r.type, amt, r.account, r.category ? `cat: ${r.category}` : null, r.cycle ? `cycle ${r.cycle}` : null].filter(Boolean).join(" • ");
    let line = `• \`${r.id}\`${meta ? ` (${meta})` : ""}`;
    if (r.updated_account && r.updated_account.available_balance != null) {
      const u = r.updated_account;
      const avail = Number(u.available_balance).toLocaleString("en-US");
      if (u.type === "credit_card") {
        const debt = u.utilized_debt != null ? ` | Dư nợ: ${Number(u.utilized_debt).toLocaleString("en-US")} ₫` : "";
        line += `\n  ↳ DB thực tế *${u.account_name}*: Khả dụng ${avail} ₫${debt}`;
      } else {
        const own = u.own_balance != null ? `Số dư riêng ${Number(u.own_balance).toLocaleString("en-US")} ₫` : "";
        const yld = u.yield_balance != null ? ` | Hũ ${Number(u.yield_balance).toLocaleString("en-US")} ₫` : "";
        line += `\n  ↳ DB thực tế *${u.account_name}*: ${own}${yld} | Tổng ${avail} ₫`;
      }
    }
    return line;
  });
  return `\n\n🧾 *Live DB Receipt (verified):*\n${lines.join("\n")}`;
}

export function compactToolOutputForTelegram(fnName, out) {
  if (!out || typeof out !== "object") return JSON.stringify(out);
  if (fnName === "get_finance_transactions" && Array.isArray(out.transactions)) {
    return JSON.stringify({
      total_count: out.total_count,
      transactions: out.transactions.slice(0, 6).map((t) => ({
        id: t.id,
        occurred_at: String(t.occurred_at || "").slice(0, 10),
        account_name: t.account_name,
        type: t.type,
        amount: t.amount,
        category_name: t.category_name,
        person_name: t.person_name,
        notes: t.notes,
      })),
    });
  }
  if (fnName === "get_finance_context") {
    return JSON.stringify({
      accounts: (out.accounts || []).map((a) => ({ name: a.account_name, type: a.type, available_balance: a.available_balance })),
      people: (out.people || []).map((p) => p.name),
      categories: (out.categories || []).map((c) => c.name),
    });
  }
  const raw = JSON.stringify(out);
  return raw.length > 3500 ? raw.slice(0, 3500) + "...(truncated)" : raw;
}

export function extractRateLimitRemaining(headers) {
  if (!headers || typeof headers.get !== "function") return { remainTokens: null, limitTokens: null, remainReq: null };
  const remainTokens = headers.get("x-ratelimit-remaining-tokens") || headers.get("x-ratelimit-remaining-tokens-minute") || null;
  const limitTokens = headers.get("x-ratelimit-limit-tokens") || null;
  const remainReq = headers.get("x-ratelimit-remaining-requests") || null;
  return { remainTokens, limitTokens, remainReq };
}

export function formatTelegramTelemetryFooter({ providerName, model, elapsedMs, usage, rateLimit }) {
  const sec = (Math.max(100, elapsedMs) / 1000).toFixed(1);
  const parts = [`⚡ ${providerName} (${model})`, `⏱️ ${sec}s`];
  if (usage && (usage.total_tokens > 0 || usage.prompt_tokens > 0)) {
    parts.push(`🪙 ${usage.total_tokens} tok (${usage.prompt_tokens}→${usage.completion_tokens})`);
  }
  if (rateLimit?.remainTokens != null) {
    const cap = rateLimit.limitTokens ? `/${rateLimit.limitTokens}` : "";
    parts.push(`🔋 Remain: ${rateLimit.remainTokens}${cap} tok`);
  } else if (rateLimit?.remainReq != null) {
    parts.push(`🔋 Remain req: ${rateLimit.remainReq}`);
  } else {
    parts.push(`🔋 Remain: N/A`);
  }
  return `_${parts.join(" • ")}_`;
}
