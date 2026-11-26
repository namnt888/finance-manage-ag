/**
 * Purpose: Credit-card cashback analytics for MCP (get_finance_cashback_summary).
 * Owns: per-cycle aggregation of v_card_cycle_cashback rows.
 * Dependencies: analytics/common.mjs; injected queryNeon and runtime.
 * Invariants: read-only; cashback math (caps, min spend, shared cashback) stays in the database view; cycles are
 *             YYYY-MM tags compared as strings.
 */
import { CURRENCY, cycleTagArg, intArg, num, shiftMonth, todayVietnam } from "./common.mjs";
import { summarizeVolunteerCashback } from "./volunteer_cashback.mjs";

export function createCashbackSummary({ queryNeon, runtime }) {
  /**
   * get_finance_cashback_summary. Filters: cycle_tag (exact) or months 1–24 (default 3, ending this VN month),
   * account_name (partial). No pagination; cycles desc then card name. Side effects: none.
   */
  async function cashbackSummary(env, args) {
    const params = [];
    const where = ["cycle_tag IS NOT NULL"];
    let period;
    if (args.cycle_tag) {
      params.push(cycleTagArg(args.cycle_tag));
      where.push(`cycle_tag = $${params.length}`);
      period = { cycle_tag: args.cycle_tag };
    } else {
      const months = intArg(args.months, 3, 1, 24);
      const endMonth = todayVietnam().slice(0, 7);
      const startMonth = shiftMonth(endMonth, -(months - 1));
      params.push(startMonth, endMonth);
      where.push(`cycle_tag >= $${params.length - 1}`, `cycle_tag <= $${params.length}`);
      period = { start_cycle: startMonth, end_cycle: endMonth, months };
    }
    if (args.account_name) {
      params.push(`%${String(args.account_name).trim()}%`);
      where.push(`LOWER(account_name) LIKE LOWER($${params.length})`);
    }
    const rows = await queryNeon(
      env,
      `SELECT account_id, account_name, cycle_tag, spent_amount, min_spend_required, is_min_spend_met,
              est_cashback, max_cashback_cap, remaining_cb_cap, shared_cashback, net_vol_profit, real_awarded
       FROM public.v_card_cycle_cashback
       WHERE ${where.join(" AND ")}
       ORDER BY cycle_tag DESC, account_name ASC`,
      params
    );
    const volunteerParams = [];
    const volunteerWhere = ["t.status='posted'", "t.cancelled_at IS NULL"];
    if (args.cycle_tag) {
      volunteerParams.push(period.cycle_tag);
      volunteerWhere.push(`COALESCE(t.persisted_cycle_tag, substr(CAST(t.occurred_at AS TEXT),1,7)) = $${volunteerParams.length}`);
    } else {
      const endMonth = todayVietnam().slice(0, 7);
      const startMonth = shiftMonth(endMonth, -(intArg(args.months, 3, 1, 24) - 1));
      volunteerParams.push(startMonth, endMonth);
      volunteerWhere.push(`COALESCE(t.persisted_cycle_tag, substr(CAST(t.occurred_at AS TEXT),1,7)) >= $${volunteerParams.length - 1}`);
      volunteerWhere.push(`COALESCE(t.persisted_cycle_tag, substr(CAST(t.occurred_at AS TEXT),1,7)) <= $${volunteerParams.length}`);
    }
    if (args.account_name) {
      volunteerParams.push(`%${String(args.account_name).trim()}%`);
      volunteerWhere.push(`LOWER(a.name) LIKE LOWER($${volunteerParams.length})`);
    }
    const volunteerTxns = await queryNeon(
      env,
      `SELECT t.id,t.amount,t.final_price,t.subtype,t.notes,
                COALESCE(t.persisted_cycle_tag, substr(CAST(t.occurred_at AS TEXT),1,7)) AS cycle_tag,
                t.cashback_share_percent,t.cashback_share_fixed,
                t.account_id,
                a.name AS account_name,
                a.type AS account_type,
                ROUND(COALESCE(t.amount,0)*COALESCE(t.cashback_share_percent,0)/100.0)+COALESCE(t.cashback_share_fixed,0) AS shared_cashback,
                entry.total_real_cashback AS real_awarded
         FROM public.transactions t
         LEFT JOIN public.accounts a ON a.id=t.account_id
         LEFT JOIN (
           SELECT transaction_id, SUM(amount) AS total_real_cashback
           FROM public.cashback_entries
           WHERE LOWER(COALESCE(mode,'virtual'))='real'
           GROUP BY transaction_id
         ) entry ON entry.transaction_id=t.id
         WHERE ${volunteerWhere.join(" AND ")}
           AND t.type='expense'
           AND (t.subtype IN ('lent','installment') OR LOWER(COALESCE(t.notes,'')) LIKE '%góp%' OR LOWER(COALESCE(t.notes,'')) LIKE '%trả góp%' OR LOWER(COALESCE(t.notes,'')) LIKE '%installment%')
         ORDER BY t.occurred_at DESC`,
      volunteerParams,
    );
    const ineligibleInstallments = new Map();
    for (const txn of volunteerTxns) {
      const isInstallment = String(txn.subtype || "").toLowerCase() === "installment"
        || /góp|trả góp|installment/i.test(String(txn.notes || ""));
      if (!isInstallment || txn.account_type !== "credit_card" || /\bvib\b/i.test(String(txn.account_name || ""))) continue;
      const key = `${txn.account_id}|||${txn.cycle_tag}`;
      ineligibleInstallments.set(key, (ineligibleInstallments.get(key) || 0) + 1);
    }

    const volunteerDetail = volunteerTxns.map((row) => ({
      ...row,
      amount: num(row.amount),
      shared_cashback: num(row.shared_cashback),
      real_cashback_earned: row.real_awarded == null ? null : num(row.real_awarded),
      savings_interest_offset: null,
    }));
    const volunteer = summarizeVolunteerCashback(volunteerDetail);
    const cycleRows = rows.map((row) => {
      const ineligible_installment_count = ineligibleInstallments.get(`${row.account_id}|||${row.cycle_tag}`) || 0;
      return ineligible_installment_count
        ? {
            ...row,
            is_min_spend_met: null,
            min_spend_needed: null,
            est_cashback: null,
            remaining_cb_cap: null,
            net_vol_profit: null,
            ineligible_installment_count,
            cashback_estimate_status: "unknown_ineligible_installments",
          }
        : row;
    });
    const cycles = new Map();
    for (const row of cycleRows) {
      if (!cycles.has(row.cycle_tag)) cycles.set(row.cycle_tag, {
        cycle_tag: row.cycle_tag, spent_amount: 0, est_cashback: 0, shared_cashback: 0,
        net_vol_profit: 0, real_awarded: 0, cards: 0, min_spend_met: 0, ineligible_installment_count: 0,
        has_unknown_estimate: false,
      });
      const c = cycles.get(row.cycle_tag);
      c.spent_amount = num(c.spent_amount + Number(row.spent_amount || 0));
      if (row.est_cashback == null) c.has_unknown_estimate = true;
      else c.est_cashback = num(c.est_cashback + Number(row.est_cashback));
      c.shared_cashback = num(c.shared_cashback + Number(row.shared_cashback || 0));
      if (row.net_vol_profit == null) c.has_unknown_estimate = true;
      else c.net_vol_profit = num(c.net_vol_profit + Number(row.net_vol_profit));
      c.real_awarded = num(c.real_awarded + Number(row.real_awarded || 0));
      c.ineligible_installment_count += row.ineligible_installment_count || 0;
      c.cards += 1;
      if (row.is_min_spend_met == null) c.has_unknown_estimate = true;
      else if (Number(row.is_min_spend_met)) c.min_spend_met += 1;
    }
    const byCycle = [...cycles.values()].map(({ has_unknown_estimate, ineligible_installment_count, ...row }) => ({
      ...row,
      est_cashback: has_unknown_estimate ? null : row.est_cashback,
      net_vol_profit: has_unknown_estimate ? null : row.net_vol_profit,
      min_spend_met: has_unknown_estimate ? null : row.min_spend_met,
      ...(ineligible_installment_count ? {
        ineligible_installment_count,
        cashback_estimate_status: "partial_unknown",
      } : {}),
    }));
    const total = (key) => byCycle.some((row) => row[key] == null)
      ? null
      : num(byCycle.reduce((sum, row) => sum + Number(row[key] || 0), 0));
    return {
      period,
      currency: CURRENCY,
      total_spent: total("spent_amount"),
      total_est_cashback: total("est_cashback"),
      total_shared_cashback: total("shared_cashback"),
      total_net_vol_profit: total("net_vol_profit"),
      total_real_awarded: total("real_awarded"),
      real_cashback_earned: volunteer.total_real_cashback,
      volunteer_cashback_cost: volunteer.total_volunteer_cashback_cost,
      savings_interest_offset: null,
      net_volunteer_balance: null,
      by_cycle: byCycle,
      breakdown: cycleRows.map((row) => ({
        ...row,
        spent_amount: num(row.spent_amount),
        est_cashback: row.est_cashback == null ? null : num(row.est_cashback),
        shared_cashback: num(row.shared_cashback),
        net_vol_profit: row.net_vol_profit == null ? null : num(row.net_vol_profit),
        real_awarded: num(row.real_awarded),
        is_min_spend_met: row.is_min_spend_met == null ? null : Boolean(Number(row.is_min_spend_met)),
      })),
      volunteer_detail: volunteer.detail,
      data_completeness: {
        status: "partial",
        source: "v_card_cycle_cashback (cashback_cycles + posted card spend)",
        served_by: runtime.activeDatabase,
        card_cycle_rows: rows.length,
        limitations: [
          "Transaction-level real cashback is unknown when no real entry is recorded.",
          "Legacy SQLite cashback entries remain unknown until their mode is explicitly evidenced.",
          "Savings interest has not been explicitly allocated to volunteer cashback.",
          "A cycle containing a non-VIB installment has unknown cashback estimate, cap remainder, and minimum-spend status because the stored aggregate cannot be safely recomputed.",
        ],
      },
    };
  }

  return cashbackSummary;
}
