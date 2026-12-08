/**
 * Purpose: Guard an exact Auto-Pay Sheet row removal through MCP.
 * Owns: Preview token scope, expiry and confirmation orchestration.
 * Dependencies: Injected batch Sheet projection, config and MCP signing helpers.
 * Invariants: Preview does not mutate; confirmation rechecks DB and the reviewed Sheet row.
 */
import { BridgeError } from "../core/errors.mjs";
import { oauthSignCode, oauthVerifySignedToken } from "./protocol.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVIEW_TTL_MS = 15 * 60_000;

function normalizeCycleMonth(value) {
  return String(value || "").trim().replace(/[\u2010\u2011\u2012\u2013\u2014]/g, "-");
}

function normalizeScope(cycleMonth, cycleId, cardId) {
  return {
    cycle_month: normalizeCycleMonth(cycleMonth),
    cycle_id: String(cycleId || "").trim().toLowerCase(),
    card_account_id: String(cardId || "").trim().toLowerCase(),
  };
}

export function createBatchPruneHandler({ syncBatchSheet, config }) {
  return async function pruneAutopaySheetRows(env, args = {}, { signal } = {}) {
    const cycleMonth = normalizeCycleMonth(args.cycle_month);
    const cycleId = String(args.cycle_id || "").trim().toLowerCase();
    const cardId = String(args.card_account_id || "").trim().toLowerCase();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(cycleMonth) || !UUID.test(cycleId) || !UUID.test(cardId)) {
      throw new BridgeError("VALIDATION_ERROR", "cycle_month, cycle_id and card_account_id are required for an exact MBB row");
    }
    const secret = String(config.batchPruneSigningKey?.(env) || "").trim();
    if (!secret || typeof syncBatchSheet !== "function") {
      throw new BridgeError("VALIDATION_ERROR", "Batch Sheet review is not configured");
    }
    const scope = normalizeScope(cycleMonth, cycleId, cardId);
    const options = { bank: "MBB", cycle_id: cycleId, prune_card_account_id: cardId, signal };
    if (args.confirm !== true) {
      const preview = await syncBatchSheet(env, cycleMonth, { ...options, preview_only: true });
      if (preview.status !== "preview") return preview;
      if (!Array.isArray(preview.before) || preview.before.length !== 1) {
        return {
          status: "sheet_row_not_found",
          ...scope,
          filtered_rows: preview.filtered_rows,
          before: preview.before || [],
          after_preview: preview.after_preview,
          spreadsheet_url: preview.spreadsheet_url,
          review_token: null,
          warning: "No unique Sheet row matched this cycle/card. Nothing changed; inspect the exact STK, amount and transfer memo before retrying.",
        };
      }
      const expiresAt = Date.now() + REVIEW_TTL_MS;
      const reviewToken = await oauthSignCode({ version: 1, kind: "batch_prune_review", scope,
        filtered_rows: preview.filtered_rows, before: preview.before, spreadsheet_url: preview.spreadsheet_url,
        nonce: crypto.randomUUID(), exp: expiresAt }, secret);
      return { status: "confirmation_required", ...scope, filtered_rows: preview.filtered_rows,
        before: preview.before, after_preview: preview.after_preview, spreadsheet_url: preview.spreadsheet_url,
        review_token: reviewToken, review_token_expires_at: expiresAt,
        warning: "No data changed. Confirm only after reviewing the exact Sheet rows." };
    }
    const token = String(args.review_token || "").trim();
    if (!token) {
      throw new BridgeError("VALIDATION_ERROR", "A valid, unexpired review_token for this exact scope is required; repeat confirm=false and copy arguments.review_token");
    }
    const reviewed = await oauthVerifySignedToken(token, secret);
    const reviewedScope = reviewed?.scope ? normalizeScope(
      reviewed.scope.cycle_month,
      reviewed.scope.cycle_id,
      reviewed.scope.card_account_id,
    ) : null;
    if (!reviewed || reviewed.kind !== "batch_prune_review"
        || !reviewedScope
        || reviewedScope.cycle_month !== scope.cycle_month
        || reviewedScope.cycle_id !== scope.cycle_id
        || reviewedScope.card_account_id !== scope.card_account_id
        || !Array.isArray(reviewed.filtered_rows) || !Array.isArray(reviewed.before)) {
      throw new BridgeError("VALIDATION_ERROR", "A valid, unexpired review_token for this exact scope is required; the token may be malformed, expired, scope-changed, or from a rotated signing key");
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