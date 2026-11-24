/**
 * Purpose: Refresh a person/cycle sheet from committed primary data.
 * Owns: GAS timeout policy, bounded response and FULL_SYNC payload.
 * Dependencies: Injected primary query/receipt parser, core date formatting and fetch.
 * Invariants: Never mutates or retries the ledger. Called after commit or by explicit sync request.
 */
import { formatVietnamTimestamp } from "../core/dates.mjs";

export function gasSyncTimeoutMs(env) {
  const configured = Number.parseInt(String(env.GAS_SYNC_TIMEOUT_MS || ""), 10);
  return Number.isFinite(configured) ? Math.min(5000, Math.max(3000, configured)) : 5000;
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
       COALESCE(NULLIF(dc.sheet_url, ''), CASE WHEN p.sheet_url LIKE 'https://script.google.com/%' THEN p.sheet_url ELSE NULL END) AS gas_url,
       COALESCE(NULLIF(dc.spreadsheet_url, ''), p.sheet_url) AS spreadsheet_url,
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
  const txns = await querySheet(
    `SELECT
       t.id, t.type, t.subtype,
       t.occurred_at,
       t.notes,
       COALESCE(t.amount, 0) AS amount,
       COALESCE(t.cashback_share_percent, 0) AS cashback_share_percent,
       COALESCE(t.cashback_share_fixed, 0) AS cashback_share_fixed,
       COALESCE(t.shop_source, s.name, a.name, '') AS shop_source,
       COALESCE(t.recon, '') AS recon
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.shops s ON s.id = t.shop_id
     WHERE t.person_id = $1
       AND t.status = 'posted'
       AND COALESCE(t.is_sync_sheet, true) = true
       AND COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) = $2
     ORDER BY t.occurred_at ASC, t.created_at ASC`,
    [person.id, cycleTag]
  );

  const records = txns.map((r) => ({
    id: r.id,
    type: r.type,
    subtype: r.subtype,
    occurred_at: formatVietnamTimestamp(r.occurred_at),
    notes: r.notes || "",
    amount: Math.round(Number(r.amount || 0)),
    cashback_share_percent: Number(r.cashback_share_percent || 0) > 0 ? Number(r.cashback_share_percent) : "",
    cashback_share_fixed: Number(r.cashback_share_fixed || 0) > 0 ? Math.round(Number(r.cashback_share_fixed)) : "",
    shop_source: r.shop_source || "",
    recon: r.recon || "",
    cycle_tag: cycleTag,
  }));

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
          cycle_tag: cycleTag,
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
        cycle_tag: cycleTag,
        http_status: gasRes.status,
        count: records.length,
        gas: { error: "GAS request failed" },
      };
    }
    return {
      status: "ok",
      person: person.name,
      cycle_tag: cycleTag,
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
      cycle_tag: cycleTag,
      count: records.length,
      timeout_ms: gasTimeoutMs,
      error: timedOut ? "GAS_SYNC_TIMEOUT" : "GAS_SYNC_FAILED",
      message: timedOut
        ? `GAS không phản hồi trong ${gasTimeoutMs}ms. Giao dịch DB đã được giữ; không tự gọi lại.`
        : "GAS sync thất bại. Giao dịch DB đã được giữ.",
    };
  }
}
