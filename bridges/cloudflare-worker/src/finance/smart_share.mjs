/**
 * Purpose: Deterministic Smart Cashback Share Advisor for credit card transactions with cashback sharing.
 * Owns: Cap-aware bank cashback calculation, net profit/loss detection, smart fixed share recommendation, alternative card suggestions and Discord embed field formatting.
 * Dependencies: Pure Vietnamese text folding from core/text.mjs.
 * Invariants: Pure deterministic math with zero direct env.* reads and zero DB side effects; never recommends negative share.
 */
import { foldVietnameseText } from "../core/text.mjs";

const DEFAULT_EARN_RATE = 0.1;
const DEFAULT_KEEP_RATIO = 0.2;
const VIB_MAX_PATTERN = /vib[\s_-]*max/i;
const MAX_DISCORD_FIELD_LEN = 1024;

function fmtVnd(amount) {
  const rounded = Math.round(Number(amount || 0));
  const sign = rounded < 0 ? "-" : "";
  const formatted = Math.abs(rounded).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${formatted} ₫`;
}

function fmtSignedVnd(amount) {
  const rounded = Math.round(Number(amount || 0));
  return rounded > 0 ? `+${fmtVnd(rounded)}` : fmtVnd(rounded);
}

function resolveCardName(row) {
  return String(row?.card_name || row?.account_name || "").trim();
}

function resolveCardRate(row, sharePercent) {
  const rawRate = Number(row?.earn_rate);
  if (Number.isFinite(rawRate) && rawRate > 0) {
    return rawRate > 1 && rawRate <= 100 ? rawRate / 100 : rawRate;
  }
  const name = resolveCardName(row);
  if (VIB_MAX_PATTERN.test(name)) return DEFAULT_EARN_RATE;
  if (Number(sharePercent || 0) > 0) return DEFAULT_EARN_RATE;
  return DEFAULT_EARN_RATE;
}

function isEligibleAlternativeCard(row, currentFoldedName, currentId) {
  if (!row || typeof row !== "object") return false;
  if (row.is_active === false || row.is_active === 0) return false;
  if (row.type && !/^credit(?:_card)?$/i.test(String(row.type).trim())) return false;
  const name = resolveCardName(row);
  if (!name) return false;
  const folded = foldVietnameseText(name);
  if (currentFoldedName && folded === currentFoldedName) return false;
  if (currentId && row.account_id && String(row.account_id) === String(currentId)) return false;
  return Number(row.remaining_cb_cap ?? 0) > 0;
}

function pickAlternativeCards({ allCardCashbackRows, currentRow, fullCbIfUncapped, remainingCap }) {
  if (!Array.isArray(allCardCashbackRows) || !allCardCashbackRows.length) return [];
  const currentFoldedName = foldVietnameseText(resolveCardName(currentRow));
  const currentId = currentRow?.account_id || currentRow?.id || "";

  const candidates = allCardCashbackRows
    .filter((row) => isEligibleAlternativeCard(row, currentFoldedName, currentId))
    .map((row) => {
      const rem = Math.max(0, Math.round(Number(row.remaining_cb_cap ?? 0)));
      const maxCap = Math.max(0, Math.round(Number(row.max_cashback_cap ?? 0)));
      const earnRate = resolveCardRate(row, 0);
      return {
        card_name: resolveCardName(row),
        remaining_cb_cap: rem,
        max_cashback_cap: maxCap,
        earn_rate: earnRate,
        can_cover_full: rem >= fullCbIfUncapped,
      };
    });

  const fullCover = candidates
    .filter((c) => c.can_cover_full)
    .sort((a, b) => b.remaining_cb_cap - a.remaining_cb_cap);

  const betterThanCurrent = candidates
    .filter((c) => !c.can_cover_full && c.remaining_cb_cap > remainingCap)
    .sort((a, b) => b.remaining_cb_cap - a.remaining_cb_cap);

  return [...fullCover, ...betterThanCurrent].slice(0, 2);
}

function computeSmartShareAdvice({
  amount = 0,
  sharePercent = 0,
  shareFixed = 0,
  cardCashbackRow = {},
  allCardCashbackRows = [],
} = {}) {
  const row = cardCashbackRow && typeof cardCashbackRow === "object" ? cardCashbackRow : {};
  const amt = Math.max(0, Number(amount || 0));
  const pct = Math.max(0, Number(sharePercent || 0));
  const fixed = Math.max(0, Number(shareFixed || 0));
  const cardName = resolveCardName(row) || "Thẻ tín dụng";
  const cardRate = resolveCardRate(row, pct);

  const full_cb_if_uncapped = Math.round(amt * cardRate);
  const remaining_cap = Math.max(0, Math.round(Number(row.remaining_cb_cap ?? 0)));
  const max_cashback_cap = Math.max(0, Math.round(Number(row.max_cashback_cap ?? 0)));
  const spent_amount = Math.max(0, Math.round(Number(row.spent_amount ?? 0)));
  const est_cashback = Math.max(0, Math.round(Number(row.est_cashback ?? 0)));

  const bank_cb_earned = Math.min(full_cb_if_uncapped, remaining_cap);
  const cap_hit = full_cb_if_uncapped > remaining_cap;
  const requested_share = fixed > 0 ? Math.round(fixed) : Math.round(amt * (pct / 100));
  const net_profit = bank_cb_earned - requested_share;

  const effectivePctRatio = pct > 0
    ? pct / 100
    : (fixed > 0 && amt > 0 ? fixed / amt : 0);
  const rawKeepRatio = cardRate > 0
    ? Math.max(0, (cardRate - effectivePctRatio) / cardRate)
    : DEFAULT_KEEP_RATIO;
  const keep_ratio = Number(rawKeepRatio.toFixed(6));

  const smart_fixed_share = Math.max(0, Math.floor(bank_cb_earned * (1 - keep_ratio) + 1e-9));
  const smart_effective_pct = amt > 0
    ? Number(((smart_fixed_share / amt) * 100).toFixed(2))
    : 0;
  const breakeven_fixed_share = bank_cb_earned;

  const alternative_cards = pickAlternativeCards({
    allCardCashbackRows,
    currentRow: row,
    fullCbIfUncapped: full_cb_if_uncapped,
    remainingCap: remaining_cap,
  });

  const severity = net_profit < 0 ? "loss" : (cap_hit ? "cap_warning" : "ok");

  return {
    card_name: cardName,
    card_rate: cardRate,
    amount: Math.round(amt),
    share_percent: pct,
    share_fixed: Math.round(fixed),
    spent_amount,
    est_cashback,
    max_cashback_cap,
    remaining_cap,
    full_cb_if_uncapped,
    bank_cb_earned,
    cap_hit,
    requested_share,
    net_profit,
    keep_ratio,
    smart_fixed_share,
    smart_effective_pct,
    breakeven_fixed_share,
    alternative_cards,
    severity,
  };
}

function formatSmartShareAdviceField(advice, { volunteerConfirmed = false } = {}) {
  const a = advice && typeof advice === "object" ? advice : computeSmartShareAdvice();
  const statusBadge = a.severity === "loss"
    ? "🚨 **Cảnh báo lỗ CB**"
    : a.severity === "cap_warning"
      ? "⚠️ **Chạm trần CB**"
      : "✅ **CB an toàn**";

  const lines = [
    `${statusBadge} • **${a.card_name}** • Cap còn: **${fmtVnd(a.remaining_cap)}**`,
    `Bank hoàn: **${fmtVnd(a.bank_cb_earned)}**${a.cap_hit ? ` (chạm trần từ ${fmtVnd(a.full_cb_if_uncapped)})` : ""} | Share yêu cầu: **${fmtVnd(a.requested_share)}**`,
    `Lãi/Lỗ ròng: **${fmtSignedVnd(a.net_profit)}** | Hòa vốn: **${fmtVnd(a.breakeven_fixed_share)}**`,
    `Đề xuất \`cashback_share_fixed\`: **${fmtVnd(a.smart_fixed_share)}** (~**${a.smart_effective_pct}%**)${a.bank_cb_earned > 0 ? ` • Giữ lãi **${fmtVnd(a.bank_cb_earned - a.smart_fixed_share)}**` : ""}`,
  ];

  if (a.severity === "loss") {
    const lossAbs = fmtVnd(Math.abs(a.net_profit));
    if (volunteerConfirmed === true) {
      lines.push(`🤝 **Đã đánh dấu Volunteer Share** (chủ động chịu lỗ **-${lossAbs}**).`);
    } else {
      lines.push(`⚠️ **Chịu lỗ tự nguyện:** **-${lossAbs}** nếu vẫn chia mức này (bấm **🤝 Volunteer Share** để ghi nhận tự nguyện hoặc **💡 Dùng Smart Share**).`);
    }
  }

  if (Array.isArray(a.alternative_cards) && a.alternative_cards.length > 0) {
    const alts = a.alternative_cards
      .map((c) => `**${c.card_name}** (còn ${fmtVnd(c.remaining_cb_cap)})`)
      .join(" • ");
    lines.push(`🔄 Thẻ thay thế: ${alts}`);
  }

  const rawValue = lines.join("\n");
  const value = rawValue.length <= MAX_DISCORD_FIELD_LEN
    ? rawValue
    : `${rawValue.slice(0, MAX_DISCORD_FIELD_LEN - 1)}…`;

  return {
    name: "💡 Smart Cashback Advisor",
    value,
    inline: false,
  };
}

export const smartShareAdvisor = {
  computeSmartShareAdvice,
  formatSmartShareAdviceField,
};
export { computeSmartShareAdvice, formatSmartShareAdviceField };
