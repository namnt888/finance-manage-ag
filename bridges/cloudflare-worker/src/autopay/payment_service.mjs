/**
 * Purpose: Bind an Auto-Pay second-step decision to its saved statement.
 * Owns: Reading the payment version, validating the two frozen leg IDs per item,
 * and constructing the statement guards and bookkeeping for the ledger's batch.
 * Dependencies: Injected primary query; SQLite/libSQL expressions.
 * Invariants: A changed statement, missing leg or concurrent payment aborts the whole batch.
 */
import { PublicError } from "../core/errors.mjs";
const cycleSelect = `SELECT c.id,c.cycle_month,c.cluster_name,c.source_bank_id,c.status,c.due_date,a.name AS bank_name
  FROM public.card_autopay_cycles c JOIN public.accounts a ON a.id=c.source_bank_id WHERE c.id=$1`;
// Match discoverCardClusters' posted card-income coverage, including manually recorded repayments.
const paidInMonth = (card, month) => `(SELECT COALESCE(SUM(amount),0) FROM public.transactions
  WHERE status='posted' AND type='income' AND account_id=${card} AND substr(occurred_at,1,7)=${month})`;
const itemSelect = `SELECT i.id,i.card_account_id,i.statement_amount,i.status,i.bank_out_txn_id,i.card_in_txn_id,a.name AS card_name,
  ${paidInMonth("i.card_account_id", "c.cycle_month")} AS paid_in_month
  FROM public.card_autopay_items i JOIN public.card_autopay_cycles c ON c.id=i.cycle_id
  JOIN public.accounts a ON a.id=i.card_account_id WHERE i.cycle_id=$1 ORDER BY i.id`;
const alreadyCovered = i => i.statement_amount <= 0 || i.bank_out_txn_id
  || ["paid", "manual_paid", "archived"].includes(i.status)
  || i.paid_in_month >= i.statement_amount;

export async function readAutopayPayment(queryPrimary, env, cycleId) {
  const [cycles, items] = await Promise.all([queryPrimary(env, cycleSelect, [cycleId]), queryPrimary(env, itemSelect, [cycleId])]);
  if (!cycles.length) throw new PublicError("Không tìm thấy kỳ Auto-Pay hoặc tài khoản nguồn.");
  return { cycle: cycles[0], items };
}

export function autopayTransactions({ cycle, items }) {
  if (["completed", "skipped_zero"].includes(cycle.status)) return [];
  return items.flatMap((i) => {
    if (Boolean(i.bank_out_txn_id) !== Boolean(i.card_in_txn_id)) throw new PublicError("Auto-Pay thiếu một vế. Hãy đối soát trước khi tiếp tục.");
    if (alreadyCovered(i)) return [];
    if (i.paid_in_month > 0) throw new PublicError("Thẻ đã được thanh toán một phần. Hãy đối soát sao kê trước khi ghi Auto-Pay.");
    const common = { amount: i.statement_amount, category_name: "Internal Transfer" };
    return [
      { ...common, type: "expense", account_name: cycle.bank_name, notes: `Auto-pay thanh toán thẻ ${i.card_name} kỳ ${cycle.cycle_month}`, idempotency_key: `autopay:${i.id}:out` },
      { ...common, type: "income", account_name: i.card_name, notes: `Từ ${cycle.bank_name} thanh toán sao kê kỳ ${cycle.cycle_month}`, idempotency_key: `autopay:${i.id}:in` },
    ];
  });
}

// SQLite lazily evaluates CASE. An invalid JSON document deliberately aborts the
// write transaction on mismatch; a zero-row UPDATE alone would silently succeed.
const requireRow = (predicate, params) => ({
  sql: `SELECT CASE WHEN (${predicate}) THEN 1 ELSE json('stale Auto-Pay decision') END`, params,
});
export function autopayCommitFence({ cycle, items }, plans) {
  const before = [
    requireRow(`EXISTS (SELECT 1 FROM public.card_autopay_cycles WHERE id=$1 AND source_bank_id=$2 AND cycle_month=$3 AND due_date=$4 AND status=$5)
      AND (SELECT COUNT(*) FROM public.card_autopay_items WHERE cycle_id=$1)=$6`,
    [cycle.id, cycle.source_bank_id, cycle.cycle_month, cycle.due_date, cycle.status, items.length]),
  ];
  const after = [];
  let offset = 0;
  for (const item of items) {
    before.push(requireRow(`EXISTS (SELECT 1 FROM public.card_autopay_items WHERE id=$1 AND cycle_id=$2 AND card_account_id=$3
      AND statement_amount=$4 AND status=$5 AND bank_out_txn_id IS $6 AND card_in_txn_id IS $7)
      AND ${paidInMonth("$3", "$8")}=$9`,
    [item.id, cycle.id, item.card_account_id, item.statement_amount, item.status, item.bank_out_txn_id, item.card_in_txn_id, cycle.cycle_month, item.paid_in_month]));
    if (alreadyCovered(item)) continue;
    const [debit, credit] = plans.slice(offset, offset + 2);
    offset += 2;
    if (debit?.summary_targets.account !== cycle.source_bank_id || credit?.summary_targets.account !== item.card_account_id
        || debit.legs.length !== 1 || credit.legs.length !== 1) throw new PublicError("Liên kết tài khoản Auto-Pay đã thay đổi.");
    const ids = [debit.result.id, credit.result.id];
    after.push(requireRow("2=(SELECT COUNT(*) FROM public.transactions WHERE id IN ($1,$2))", ids));
    after.push({ sql: `UPDATE public.card_autopay_items SET status='paid', bank_out_txn_id=$1, card_in_txn_id=$2 WHERE id=$3`, params: [...ids, item.id] });
  }
  if (!offset || plans.length !== offset) throw new PublicError("Danh sách thẻ Auto-Pay đã thay đổi.");
  // Manual coverage may later be corrected. Only persist completion when every
  // positive statement has durable receipt links; otherwise discovery derives it.
  after.push({ sql: `UPDATE public.card_autopay_cycles SET status='completed', completed_at=datetime('now'), updated_at=datetime('now')
    WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM public.card_autopay_items WHERE cycle_id=$1 AND statement_amount>0
      AND (bank_out_txn_id IS NULL OR card_in_txn_id IS NULL))`, params: [cycle.id] });
  return { before, after };
}
