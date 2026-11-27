/**
 * Purpose: Query pending Auto-Pay batch items for MBB/VIB export and dispatch GitHub Actions .xlsx generation.
 * Owns: dispatchBatchExport (live Turso total calculation + workflow_dispatch).
 * Dependencies: Injected queryNeon, config, and fetchApi.
 * Invariants: Read-only against Turso; never embeds Excel binary libraries in Worker.
 */
const ALLOWED_BANKS = new Set(["MBB", "VIB"]);
const MONTH_RE = /^\d{4}-\d{2}$/;
const WORKFLOW_FILE = "export-batch-xlsx.yml";

export function createBatchExportService({ queryNeon, config, fetchApi }) {
  async function dispatchBatchExport(env, { bank, cycle_month, source_bank = "", send_telegram = true }) {
    const bankCode = String(bank || "").trim().toUpperCase();
    const cycleMonth = String(cycle_month || "").trim();
    if (!ALLOWED_BANKS.has(bankCode)) {
      return { ok: false, status: 400, error: "bank must be MBB or VIB" };
    }
    if (!MONTH_RE.test(cycleMonth)) {
      return { ok: false, status: 400, error: "cycle_month must use YYYY-MM format" };
    }

    const params = [cycleMonth];
    const sourceFilter = String(source_bank || "").trim();
    let sourceClause = "";
    if (sourceFilter) {
      params.push(`%${sourceFilter.toLowerCase()}%`);
      sourceClause = " AND LOWER(COALESCE(sb.name, '')) LIKE $2";
    }
    const rows = await queryNeon(
      env,
      `SELECT i.statement_amount AS amount, c.cluster_name, card.name AS card_name, sb.name AS source_bank_name
       FROM public.card_autopay_items i
       JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
       JOIN public.accounts card ON card.id = i.card_account_id
       LEFT JOIN public.accounts sb ON sb.id = c.source_bank_id
       WHERE c.cycle_month = $1 AND i.statement_amount > 0 AND i.status != 'paid'${sourceClause}
       ORDER BY c.payment_due_day ASC, card.name ASC`,
      params,
    );
    const totalAmount = rows.reduce((sum, row) => sum + Math.round(Number(row.amount || 0)), 0);
    if (!rows.length) {
      return {
        ok: false,
        status: 404,
        error: `No pending card_autopay_items found for ${cycleMonth}${sourceFilter ? ` (${sourceFilter})` : ""}`,
        item_count: 0,
        total_amount: 0,
      };
    }

    const gh = config.github(env);
    if (!gh?.token) {
      return { ok: false, status: 503, error: "FINANCE_GITHUB_TOKEN is not configured on Worker" };
    }
    const repo = gh.repo || "namnt888/finance-manage-ag";
    const ref = gh.branch || "main";
    const res = await fetchApi(
      `https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${gh.token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "finance-manage-ag-bridge/1.0",
        },
        body: JSON.stringify({
          ref,
          inputs: {
            bank: bankCode,
            cycle_month: cycleMonth,
            source_bank: sourceFilter,
            send_telegram: String(send_telegram !== false),
          },
        }),
      },
    );
    if (!res.ok) {
      return { ok: false, status: 502, error: `GitHub workflow_dispatch failed (HTTP ${res.status})` };
    }
    return {
      ok: true,
      status: 202,
      result: {
        status: "dispatched",
        workflow: WORKFLOW_FILE,
        bank: bankCode,
        cycle_month: cycleMonth,
        source_bank: sourceFilter || null,
        item_count: rows.length,
        total_amount: totalAmount,
        send_telegram: send_telegram !== false,
      },
    };
  }

  return { dispatchBatchExport };
}
