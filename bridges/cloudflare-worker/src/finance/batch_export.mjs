/**
 * Purpose: Query pending Auto-Pay batch items for MBB/VIB export and dispatch GitHub Actions .xlsx generation.
 * Owns: dispatchBatchExport (profile validation, live Turso snapshot fingerprint + workflow_dispatch).
 * Dependencies: Injected queryNeon, config, and fetchApi.
 * Invariants: Read-only against Turso; profile/template is version-pinned; never embeds Excel binaries in Worker.
 */
const MONTH_RE = /^\d{4}-\d{2}$/;
const WORKFLOW_FILE = "export-batch-xlsx.yml";

export function createBatchExportService({ queryNeon, config, fetchApi }) {
  async function dispatchBatchExport(env, { bank, cycle_month, source_bank = "", send_telegram = true }) {
    const bankCode = String(bank || "").trim().toUpperCase();
    const cycleMonth = String(cycle_month || "").trim();
    if (!MONTH_RE.test(cycleMonth)) {
      return { ok: false, status: 400, error: "cycle_month must use YYYY-MM format" };
    }

    const profiles = await queryNeon(
      env,
      `SELECT bank_type, template_path, template_sha256, profile_version, note_template
       FROM public.batch_export_profiles
       WHERE bank_type = $1 AND is_active = TRUE
       LIMIT 1`,
      [bankCode],
    );
    if (!profiles.length) {
      return { ok: false, status: 400, error: `No active batch export profile for ${bankCode || "(missing bank)"}` };
    }
    const profile = profiles[0];

    const params = [cycleMonth];
    const sourceFilter = String(source_bank || "").trim();
    let sourceClause = "";
    if (sourceFilter) {
      params.push(`%${sourceFilter.toLowerCase()}%`);
      sourceClause = " AND LOWER(COALESCE(sb.name, '')) LIKE $2";
    }
    const bankParam = `$${params.length + 1}`;
    params.push(bankCode);
    const rows = await queryNeon(
      env,
      `WITH latest_destination AS (
         SELECT bi.target_account_id, bi.cleared_account_id,
                ROW_NUMBER() OVER (PARTITION BY bi.target_account_id ORDER BY bi.created_at DESC, bi.id DESC) AS rn
         FROM public.batch_items bi
         WHERE bi.target_account_id IS NOT NULL
       )
       SELECT i.id AS item_id, i.statement_amount AS amount,
              c.cluster_name, card.name AS card_name, sb.name AS source_bank_name,
              COALESCE(dest.receiver_name, card.receiver_name, '') AS receiver_name,
              COALESCE(NULLIF(dest.account_number, ''), NULLIF(dest.bank_number, ''),
                       NULLIF(card.bank_number, ''), card.account_number, '') AS bank_number,
              COALESCE(dest.bank_receive, card.bank_receive, bm.bank_code, '') AS bank_code,
              COALESCE(export_map.display_name, bm.mbb_name, bm.short_name, '') AS mapped_bank_name
       FROM public.card_autopay_items i
       JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
       JOIN public.accounts card ON card.id = i.card_account_id
       LEFT JOIN latest_destination hist ON hist.target_account_id = card.id AND hist.rn = 1
       LEFT JOIN public.accounts dest ON dest.id = COALESCE(hist.cleared_account_id, card.id)
       LEFT JOIN public.bank_mappings bm ON
         (NULLIF(TRIM(COALESCE(dest.bank_receive, card.bank_receive, '')), '') IS NOT NULL
           AND (UPPER(bm.bank_code) = UPPER(COALESCE(dest.bank_receive, card.bank_receive, ''))
             OR LOWER(bm.short_name) = LOWER(COALESCE(dest.bank_receive, card.bank_receive, ''))
             OR LOWER(COALESCE(bm.aliases, '')) LIKE '%' || LOWER(COALESCE(dest.bank_receive, card.bank_receive, '')) || '%'))
         OR (NULLIF(TRIM(COALESCE(dest.bank_receive, card.bank_receive, '')), '') IS NULL
           AND NULLIF(TRIM(bm.short_name), '') IS NOT NULL
           AND (LOWER(card.name) = LOWER(bm.short_name)
             OR LOWER(card.name) LIKE LOWER(bm.short_name) || ' %'))
       LEFT JOIN public.batch_export_bank_mappings export_map
         ON export_map.export_bank_type = ${bankParam}
        AND (export_map.bank_code = bm.bank_code
          OR UPPER(export_map.bank_code) = UPPER(COALESCE(dest.bank_receive, card.bank_receive, bm.bank_code, '')))
       LEFT JOIN public.accounts sb ON sb.id = c.source_bank_id
       WHERE c.cycle_month = $1
         AND i.statement_amount > 0
         AND i.status NOT IN ('paid', 'manual_paid', 'archived')
         AND (SELECT COALESCE(SUM(t.amount), 0)
              FROM public.transactions t
              WHERE t.account_id = i.card_account_id
                AND t.status = 'posted'
                AND t.type = 'income'
                AND substr(t.occurred_at, 1, 7) = c.cycle_month) < i.statement_amount${sourceClause}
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
    const incomplete = rows.flatMap((row) => {
      const missing = ["receiver_name", "bank_number", "bank_code", "mapped_bank_name"]
        .filter((field) => !String(row[field] || "").trim());
      return missing.length ? [{ card_name: row.card_name, item_id: row.item_id, missing }] : [];
    });
    if (incomplete.length) {
      return {
        ok: false,
        status: 422,
        error: "BATCH_DESTINATION_INCOMPLETE",
        message: "Cập nhật account đích trước khi export; không tự default STK/người/bank nhận.",
        incomplete,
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
            profile_version: String(profile.profile_version),
            batch_fingerprint: await fingerprintRows(rows),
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
        profile_version: Number(profile.profile_version),
        template_path: profile.template_path,
        template_sha256: profile.template_sha256,
        cycle_month: cycleMonth,
        source_bank: sourceFilter || null,
        item_count: rows.length,
        total_amount: totalAmount,
        send_telegram: send_telegram !== false,
      },
    };
  }

  function scheduleAutopayExport(env, args, out, ctx, observer) {
    const exportBank = String(args?.export_bank || args?.batch_bank || out?.export_bank || "").trim().toUpperCase();
    if (!exportBank || !ctx?.waitUntil) return;
    ctx.waitUntil(observer.watch(dispatchBatchExport(env, {
      bank: exportBank,
      cycle_month: out.cycle_month,
      source_bank: out.source_bank_name || "",
      send_telegram: true,
    }), { route: "mcp", operation: "batch_export_dispatch", phase: "post_commit" }));
  }

  async function finalizeAutopay(env, args, out, ctx, observer, syncBatchSheet) {
    const bank = String(args?.export_bank || args?.batch_bank || out?.export_bank || "").trim().toUpperCase();
    if (bank && typeof syncBatchSheet === "function") {
      const sheetSync = syncBatchSheet(env, out.cycle_month, {
        bank, cycle_id: out.cycle_id, cluster_key: out.cluster_key,
      });
      if (args.sync_sheet !== false) {
        try {
          out.sheet_sync = await sheetSync;
          out.sheet_sync_complete = out.sheet_sync?.status === "ok";
          if (!out.sheet_sync_complete) {
            out.sheet_sync_error = out.sheet_sync?.error || out.sheet_sync?.reason || "BATCH_SHEET_SYNC_INCOMPLETE";
          }
        } catch (error) {
          observer.failure({
            route: "mcp",
            operation: "batch_sheet_sync",
            phase: "post_commit",
            error,
            startedAt: performance.now(),
          });
          out.sheet_sync = { status: "error", error: "GAS_BATCH_SYNC_FAILED" };
          out.sheet_sync_complete = false;
          out.sheet_sync_error = "GAS_BATCH_SYNC_FAILED";
        }
      } else if (ctx?.waitUntil) {
        out.sheet_sync = { status: "queued", bank, cycle_id: out.cycle_id };
        ctx.waitUntil(observer.watch(sheetSync, {
          route: "mcp",
          operation: "batch_sheet_sync",
          phase: "post_commit",
        }));
      }
    }
    scheduleAutopayExport(env, args, out, ctx, observer);
    return out;
  }

  return { dispatchBatchExport, scheduleAutopayExport, finalizeAutopay };
}

async function fingerprintRows(rows) {
  const payload = rows.map((row) => [String(row.item_id), Math.round(Number(row.amount || 0))]);
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
