import { mapManualBatchSheetRows } from "./gas_batch_rows.mjs";
/**
 * Purpose: Refresh a person/cycle sheet or the Auto-Pay batch projection from committed primary data.
 * Owns: GAS timeout policy, bounded response, FULL_SYNC (person debt) payload and BATCH_SYNC/prune payload.
 * Dependencies: Injected primary query/receipt parser, core date formatting and fetch.
 * Invariants: Never mutates or retries the ledger. Called after commit or by explicit sync request.
 *
 * Domain split (Worker side mirrors the GAS side in scripts/sheet-sync/Code.js):
 *  - `syncPersonSheet` — Person Debt Sheet Sync (FULL_SYNC/FULL_SYNC_YEAR). Person/cycle tabs only.
 *  - `syncBatchSheet` — Bulk Payment / Auto-Pay Sheet Sync & Prune (BATCH_SYNC, `eMB_BulkPayment`).
 * Business logic of the two flows is kept separate; only low-level helpers
 * (bounded JSON read, timeout) are shared so editing one flow cannot break the other.
 */
import { formatVietnamTimestamp } from "../core/dates.mjs";
import { stableStringify } from "../core/canonical_json.mjs";

export function gasSyncTimeoutMs(env) {
  const configured = Number.parseInt(String(env?.GAS_SYNC_TIMEOUT_MS || ""), 10);
  return Number.isFinite(configured) ? Math.min(30000, Math.max(3000, configured)) : 15000;
}

