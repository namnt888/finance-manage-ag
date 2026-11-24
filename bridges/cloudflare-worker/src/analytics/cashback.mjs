/**
 * Purpose: Credit-card cashback analytics for MCP (get_finance_cashback_summary).
 * Owns: per-cycle aggregation of v_card_cycle_cashback rows.
 * Dependencies: analytics/common.mjs; injected queryNeon and runtime.
 * Invariants: read-only; cashback math (caps, min spend, shared cashback) stays in the database view; cycles are
 *             YYYY-MM tags compared as strings.
 */
import { CURRENCY, cycleTagArg, intArg, num, shiftMonth, todayVietnam } from "./common.mjs";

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
    const cycles = new Map();
    for (const row of rows) {
      if (!cycles.has(row.cycle_tag)) cycles.set(row.cycle_tag, { cycle_tag: row.cycle_tag, spent_amount: 0, est_cashback: 0, shared_cashback: 0, net_vol_profit: 0, real_awarded: 0, cards: 0, min_spend_met: 0 });
      const c = cycles.get(row.cycle_tag);
      c.spent_amount = num(c.spent_amount + Number(row.spent_amount || 0));
      c.est_cashback = num(c.est_cashback + Number(row.est_cashback || 0));
      c.shared_cashback = num(c.shared_cashback + Number(row.shared_cashback || 0));
      c.net_vol_profit = num(c.net_vol_profit + Number(row.net_vol_profit || 0));
      c.real_awarded = num(c.real_awarded + Number(row.real_awarded || 0));
      c.cards += 1;
      if (Number(row.is_min_spend_met)) c.min_spend_met += 1;
    }
    const byCycle = [...cycles.values()];
    return {
      period,
      currency: CURRENCY,
      total_spent: num(byCycle.reduce((sum, row) => sum + row.spent_amount, 0)),
      total_est_cashback: num(byCycle.reduce((sum, row) => sum + row.est_cashback, 0)),
      total_shared_cashback: num(byCycle.reduce((sum, row) => sum + row.shared_cashback, 0)),
      total_net_vol_profit: num(byCycle.reduce((sum, row) => sum + row.net_vol_profit, 0)),
      total_real_awarded: num(byCycle.reduce((sum, row) => sum + row.real_awarded, 0)),
      by_cycle: byCycle,
      breakdown: rows.map((row) => ({
        ...row,
        spent_amount: num(row.spent_amount),
        est_cashback: num(row.est_cashback),
        shared_cashback: num(row.shared_cashback),
        net_vol_profit: num(row.net_vol_profit),
        real_awarded: num(row.real_awarded),
        is_min_spend_met: Boolean(Number(row.is_min_spend_met)),
      })),
      data_completeness: {
        status: "complete",
        source: "v_card_cycle_cashback (cashback_cycles + posted card spend)",
        served_by: runtime.activeDatabase,
        card_cycle_rows: rows.length,
      },
    };
  }

  return cashbackSummary;
}
