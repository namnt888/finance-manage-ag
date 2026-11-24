/**
 * Purpose: Person debt analytics for MCP (get_finance_person_debts).
 * Owns: per-person aggregation of v_person_cycle_debt cycles.
 * Dependencies: analytics/common.mjs; injected queryNeon and runtime.
 * Invariants: read-only; debt math (final price, cashback share, repayments) stays in the database view; settled
 *             cycles (|net_debt| ≤ 0.009) are hidden unless include_settled=true.
 */
import { CURRENCY, cycleTagArg, num } from "./common.mjs";

export function createPersonDebts({ queryNeon, runtime }) {
  /**
   * get_finance_person_debts. Filters: person_name (partial name or label), cycle_tag (YYYY-MM, exact),
   * include_settled. No pagination; people sorted by outstanding debt desc. Side effects: none.
   */
  async function personDebts(env, args) {
    const params = [];
    const where = [];
    if (args.person_name) {
      params.push(`%${String(args.person_name).trim()}%`);
      where.push(`(LOWER(person_name) LIKE LOWER($${params.length}) OR LOWER(COALESCE(person_label, '')) LIKE LOWER($${params.length}))`);
    }
    if (args.cycle_tag) {
      params.push(cycleTagArg(args.cycle_tag));
      where.push(`debt_cycle_tag = $${params.length}`);
    }
    if (args.include_settled !== true) where.push("ABS(net_debt) > 0.009");
    const rows = await queryNeon(
      env,
      `SELECT person_id, person_name, person_label, debt_cycle_tag, total_original, total_cashback,
              total_final_price, total_repaid, net_debt, txn_count
       FROM public.v_person_cycle_debt
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY person_name ASC, debt_cycle_tag DESC`,
      params
    );
    const people = new Map();
    for (const row of rows) {
      const key = row.person_id || row.person_name;
      if (!people.has(key)) {
        people.set(key, { person_id: row.person_id, person_name: row.person_name, person_label: row.person_label, outstanding_debt: 0, total_lent_final: 0, total_repaid: 0, cycles: [] });
      }
      const entry = people.get(key);
      entry.outstanding_debt = num(entry.outstanding_debt + Number(row.net_debt || 0));
      entry.total_lent_final = num(entry.total_lent_final + Number(row.total_final_price || 0));
      entry.total_repaid = num(entry.total_repaid + Number(row.total_repaid || 0));
      entry.cycles.push({
        cycle_tag: row.debt_cycle_tag,
        total_original: num(row.total_original),
        total_cashback: num(row.total_cashback),
        total_final_price: num(row.total_final_price),
        total_repaid: num(row.total_repaid),
        net_debt: num(row.net_debt),
        transaction_count: Number(row.txn_count || 0),
      });
    }
    const breakdown = [...people.values()].sort((a, b) => b.outstanding_debt - a.outstanding_debt);
    return {
      currency: CURRENCY,
      person_count: breakdown.length,
      total_outstanding_debt: num(breakdown.reduce((sum, row) => sum + row.outstanding_debt, 0)),
      breakdown,
      data_completeness: {
        status: "complete",
        source: "v_person_cycle_debt (posted, not cancelled)",
        served_by: runtime.activeDatabase,
        include_settled: args.include_settled === true,
      },
    };
  }

  return personDebts;
}
