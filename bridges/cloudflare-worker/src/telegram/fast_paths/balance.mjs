/**
 * Purpose: Handle deterministic balance and reconciliation requests.
 * Owns: Intent resolution and formatting of read-only balance replies.
 * Dependencies: Injected finance read service and pure balance formatters.
 * Invariants: No AI provider or financial write; values originate from database reads.
 */
import { extractTelegramClaimedBalance, formatTelegramBalanceCards, formatTelegramBalanceReconciliation,
  isTelegramBalanceReconciliation, isTelegramRecentTransactionRequest, resolveTelegramBalanceIntent } from "../../telegram_balance.mjs";
import { fmtVnd } from "../formatters.mjs";

export function createTelegramBalanceFastPath({ reads }) {
  async function handleTelegramBalanceFastPath(env, text, startedAt = Date.now()) {
    if (isTelegramBalanceReconciliation(text)) {
      const claimedBalance = extractTelegramClaimedBalance(text);
      if (!claimedBalance || !/(^|\s)vib(\s|$)/i.test(text)) {
        return {
          handled: true,
          text: "🔎 Gửi số từ app để đối soát, ví dụ:\n`/trace VIB 224284848`\nMình sẽ tự so với Live DB, không sửa dữ liệu.",
        };
      }
      const [balanceRows, aggregateRows, recentRows] = await reads.getBalanceTrace(env);
      const dbBalance = Number(balanceRows[0]?.available_balance || 0);
      const gap = claimedBalance - dbBalance;
      const recentPayments = Number(aggregateRows[0]?.recent_payments || 0);
      return {
        handled: true,
        text: formatTelegramBalanceReconciliation({
          claimedBalance,
          dbBalance,
          gap,
          recentPayments,
          residualGap: gap - recentPayments,
          excludedInstallmentExpenses: Number(aggregateRows[0]?.excluded_installment_expenses || 0),
          latestTransactions: recentRows,
          elapsedMs: Date.now() - startedAt,
        }),
      };
    }
    const accounts = await reads.listActiveAccounts(env);
    const intent = resolveTelegramBalanceIntent(text, accounts);
    if (!intent) return null;
    if (intent.ambiguous) {
      return {
        handled: true,
        text: `💬 ${intent.reason}`,
      };
    }

    const names = intent.matchedAccounts.map((account) => account.name);
    const recentRequest = isTelegramRecentTransactionRequest(text);
    const [rows, recentTransactions] = await Promise.all([
      reads.getBalances(env, names),
      recentRequest ? reads.getRecentTransactions(env, names, 1) : Promise.resolve([]),
    ]);
    if (!rows.length) {
      return {
        handled: true,
        text: "⚠️ Live DB không trả về số dư cho lựa chọn này. Bạn nhắn lại tên tài khoản/thẻ đầy đủ để mình kiểm tra.",
      };
    }
    if (recentRequest) {
      const recentText = recentTransactions.length
        ? recentTransactions.map((row) =>
          `• \`${row.dt}\` *${row.account_name || "-"}*: *${fmtVnd(row.amount)}* (${row.type}) — ${row.notes || "-"}`
        ).join("\n")
        : "• Chưa có giao dịch posted nào khớp tài khoản.";
      return {
        handled: true,
        text: `${formatTelegramBalanceCards(rows)}\n\n🕒 *Giao dịch gần nhất:*\n${recentText}\n\n_⚡ Live DB • Fast-Path (0 token • ${Date.now() - startedAt}ms)_`,
      };
    }
    return {
      handled: true,
      text: formatTelegramBalanceCards(rows, Date.now() - startedAt),
    };
  }
  return handleTelegramBalanceFastPath;
}
