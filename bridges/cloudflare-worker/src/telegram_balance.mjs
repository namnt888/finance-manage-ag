function foldText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const STOP_WORDS = new Set([
  "so", "du", "the", "card", "tai", "khoan", "bank", "cua", "tui", "toi",
  "minh", "cho", "toi", "xem", "check", "kha", "dung", "han", "muc",
  "cashback", "cb", "con", "bao", "nhieu", "hien", "tai", "la", "dang",
  "va", "voi", "khong", "ko", "phai", "not", "please", "giup",
]);

export function resolveTelegramBalanceIntent(text, accounts) {
  const raw = String(text || "").trim();
  const folded = foldText(raw);
  if (!/(^|\s)(so du|balance|kha dung|han muc)(\s|$)/i.test(folded)) return null;

  const wantsCards = /(^|\s)(the|card)(\s|$)/.test(folded);
  const wantsBanks = /(^|\s)(tai khoan|bank|tk)(\s|$)/.test(folded);
  const excludesMom = /khong phai mom|ko phai mom|khong mom|ko mom|cua tui|cua toi|cua minh/.test(folded);
  const tokens = folded
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token) && !/^\d+$/.test(token));
  if (!tokens.length) {
    return {
      ambiguous: true,
      reason: "Bạn muốn xem tài khoản hoặc thẻ nào? Ví dụ: `số dư thẻ VIB` hoặc `số dư TPBank và Sacombank`.",
      matchedAccounts: [],
    };
  }

  const scored = accounts
    .filter((account) => {
      if (wantsCards && account.type !== "credit_card") return false;
      if (wantsBanks && account.type === "credit_card") return false;
      const accountName = foldText(account.name);
      if (excludesMom && /(^|\s)mom($|\s)/.test(accountName)) return false;
      return true;
    })
    .map((account) => {
      const name = foldText(account.name);
      const exactPhrase = tokens.join(" ");
      const phraseScore = name === exactPhrase ? 200 : (name.includes(exactPhrase) ? 100 : 0);
      const score = tokens.reduce((total, token) => total + (
        name === token || name.split(" ").includes(token) ? 1 : 0
      ), 0) + phraseScore;
      return { account, score };
    })
    .filter((entry) => entry.score > 0);

  if (!scored.length) {
    return {
      ambiguous: true,
      reason: "Mình chưa xác định đúng tài khoản/thẻ từ Live DB. Bạn gửi tên đầy đủ như `VIB`, `Vib Max`, `TPBank` hoặc `Sacombank` nhé.",
      matchedAccounts: [],
    };
  }

  const maximumScore = Math.max(...scored.map((entry) => entry.score));
  const matched = scored
    .filter((entry) => entry.score === maximumScore)
    .map((entry) => entry.account)
    .slice(0, 12);
  if (!matched.length || matched.length > 12) {
    return {
      ambiguous: true,
      reason: "Có nhiều tài khoản khớp. Bạn nói rõ loại `thẻ` hoặc `tài khoản`, kèm tên ngân hàng nhé.",
      matchedAccounts: [],
    };
  }
  const types = new Set(matched.map((account) => account.type === "credit_card" ? "card" : "bank"));
  if (types.size > 1 && !wantsCards && !wantsBanks) {
    return {
      ambiguous: true,
      reason: "Tên này có cả tài khoản ngân hàng và thẻ tín dụng. Bạn muốn `số dư tài khoản ...` hay `số dư thẻ ...`?",
      matchedAccounts: [],
    };
  }
  return {
    ambiguous: false,
    matchedAccounts: matched,
    excludesMom,
    scope: wantsCards ? "card" : wantsBanks ? "bank" : null,
  };
}

export function formatTelegramBalanceCards(rows, elapsedMs = 0) {
  const banks = rows.filter((row) => row.type !== "credit_card");
  const cards = rows.filter((row) => row.type === "credit_card");
  const sections = [];
  if (banks.length) {
    sections.push([
      `🏦 *Tài khoản ngân hàng*`,
      banks.map((row) => [
        `🏦 *${row.account_name}*`,
        `• Số dư riêng: *${formatVnd(row.own_balance)}*`,
        `• Tổng khả dụng: *${formatVnd(row.available_balance)}*`,
      ].join("\n")).join("\n──────────────\n"),
    ].join("\n"));
  }
  if (cards.length) {
    sections.push([
      `💳 *Thẻ tín dụng*`,
      cards.map((row) => [
        `💳 *${row.account_name}*`,
        `• Khả dụng: *${formatVnd(row.available_balance)}*`,
        `• Dư nợ: *${formatVnd(row.utilized_debt)}*`,
        `• Hạn mức: ${formatVnd(row.effective_credit_limit)}`,
        `• CB còn: ${row.remaining_cb_cap == null ? "—" : formatVnd(row.remaining_cb_cap)}`,
      ].join("\n")).join("\n──────────────\n"),
    ].join("\n"));
  }
  const footer = elapsedMs > 0 ? `\n\n_⚡ Live DB • Fast-Path (0 token • ${elapsedMs}ms)_` : "";
  return `${sections.join("\n\n──────────────\n")}${footer}`;
}

function formatVnd(value) {
  return `${Math.round(Number(value || 0)).toLocaleString("vi-VN")} ₫`;
}
