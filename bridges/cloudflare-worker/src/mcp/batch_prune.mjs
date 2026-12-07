/**
 * Purpose: Guard an exact Auto-Pay Sheet row removal through MCP.
 * Owns: Preview token scope, expiry and confirmation orchestration.
 * Dependencies: Injected batch Sheet projection, config and MCP signing helpers.
 * Invariants: Preview does not mutate; confirmation rechecks DB and the reviewed Sheet row.
 */
import { BridgeError } from "../core/errors.mjs";
import { oauthSignCode, oauthVerifySignedToken } from "./protocol.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createBatchPruneHandler({ syncBatchSheet, config }) {
  return async function pruneAutopaySheetRows(env, args = {}, { signal } = {}) {
    const cycleMonth = String(args.cycle_month || "").trim();
    const cycleId = String(args.cycle_id || "").trim();
    const cardId = String(args.card_account_id || "").trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(cycleMonth) || !UUID.test(cycleId) || !UUID.test(cardId)) {
      throw new BridgeError("VALIDATION_ERROR", "cycle_month, cycle_id and card_account_id are required for an exact MBB row");
    }
    const secret = config.bridgeToken(env);
    if (!secret || typeof syncBatchSheet !== "function") {
      throw new BridgeError("VALIDATION_ERROR", "Batch Sheet review is not configured");
    }
    const scope = { cycle_month: cycleMonth, cycle_id: cycleId, card_account_id: cardId };
    const options = { bank: "MBB", cycle_id: cycleId, prune_card_account_id: cardId, signal };
    if (args.confirm !== true) {
      const preview = await syncBatchSheet(env, cycleMonth, { ...options, preview_only: true });
      if (preview.status !== "preview") return preview;
      const reviewToken = await oauthSignCode({ kind: "batch_prune_review", scope,
        filtered_rows: preview.filtered_rows, before: preview.before, spreadsheet_url: preview.spreadsheet_url,
        exp: Date.now() + 5 * 60_000 }, secret);
      return { status: "confirmation_required", ...scope, filtered_rows: preview.filtered_rows,
        before: preview.before, after_preview: preview.after_preview, spreadsheet_url: preview.spreadsheet_url,
        review_token: reviewToken, warning: "No data changed. Confirm only after reviewing the exact Sheet rows." };
    }
    const reviewed = await oauthVerifySignedToken(args.review_token, secret);
    if (!reviewed || reviewed.kind !== "batch_prune_review" || JSON.stringify(reviewed.scope) !== JSON.stringify(scope)
        || !Array.isArray(reviewed.filtered_rows) || !Array.isArray(reviewed.before)) {
      throw new BridgeError("VALIDATION_ERROR", "A valid, unexpired review_token for this exact scope is required");
    }
    const sheetSync = await syncBatchSheet(env, cycleMonth, { ...options, preview_only: false,
      reviewed_filtered_rows: reviewed.filtered_rows, expected_before: reviewed.before });
    if (sheetSync.status !== "ok") {
      sheetSync.removed_count = null;
      sheetSync.remaining_count = null;
    }
    sheetSync.spreadsheet_url = sheetSync.spreadsheet_url || reviewed.spreadsheet_url || null;
    return { status: sheetSync.status === "ok" ? "completed" : "sheet_sync_incomplete", ...scope,
      filtered_rows: sheetSync.filtered_rows || reviewed.filtered_rows, sheet_sync: sheetSync };
  };
}