async function readBoundedJson(response, maxBytes = 65536) {
  const contentLength = Number.parseInt(response.headers.get("Content-Length") || "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new Error(`GAS response exceeded ${maxBytes} bytes`);
  }
  if (!response.body) return { status: response.status };
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`GAS response exceeded ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(buffer);
  try {
    return JSON.parse(text);
  } catch {
    return { status: response.status, invalid_response: true };
  }
}

/** A post-commit (or explicitly requested) refresh, not a ledger command. No DML, replay or rollback; one GAS POST. */
export async function syncPersonSheet({ queryPrimary, parseJsonObject }, env, personName, cycleTag, externalSignal = null, personId) {
  if (!personName || personId === null) return null;
  const querySheet = (sql, params = []) => queryPrimary(env, sql, params);
  const pRows = await querySheet(
    `SELECT
       p.id, p.name,
       COALESCE(p.sheet_mode, 'cycle') AS sheet_mode,
       COALESCE(NULLIF(dc.sheet_url, ''), CASE WHEN p.sheet_url LIKE 'https://script.google.com/%' THEN p.sheet_url ELSE NULL END) AS gas_url,
       COALESCE(
         NULLIF(dc.spreadsheet_url, ''),
         CASE WHEN LOWER(COALESCE(p.sheet_mode, '')) = 'year' THEN COALESCE(NULLIF(p.sheet_year_url, ''), p.sheet_url) ELSE p.sheet_url END
       ) AS spreadsheet_url,
       p.sheet_receipt_info,
       COALESCE(p.sheet_show_bank_account, false) AS sheet_show_bank_account,
       COALESCE(p.sheet_show_qr_image, false) AS sheet_show_qr_image
     FROM public.people p
     LEFT JOIN public.deploy_configs dc ON dc.person_id = p.id AND dc.type = 'people_sync'
     WHERE ${personId !== undefined ? "p.id = $1" : "LOWER(p.name) = LOWER(TRIM($1)) OR LOWER(COALESCE(p.label, '')) = LOWER(TRIM($1))"}
     LIMIT 1`,
    [personId ?? personName]
  );
  if (!pRows.length) {
    return {
      status: "skipped",
      reason: `Person not found: ${personName}`,
      person: personName,
      cycle_tag: cycleTag || null,
    };
  }
  if (!pRows[0].gas_url) {
    return {
      status: "skipped",
      reason: "No GAS Web App URL configured in deploy_configs or people.sheet_url",
      person: pRows[0].name,
      cycle_tag: cycleTag || null,
    };
  }
  const person = pRows[0];
  const sheetMode = String(person.sheet_mode || "cycle").trim().toLowerCase() === "year" ? "year" : "cycle";
  const sharedPeople = person.spreadsheet_url
    ? await querySheet(
        `SELECT p.id, p.name, COALESCE(p.label, p.name) AS label
         FROM public.people p
         LEFT JOIN public.deploy_configs dc ON dc.person_id = p.id AND dc.type = 'people_sync'
         WHERE COALESCE(
                 NULLIF(dc.spreadsheet_url, ''),
                 CASE WHEN LOWER(COALESCE(p.sheet_mode, '')) = 'year'
                   THEN COALESCE(NULLIF(p.sheet_year_url, ''), p.sheet_url)
                   ELSE p.sheet_url
                 END
               ) = $1
           AND LOWER(COALESCE(p.sheet_mode, 'cycle')) = $2
           AND COALESCE(
                 NULLIF(dc.sheet_url, ''),
                 CASE WHEN p.sheet_url LIKE 'https://script.google.com/%' THEN p.sheet_url ELSE NULL END
               ) = $3
         ORDER BY p.name`,
        [person.spreadsheet_url, sheetMode, person.gas_url],
      )
    : [person];
  const personIds = (sharedPeople.length ? sharedPeople : [person]).map((row) => row.id);
  const personNames = new Map((sharedPeople.length ? sharedPeople : [person]).map((row) => [String(row.id), row.label || row.name]));
  const personRefs = personIds.map((_, index) => `$${index + 1}`).join(", ");
  const subscriptionRows = await querySheet(
    `SELECT sub.person_id, srv.name AS service_name, sub.slot_number, srv.total_slots
     FROM public.subscriptions sub
     JOIN public.services srv ON srv.id = sub.service_id
     WHERE sub.person_id IN (${personRefs})
       AND sub.is_active = true
       AND srv.is_active = true`,
    personIds,
  );
  const subscriptionSlots = new Map(subscriptionRows.map((row) => [
    `${row.person_id}:${String(row.service_name).toLowerCase()}`,
    row,
  ]));
  const rawCycleTag = String(cycleTag || "").trim();
  const yearMatch = sheetMode === "year" ? /^(\d{4})(?:-\d{2})?$/.exec(rawCycleTag) : null;
  const targetYear = yearMatch ? yearMatch[1] : null;
  const targetTab = targetYear || rawCycleTag;

  const cycleFilterSql = targetYear
    ? `(COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) = $${personIds.length + 1}
        OR COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) LIKE $${personIds.length + 2})`
    : `COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) = $${personIds.length + 1}`;
  const cycleParams = targetYear
    ? [...personIds, targetYear, `${targetYear}-%`]
    : [...personIds, rawCycleTag];

  const txns = await querySheet(
    `SELECT
       t.id, t.type, t.subtype,
       t.occurred_at,
       t.notes,
       COALESCE(t.amount, 0) AS amount,
       t.person_id,
       COALESCE(t.cashback_share_percent, 0) AS cashback_share_percent,
       COALESCE(t.cashback_share_fixed, 0) AS cashback_share_fixed,
       COALESCE(
         NULLIF(t.shop_source, ''),
         NULLIF(s.name, ''),
         CASE
           WHEN LOWER(COALESCE(t.notes, '')) LIKE '%google one%' THEN 'Google One'
           WHEN LOWER(COALESCE(t.notes, '')) LIKE '%youtube%' THEN 'YouTube'
           WHEN LOWER(COALESCE(t.notes, '')) LIKE '%icloud%' THEN 'iCloud'
           ELSE NULL
         END,
         a.name,
         ''
       ) AS shop_source,
       COALESCE(t.recon, '') AS recon,
       COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) AS resolved_cycle_tag
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.shops s ON s.id = t.shop_id
     WHERE t.person_id IN (${personRefs})
       AND t.status = 'posted'
       AND COALESCE(t.is_sync_sheet, true) = true
       AND ${cycleFilterSql}
     ORDER BY t.occurred_at ASC, t.created_at ASC`,
    cycleParams
  );

  const records = txns.map((r) => {
    let notes = r.notes || "";
    if (personIds.length > 1) {
      const owner = personNames.get(String(r.person_id)) || "Unknown";
      const slot = [...subscriptionSlots.values()].find((row) =>
        String(row.person_id) === String(r.person_id)
        && notes.toLowerCase().includes(String(row.service_name).toLowerCase()));
      notes = slot
        ? `${owner} [${slot.service_name} slot ${slot.slot_number}/${slot.total_slots}]: ${notes}`
        : `${owner}: ${notes}`;
    }
    return {
      id: r.id,
      type: r.type,
      subtype: r.subtype,
      occurred_at: formatVietnamTimestamp(r.occurred_at),
      notes,
      amount: Math.round(Number(r.amount || 0)),
      cashback_share_percent: Number(r.cashback_share_percent || 0) > 0 ? Number(r.cashback_share_percent) : "",
      cashback_share_fixed: Number(r.cashback_share_fixed || 0) > 0 ? Math.round(Number(r.cashback_share_fixed)) : "",
      shop_source: r.shop_source || "",
      recon: r.recon || "",
      cycle_tag: r.resolved_cycle_tag || targetTab,
    };
  });

  const receipt = parseJsonObject(person.sheet_receipt_info);
  const bankInfoStr =
    receipt.bank_receive && receipt.account_number && receipt.receiver_name
      ? `${receipt.bank_receive} ${receipt.account_number} ${receipt.receiver_name}`
      : "";

  const gasTimeoutMs = gasSyncTimeoutMs(env);
  try {
    const gasRes = await fetch(person.gas_url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "FULL_SYNC",
        table: "transactions",
        record: {
          cycle_tag: targetTab,
          target_sheet_tab: targetTab,
          target_tab: targetTab,
          requested_cycle_tag: rawCycleTag,
          sheet_mode: sheetMode,
          records,
          sheet_bank_info: bankInfoStr,
          sheet_full_img: receipt.sheet_full_img || "",
          sheet_show_bank_account: Boolean(person.sheet_show_bank_account),
          sheet_show_qr_image: Boolean(person.sheet_show_qr_image),
        },
      }),
      redirect: "follow",
      signal: externalSignal
        ? AbortSignal.any([externalSignal, AbortSignal.timeout(gasTimeoutMs)])
        : AbortSignal.timeout(gasTimeoutMs),
    });
    const gasJson = await readBoundedJson(gasRes);
    if (!gasRes.ok || !gasJson || typeof gasJson !== "object" || Array.isArray(gasJson) || gasJson.error
        || gasJson.success === false || gasJson.status === "error" || gasJson.invalid_response
        || (gasJson.success !== true && gasJson.status !== "ok")) {
      return {
        status: "error",
        person: person.name,
        sheet_people: personIds.map((id) => personNames.get(String(id))),
        sheet_mode: sheetMode,
        cycle_tag: rawCycleTag,
        target_tab: targetTab,
        matched_count: records.length,
        synced_count: 0,
        http_status: gasRes.status,
        count: records.length,
        gas: { error: "GAS request failed" },
      };
    }
    const syncedCount = Number.isSafeInteger(gasJson.count) ? gasJson.count : records.length;
    return {
      status: "ok",
      person: person.name,
      sheet_people: personIds.map((id) => personNames.get(String(id))),
      sheet_mode: sheetMode,
      cycle_tag: rawCycleTag,
      target_tab: targetTab,
      matched_count: records.length,
      synced_count: syncedCount,
      count: records.length,
      spreadsheet_url: person.spreadsheet_url || null,
      gas: {
        ...(gasJson.success === true ? { success: true } : {}),
        ...(gasJson.status === "ok" ? { status: "ok" } : {}),
        ...(gasJson.action === "full_sync" ? { action: "full_sync" } : {}),
        ...(Number.isSafeInteger(gasJson.count) ? { count: gasJson.count } : {}),
      },
    };
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || /timeout|timed out|abort/i.test(String(err?.message || err));
    return {
      status: timedOut ? "timeout" : "error",
      person: person.name,
      sheet_mode: sheetMode,
      cycle_tag: rawCycleTag,
      target_tab: targetTab,
      matched_count: records.length,
      synced_count: 0,
      count: records.length,
      timeout_ms: gasTimeoutMs,
      error: timedOut ? "GAS_SYNC_TIMEOUT" : "GAS_SYNC_FAILED",
      message: timedOut
        ? `GAS không phản hồi trong ${gasTimeoutMs}ms. Giao dịch DB đã được giữ; không tự gọi lại.`
        : "GAS sync thất bại. Giao dịch DB đã được giữ.",
    };
  }
}

/**
 * Sprint 7C: Push Turso card_autopay_items projection to Google Sheet via GAS BATCH_SYNC.
 * Non-blocking / fail-open: returns { status: "skipped" } when no BATCH_SHEET_GAS_URL or
 * deploy_configs(type='batch_sync') is configured; never mutates the ledger.
 */
export async function syncBatchSheet({ queryPrimary, fetchApi = (...args) => globalThis.fetch(...args) }, env, cycleMonth, options = {}) {
  const month = String(cycleMonth || "").trim();
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return { status: "skipped", reason: `Invalid cycle_month: ${month}`, cycle_month: month };
  }

  // Prune needs the card's export bank to select the correct GAS deployment and
  // sheet profile. When the caller omits it, resolve it from the ledger.
  const pruneBanks = ["MBB", "VIB", "VPB"];
  const requestedBank = String(options.bank || "").trim().toUpperCase();
  if (String(options.prune_card_account_id || "").trim() && !pruneBanks.includes(requestedBank)) {
    const scopedCycleId = String(options.cycle_id || "").trim();
    if (scopedCycleId) {
      const cardRows = await queryPrimary(
        env,
        "SELECT export_bank FROM public.card_autopay_cycles WHERE id = $1 LIMIT 1",
        [scopedCycleId],
      ).catch(() => []);
      const dbBank = String(cardRows?.[0]?.export_bank || "").trim().toUpperCase();
      if (pruneBanks.includes(dbBank)) options = { ...options, bank: dbBank };
    }
  }

  function resolveBatchBankMapping(bankTag, bankReceive, cardName, rows) {
    const receive = String(bankReceive || "").trim().toLowerCase();
    const card = String(cardName || "").trim().toLowerCase();
    const match = rows.find((row) => {
      const bankCode = String(row.bank_code || "").trim().toLowerCase();
      const shortName = String(row.short_name || "").trim().toLowerCase();
      let aliases = [];
      try {
        const parsed = typeof row.aliases === "string" ? JSON.parse(row.aliases || "[]") : row.aliases;
        if (Array.isArray(parsed)) aliases = parsed.map((value) => String(value).trim().toLowerCase());
      } catch {}
      if (receive && ([bankCode, shortName, ...aliases].filter(Boolean).includes(receive))) return true;
      return Boolean(shortName && card && (card === shortName || card.startsWith(`${shortName} `) || card.includes(` ${shortName} `)));
    });
    if (!match) return { bank_code: receive || "", display_name: receive || "", bank_id: null };
    return {
      bank_code: match.bank_code || receive || "",
      display_name: match.display_name
        || (String(bankTag).toUpperCase() === "VIB" ? match.vib_name : match.mbb_name)
        || match.short_name
        || match.bank_code
        || receive,
      bank_id: match.bank_id ?? null,
    };
  }

  let gasUrl = String(env?.BATCH_SHEET_GAS_URL || "").trim();
  let spreadsheetUrl = String(env?.BATCH_SHEET_SPREADSHEET_URL || "").trim() || null;
  if (!gasUrl) {
    const cfgRows = await queryPrimary(
      env,
      `SELECT id, sheet_url, spreadsheet_url, config_json
       FROM public.deploy_configs
       WHERE type = 'batch_sync' AND sheet_url LIKE 'https://script.google.com/%'
       ORDER BY updated_at DESC`,
      [],
    ).catch(() => []);
    if (cfgRows.length) {
      const bank = String(options.bank || "").trim().toUpperCase();
      let selected = null;
      for (const row of cfgRows) {
        let cfg = row.config_json;
        if (typeof cfg === "string") {
          try { cfg = JSON.parse(cfg || "{}"); }
          catch { return { status: "error", error: "BATCH_CONFIG_INVALID", config_id: row.id || null }; }
        }
        const banks = Array.isArray(cfg?.banks) ? cfg.banks.map((value) => String(value).toUpperCase()) : [];
        if ((!bank && !banks.length) || (bank && (!banks.length || banks.includes(bank)))) {
          selected = row;
          break;
        }
      }
      if (selected) {
        gasUrl = String(selected.sheet_url || "").trim();
        spreadsheetUrl = selected.spreadsheet_url || spreadsheetUrl;
      } else {
        return {
          status: "skipped",
          reason: `No batch_sync config for ${bank || "unscoped batch sync"}`,
          cycle_month: month,
        };
      }
    }
  }
  if (!gasUrl) {
    return {
      status: "skipped",
      reason: "No BATCH_SHEET_GAS_URL or deploy_configs(type='batch_sync') configured",
      cycle_month: month,
    };
  }

  const sourceFilter = String(options.source_bank || "").trim();
  const params = [month];
  let sourceClause = "";
  if (sourceFilter) {
    params.push(`%${sourceFilter.toLowerCase()}%`);
    sourceClause = " AND LOWER(COALESCE(sb.name, '')) LIKE $2";
  }
  const cycleFilter = String(options.cycle_id || "").trim();
  let cycleClause = "";
  if (cycleFilter) {
    params.push(cycleFilter);
    cycleClause = ` AND c.id = $${params.length}`;
  }
  const manualRemoveRecords = Array.isArray(options.manual_remove_records) ? options.manual_remove_records : []; const manualPruneOnly = manualRemoveRecords.length > 0;
  const pruneCardId = String(options.prune_card_account_id || "").trim();
    // Force pruneOnly if the operation is prune_batch_sheet_rows, otherwise use cardId check
    const pruneOnly = options.operation === "prune_batch_sheet_rows" ? true : Boolean(pruneCardId) || manualPruneOnly;
  const allowedPruneBanks = ["MBB", "VIB", "VPB"];
  if (pruneOnly && ((!cycleFilter && !manualPruneOnly) || !allowedPruneBanks.includes(String(options.bank || "").toUpperCase()))) {
    return { status: "error", error: "BATCH_PRUNE_SCOPE_REQUIRED" };
  }
  let pruneCardClause = "";
  if (pruneOnly) {
    params.push(pruneCardId);
    pruneCardClause = ` AND i.card_account_id = $${params.length}`;
  }
  const clusterKey = String(options.cluster_key || "").trim();
  let clusterKeyClause = "";
  if (clusterKey) {
    params.push(clusterKey);
    clusterKeyClause = ` AND c.cluster_key = $${params.length}`;
  }
  const clusterFilter = String(options.cluster_filter || "").trim().toLowerCase();
  let clusterClause = "";
  if (clusterFilter) {
    params.push(`%${clusterFilter}%`);
    clusterClause = ` AND (LOWER(c.cluster_name) LIKE $${params.length} OR LOWER(card.name) LIKE $${params.length})`;
  }
  const bankTag = String(options.bank || "").trim().toUpperCase();
  let exportProfile = null;
  if (bankTag) {
    const profileRows = await queryPrimary(
      env,
      `SELECT p.bank_type, p.profile_version, p.template_path, p.template_sha256, p.columns_json, p.note_template,
             sp.sheet_name, sp.data_start_row, sp.columns_json AS sheet_columns_json
       FROM public.batch_export_profiles p
       JOIN public.batch_export_sheet_profiles sp ON sp.bank_type = p.bank_type
       WHERE p.bank_type = $1 AND p.is_active = TRUE
       LIMIT 1`,
      [bankTag],
    );
    if (!profileRows.length) {
      return { status: "error", error: "BATCH_EXPORT_PROFILE_NOT_FOUND", bank: bankTag };
    }
    exportProfile = profileRows[0];
  }
  if (!exportProfile && (sourceFilter || cycleFilter || clusterKey || clusterFilter || options.purge_scope === true)) {
    return { status: "error", error: "GENERIC_BATCH_SCOPE_UNSUPPORTED", cycle_month: month };
  }

  const rows = manualPruneOnly ? [] : await queryPrimary(
    env,
    `WITH latest_destination AS (
       SELECT bi.target_account_id, bi.cleared_account_id,
              ROW_NUMBER() OVER (PARTITION BY bi.target_account_id ORDER BY bi.created_at DESC, bi.id DESC) AS rn
       FROM public.batch_items bi
       WHERE bi.target_account_id IS NOT NULL
     )
     SELECT
       c.id AS cycle_id,
       c.cluster_key,
       c.cycle_month,
       c.cluster_name,
       c.status AS cycle_status,
      c.export_bank,
       ${pruneOnly ? `c.due_date, c.funded_confirmed_at,
       COALESCE((SELECT SUM(t.amount) FROM public.transactions t JOIN public.categories cat ON cat.id = t.category_id
         WHERE t.account_id = i.card_account_id AND t.status = 'posted' AND t.type = 'income'
           AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = c.cycle_month
           AND t.settlement_stage = 'confirmed_paid'
           AND (LOWER(COALESCE(cat.code, '')) = 'credit_pay' OR LOWER(COALESCE(cat.name, '')) = 'credit pay')), 0) AS confirmed_paid_amount,
       COALESCE((SELECT SUM(t.amount) FROM public.transactions t JOIN public.categories cat ON cat.id = t.category_id
         WHERE t.account_id = i.card_account_id AND t.status = 'posted' AND t.type = 'income'
           AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = c.cycle_month
           AND t.settlement_stage = 'disbursed_pending_paid'
           AND (LOWER(COALESCE(cat.code, '')) = 'credit_pay' OR LOWER(COALESCE(cat.name, '')) = 'credit pay')), 0) AS disbursed_pending_paid_amount,` : ""}
       c.payment_due_day,
       COALESCE(sb.name, '') AS source_bank_name,
       card.name AS card_name,
       COALESCE(dest.receiver_name, card.receiver_name, '') AS receiver_name,
       COALESCE(NULLIF(dest.account_number, ''), NULLIF(dest.bank_number, ''), NULLIF(card.bank_number, ''), card.account_number, '') AS account_number,
       COALESCE(dest.bank_receive, card.bank_receive, '') AS bank_receive,
       i.id AS item_id,
       i.card_account_id,
       i.statement_amount AS amount,
       i.status AS item_status,
      ${pruneOnly ? "i.settlement_source, i.bank_out_txn_id, i.card_in_txn_id," : ""}
       COALESCE((SELECT SUM(t.amount)
                 FROM public.transactions t
                 WHERE t.account_id = i.card_account_id
                   AND t.status = 'posted' AND t.type = 'income'
                   AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = c.cycle_month), 0) AS paid_in_month,
       COALESCE(i.bank_out_txn_id, i.card_in_txn_id, '') AS txn_uuid
     FROM public.card_autopay_items i
     JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
     JOIN public.accounts card ON card.id = i.card_account_id
     LEFT JOIN latest_destination hist ON hist.target_account_id = card.id AND hist.rn = 1
     LEFT JOIN public.accounts dest ON dest.id = COALESCE(hist.cleared_account_id, card.id)
     LEFT JOIN public.accounts sb ON sb.id = c.source_bank_id
     WHERE c.cycle_month = $1
      ${sourceClause}${cycleClause}${pruneCardClause}${clusterKeyClause}${clusterClause}
     ORDER BY c.payment_due_day ASC, c.cluster_name ASC, card.name ASC`,
    params,
  );
  let mappingRows = [];
  if (bankTag) {
    const mappingSelect = (withBankId) => `
        SELECT bm.bank_code, bm.short_name, bm.mbb_name, bm.vib_name, bm.aliases,
               export_map.display_name, ${withBankId ? "export_map.bank_id" : "NULL AS bank_id"}
        FROM public.bank_mappings bm
        LEFT JOIN public.batch_export_bank_mappings export_map
          ON export_map.export_bank_type = $1 AND export_map.bank_code = bm.bank_code
        WHERE export_map.display_name IS NOT NULL
           OR bm.mbb_name IS NOT NULL
           OR bm.vib_name IS NOT NULL
        ORDER BY bm.bank_code`;
    try {
      mappingRows = await queryPrimary(env, mappingSelect(true), [bankTag]);
    } catch {
      // Older databases may predate batch_export_bank_mappings.bank_id; retry
      // without it so MBB/VIB sync keeps working until the migration is applied.
      mappingRows = await queryPrimary(env, mappingSelect(false), [bankTag]).catch(() => []);
    }
  }

  const mappedRows = manualPruneOnly
    ? mapManualBatchSheetRows(manualRemoveRecords, month, bankTag)
    : rows.map((r) => {
    const itemStatus = String(r.item_status || "").toLowerCase();
    const cycleStatus = String(r.cycle_status || "").toLowerCase();
    const resolvedMapping = resolveBatchBankMapping(bankTag, r.bank_receive, r.card_name, mappingRows);
    const sheetStatus = (itemStatus === "paid" || cycleStatus === "completed")
      ? "PAID"
      : (cycleStatus === "funded_ready" ? "FUNDED" : (itemStatus === "skipped" ? "SKIPPED" : "PENDING"));
    return {
      cycle_id: r.cycle_id || "",
      cluster_key: r.cluster_key || "",
      cycle_month: r.cycle_month || month,
      item_id: r.item_id || "",
      card_account_id: r.card_account_id || "",
      cluster_name: r.cluster_name || "",
      source_bank_name: r.source_bank_name || "",
      card_name: r.card_name || "",
      ...(pruneOnly ? { cycle_status: r.cycle_status || null, export_bank: r.export_bank || null,
        due_date: r.due_date || null, funded_confirmed_at: r.funded_confirmed_at || null,
        settlement_source: r.settlement_source || null, bank_out_txn_id: r.bank_out_txn_id || null,
        card_in_txn_id: r.card_in_txn_id || null,
        confirmed_paid_amount: Number(r.confirmed_paid_amount || 0),
        disbursed_pending_paid_amount: Number(r.disbursed_pending_paid_amount || 0) } : {}),
      receiver_name: r.receiver_name || "",
      account_number: r.account_number || "",
      bank_name: resolvedMapping.bank_code || r.bank_code || r.bank_receive || "",
      mapped_bank_name: resolvedMapping.display_name || r.mapped_bank_name || r.bank_receive || "",
      bank_id: resolvedMapping.bank_id ?? "",
      amount: Math.round(Number(r.amount || 0)),
      memo: formatBatchNote(exportProfile?.note_template, {
        bank_type: bankTag,
        bank_label: bankTag ? `${bankTag[0]}${bankTag.slice(1).toLowerCase()}` : "",
        cycle_month: month,
        month_label: batchMonthLabel(month),
        month_short: batchMonthShort(month),
        phase: batchPhase(r.payment_due_day),
        due_day: batchDueDay(r.payment_due_day),
        due_label: batchDueLabel(r.payment_due_day, month),
        card_name: r.card_name || "",
      }),
      status: sheetStatus,
      paid_in_month: Math.round(Number(r.paid_in_month || 0)),
      item_status: String(r.item_status || "").toLowerCase(),
      txn_uuid: r.txn_uuid || "",
      row_key: r.cycle_id && r.card_account_id ? `${r.cycle_id}:${r.card_account_id}` : "",
    };
  });
  if (mappedRows.some((row) => !Number.isFinite(row.amount) || !Number.isFinite(row.paid_in_month))) {
    return { status: "error", error: "BATCH_AMOUNT_INVALID", cycle_month: month };
  }
  let records = exportProfile
    ? mappedRows.filter((row) => row.item_status === "pending" && row.amount > 0 && row.paid_in_month === 0)
    : mappedRows.filter((row) => row.amount > 0 && row.item_status !== "skipped");
  let removeRecords = exportProfile
    ? mappedRows.filter((row) => row.item_status !== "pending" || row.amount <= 0 || row.paid_in_month > 0)
    : mappedRows.filter((row) => row.amount <= 0 || row.item_status === "skipped");
  if (options.purge_scope === true) {
    records = [];
    removeRecords = mappedRows;
  }
  const filteredRows = mappedRows.map((row) => ({
    cycle_id: row.cycle_id,
    cluster_key: row.cluster_key,
    card_account_id: row.card_account_id,
    card_name: row.card_name,
    amount: row.amount,
    paid_in_month: row.paid_in_month,
    item_status: row.item_status,
    ...(pruneOnly ? { item_id: row.item_id, row_key: row.row_key, cycle_status: row.cycle_status,
      settlement_source: row.settlement_source, bank_out_txn_id: row.bank_out_txn_id, card_in_txn_id: row.card_in_txn_id,
      export_bank: row.export_bank, due_date: row.due_date,
      funded_confirmed_at: row.funded_confirmed_at, confirmed_paid_amount: row.confirmed_paid_amount,
      disbursed_pending_paid_amount: row.disbursed_pending_paid_amount } : {}),
    eligible_for_sheet: records.some((candidate) =>
      candidate.cycle_id === row.cycle_id && candidate.card_account_id === row.card_account_id),
    remove_reason: row.amount <= 0
      ? "zero_amount"
      : row.item_status !== "pending"
        ? `item_status_${row.item_status || "unknown"}`
        : row.paid_in_month > 0
          ? "income_requires_reconciliation"
          : null,
  }));
  if (pruneOnly) {
    if ((!manualPruneOnly && mappedRows.length !== 1) || (manualPruneOnly && mappedRows.length !== manualRemoveRecords.length)) {
      return { status: "error", error: "BATCH_PRUNE_ITEM_NOT_UNIQUE" };
    }
    const allowedBanks = ["MBB", "VIB", "VPB"];
    if (!allowedBanks.includes(String(options.bank || "").toUpperCase())) return { status: "error", error: "BATCH_PRUNE_BANK_MISMATCH" };
    if (records.length) return { status: "error", error: "BATCH_PRUNE_ITEM_ELIGIBLE", filtered_rows: filteredRows };
    if (options.reviewed_filtered_rows && stableStringify(options.reviewed_filtered_rows) !== stableStringify(filteredRows)) {
      return { status: "error", error: "BATCH_PRUNE_STALE_DB" };
    }
    records = [];
  }
  const totalAmount = records.reduce((sum, r) => sum + r.amount, 0);
  const incomplete = records.flatMap((row) => {
    const missing = ["receiver_name", "account_number", "mapped_bank_name"].filter((field) => !String(row[field] || "").trim());
    return missing.length ? [{ card_name: row.card_name, missing }] : [];
  });
  if (exportProfile && incomplete.length) {
    return { status: "error", error: "BATCH_DESTINATION_INCOMPLETE", incomplete, cycle_month: month, bank: bankTag };
  }
  const targetTab = String(options.target_sheet_tab || exportProfile?.sheet_name || `Batch_${month}`);
  const gasTimeoutMs = gasSyncTimeoutMs(env);

  try {
    options.signal?.throwIfAborted();
    const healthRes = await fetchApi(gasUrl, {
      method: "GET",
      redirect: "follow",
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(gasTimeoutMs)])
        : AbortSignal.timeout(gasTimeoutMs),
    });
    const health = await readBoundedJson(healthRes);
    const gasVersion = Number(health?.version || 0);
    if (!healthRes.ok || !Number.isInteger(gasVersion) || gasVersion < (pruneOnly ? 35 : 32)
      || (pruneOnly && (!Array.isArray(health?.features) || !health.features.includes("BATCH_PRUNE")))) {
      return {
        status: "error",
        error: "GAS_BATCH_SYNC_VERSION_UNSUPPORTED",
        required_version: pruneOnly ? 35 : 32,
        deployed_version: gasVersion || null,
        cycle_month: month,
        target_tab: targetTab,
        spreadsheet_url: spreadsheetUrl,
      };
    }
    options.signal?.throwIfAborted();
    const gasRes = await fetchApi(gasUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "BATCH_SYNC",
        table: "card_autopay_items",
        record: {
          cycle_month: month,
          cycle_tag: month,
          target_sheet_tab: targetTab,
          target_tab: targetTab,
          export_bank: bankTag,
          total_amount: totalAmount,
          export_profile: exportProfile,
          records,
          remove_records: removeRecords,
          ...(pruneOnly ? { prune_only: true, preview_only: options.preview_only === true,
            expected_before: options.expected_before,
            ...(options.expected_before_hash ? { expected_before_hash: options.expected_before_hash } : {}) } : {}),
          replace_scope: (pruneOnly || sourceFilter || clusterFilter) ? null : {
            cycle_month: month,
            cycle_id: options.cycle_id || null,
            cluster_key: options.cluster_key || null,
            export_bank: bankTag || null,
          },
          idempotency_key: [
            "batch-sheet",
            month,
              options.cycle_id || options.cluster_key || options.manual_prune_key || "all",
            bankTag || "generic",
          ].join(":"),
        },
      }),
      redirect: "follow",
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(gasTimeoutMs)])
        : AbortSignal.timeout(gasTimeoutMs),
    });
    const gasJson = await readBoundedJson(gasRes);
    if (!gasRes.ok || !gasJson || typeof gasJson !== "object" || Array.isArray(gasJson) || gasJson.error
        || gasJson.success === false || gasJson.status === "error" || gasJson.invalid_response
        || (gasJson.success !== true && gasJson.status !== "ok")) {
      return {
        status: "error",
        cycle_month: month,
        target_tab: targetTab,
        count: records.length,
        removed_count: pruneOnly ? null : removeRecords.length,
        total_amount: totalAmount,
        http_status: gasRes.status,
        error: "GAS_BATCH_SYNC_FAILED",
        gas_error_code: typeof gasJson?.error === "string"
          ? (gasJson.error.match(/\bBATCH_SHEET_[A-Z_]+\b/)?.[0] || null)
          : null,
      };
    }
    if (pruneOnly) {
      if (gasJson.tab !== targetTab) {
        return { status: "error", error: "BATCH_PRUNE_INVALID_RECEIPT", cycle_month: month };
      }
      if (options.preview_only === true && (gasJson.action !== "batch_prune" || !Array.isArray(gasJson.before) || !gasJson.after_preview)) {
        return { status: "error", error: "BATCH_PRUNE_INVALID_PREVIEW", cycle_month: month };
      }
      if (options.preview_only !== true && (gasJson.action !== "batch_sync" || !Number.isSafeInteger(gasJson.removed) || !Number.isSafeInteger(gasJson.remaining_count))) {
        return { status: "error", error: "BATCH_PRUNE_INVALID_RECEIPT", cycle_month: month };
      }
      return { status: options.preview_only === true ? "preview" : "ok", cycle_month: month, target_tab: targetTab,
        spreadsheet_url: spreadsheetUrl, filtered_rows: filteredRows,
        ...(options.preview_only === true ? { before: gasJson.before, after_preview: gasJson.after_preview }
          : { removed_count: gasJson.removed, remaining_count: gasJson.remaining_count }) };
    }
    return {
      status: "ok",
      cycle_month: month,
      target_tab: targetTab,
      count: Number.isSafeInteger(gasJson.count) ? gasJson.count : records.length,
      matched_rows_count: mappedRows.length,
      filtered_rows: filteredRows,
      removed_count: Number.isSafeInteger(gasJson.removed) ? gasJson.removed : removeRecords.length,
      appended_count: Number.isSafeInteger(gasJson.appended) ? gasJson.appended : 0,
      app_script_version: gasVersion || null,
      updated_count: Number.isSafeInteger(gasJson.updated) ? gasJson.updated : 0,
      shifted_count: Number.isSafeInteger(gasJson.shifted) ? gasJson.shifted : 0,
      total_amount: totalAmount,
      spreadsheet_url: spreadsheetUrl,
    };
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || /timeout|timed out|abort/i.test(String(err?.message || err));
    return {
      status: timedOut ? "timeout" : "error",
      cycle_month: month,
      target_tab: targetTab,
      count: records.length,
      removed_count: pruneOnly ? null : removeRecords.length,
      total_amount: totalAmount,
      timeout_ms: gasTimeoutMs,
      error: timedOut ? "GAS_SYNC_TIMEOUT" : "GAS_BATCH_SYNC_FAILED",
    };
  }
}

function formatBatchNote(template, values) {
  const raw = String(template || "").trim();
  if (!raw) return `Batch ${values.cycle_month || ""} ${values.card_name || ""}`.trim();
  return raw.replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? String(values[key]) : match);
}

function batchPhase(paymentDueDay) {
  const dueDay = Number(paymentDueDay);
  if (!Number.isInteger(dueDay) || dueDay <= 0) return "";
  if (dueDay <= 5) return "Before 5";
  if (dueDay >= 20) return "After 20";
  return `Due ${dueDay}`;
}

function batchMonthLabel(cycleMonth) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(cycleMonth || ""));
  if (!match) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[Number(match[2]) - 1] || ""}${match[1]}`;
}

function batchMonthShort(cycleMonth) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(cycleMonth || ""));
  if (!match) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[Number(match[2]) - 1] || ""}${match[1].slice(-2)}`;
}

function batchDueDay(paymentDueDay) {
  const dueDay = Number(paymentDueDay);
  if (!Number.isInteger(dueDay) || dueDay <= 0) return "";
  return String(dueDay);
}

function batchDueLabel(paymentDueDay, cycleMonth) {
  const day = batchDueDay(paymentDueDay);
  const month = batchMonthShort(cycleMonth);
  if (day && month) return `${day} ${month}`;
  return batchPhase(paymentDueDay) || month || "";
}

