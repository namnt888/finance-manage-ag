/**
 * Purpose: Guard an exact Auto-Pay Sheet row removal through MCP.
 * Owns: Preview token scope, expiry and confirmation orchestration.
 * Dependencies: Injected batch Sheet projection, config and MCP signing helpers.
 * Invariants: Preview does not mutate; confirmation rechecks DB and the reviewed Sheet row.
 *
 * Review token v2 (hash-only):
 *  - The signed payload carries ONLY `{ version, kind, scope, before_hash,
 *    filtered_rows_hash, spreadsheet_url_hash, nonce, exp }`. The full `before`
 *    rows (which embed long per-row `signature` strings) and `filtered_rows`
 *    are deliberately NOT embedded: v1 tokens were hundreds of bytes of
 *    base64url JSON that an LLM had to copy verbatim through its context, and
 *    any truncation/escaping drift made the HMAC check fail with a generic
 *    VALIDATION_ERROR. A short opaque token survives that round-trip.
 *  - Hashes are SHA-256 hex over `stableStringify` (canonical JSON), so object
 *    key order never affects the comparison.
 *  - On `confirm=true` the handler FIRST re-runs a read-only preview against
 *    the live Sheet, recomputes the three hashes and compares them with the
 *    token. Only an exact match proceeds to the mutating call, which still
 *    passes `expected_before` down so GAS re-validates the exact row snapshot
 *    under its script lock (defense in depth against a TOCTOU race between
 *    the re-preview and the delete).
 *  - Legacy v1 tokens (embedded `before`/`filtered_rows`) are rejected: after
 *    this deploy every confirmation must start from a fresh v2 preview.
 */
import { BridgeError } from "../core/errors.mjs";
import { stableStringify } from "../core/canonical_json.mjs";
import { oauthSignCode, oauthVerifySignedToken } from "./protocol.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVIEW_TTL_MS = 15 * 60_000;
const TOKEN_VERSION = 2;
const TOKEN_KIND = "batch_prune_review";
const HEX_SHA256 = /^[0-9a-f]{64}$/;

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

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Canonical-JSON SHA-256 of a preview field; `undefined` (absent) hashes the canonical `null`. */
async function hashPreviewField(value) {
  return sha256Hex(stableStringify(value ?? null));
}

function sameScope(left, right) {
  return Boolean(left && right)
    && left.cycle_month === right.cycle_month
    && left.cycle_id === right.cycle_id
    && left.card_account_id === right.card_account_id;
}

export function createBatchPruneHandler({ syncBatchSheet, config, queryPrimary }) {
  return async function pruneAutopaySheetRows(env, args = {}, { signal } = {}) {
    const cycleMonth = normalizeCycleMonth(args.cycle_month);
    const cycleId = String(args.cycle_id || "").trim().toLowerCase();
    const cardId = String(args.card_account_id || "").trim().toLowerCase();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(cycleMonth) || !UUID.test(cycleId) || !UUID.test(cardId)) {
      throw new BridgeError("VALIDATION_ERROR", "cycle_month, cycle_id and card_account_id are required");
    }
    const secret = String(config.batchPruneSigningKey?.(env) || "").trim();
    if (!secret || typeof syncBatchSheet !== "function") {
      throw new BridgeError("VALIDATION_ERROR", "Batch Sheet review is not configured");
    }
    // Determine bank: prefer DB export_bank, fall back to args.export_bank, then MBB
    let bankFromDb = "MBB";
    try {
      const cardRows = await queryPrimary(env,
        "SELECT export_bank FROM public.card_autopay_cycles WHERE id = $1 LIMIT 1",
        [cycleId]);
      bankFromDb = cardRows?.[0]?.export_bank || "MBB";
    } catch { /* keep default MBB */ }
    const explicitBank = String(args.export_bank || "").trim().toUpperCase();
    const allowedBanks = ["MBB", "VIB", "VPB"];
    bankFromDb = explicitBank && allowedBanks.includes(explicitBank) ? explicitBank : bankFromDb;
    const scope = normalizeScope(cycleMonth, cycleId, cardId);
    const options = { bank: bankFromDb, cycle_id: cycleId, prune_card_account_id: cardId, signal };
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
      const beforeHash = await hashPreviewField(preview.before);
      const filteredRowsHash = await hashPreviewField(preview.filtered_rows);
      const spreadsheetUrlHash = await hashPreviewField(preview.spreadsheet_url);
      const reviewToken = await oauthSignCode({
        version: TOKEN_VERSION,
        kind: TOKEN_KIND,
        scope,
        before_hash: beforeHash,
        filtered_rows_hash: filteredRowsHash,
        spreadsheet_url_hash: spreadsheetUrlHash,
        nonce: crypto.randomUUID(),
        exp: expiresAt,
      }, secret);
      return {
        status: "confirmation_required",
        ...scope,
        filtered_rows: preview.filtered_rows,
        before: preview.before,
        after_preview: preview.after_preview,
        spreadsheet_url: preview.spreadsheet_url,
        review_token: reviewToken,
        review_token_expires_at: expiresAt,
        review_token_version: TOKEN_VERSION,
        warning: "No data changed. Confirm only after reviewing the exact Sheet rows. "
          + "Pass review_token back verbatim; it expires in 15 minutes.",
      };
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
    if (!reviewed || reviewed.version !== TOKEN_VERSION || reviewed.kind !== TOKEN_KIND
        || !reviewedScope || !sameScope(reviewedScope, scope)
        || !HEX_SHA256.test(String(reviewed.before_hash || ""))
        || !HEX_SHA256.test(String(reviewed.filtered_rows_hash || ""))
        || !HEX_SHA256.test(String(reviewed.spreadsheet_url_hash || ""))) {
      throw new BridgeError("VALIDATION_ERROR",
        "A valid, unexpired review_token for this exact scope is required; "
        + "the token may be malformed, expired, scope-changed, or from a rotated signing key; "
        + "request a fresh preview (confirm=false) and pass its review_token back verbatim");
    }
    // Re-read the live preview and compare hashes BEFORE any mutation: this
    // is what the v2 token actually authorizes. GAS re-checks `expected_before`
    // again under lock at delete time.
    const freshPreview = await syncBatchSheet(env, cycleMonth, { ...options, preview_only: true });
    if (freshPreview.status !== "preview") {
      return { status: "sheet_sync_incomplete", ...scope, sheet_sync: freshPreview };
    }
    const freshBeforeHash = await hashPreviewField(freshPreview.before);
    const freshFilteredRowsHash = await hashPreviewField(freshPreview.filtered_rows);
    const freshSpreadsheetUrlHash = await hashPreviewField(freshPreview.spreadsheet_url);
    if (freshBeforeHash !== reviewed.before_hash
        || freshFilteredRowsHash !== reviewed.filtered_rows_hash
        || freshSpreadsheetUrlHash !== reviewed.spreadsheet_url_hash) {
      return {
        status: "sheet_sync_incomplete",
        ...scope,
        filtered_rows: freshPreview.filtered_rows,
        before: freshPreview.before,
        after_preview: freshPreview.after_preview,
        spreadsheet_url: freshPreview.spreadsheet_url,
        sheet_sync: { status: "error", error: "BATCH_PRUNE_STALE_PREVIEW" },
        warning: "Sheet or DB state changed since preview. Review the fresh rows and preview again before confirming.",
      };
    }
    const sheetSync = await syncBatchSheet(env, cycleMonth, {
      ...options,
      preview_only: false,
      reviewed_filtered_rows: freshPreview.filtered_rows,
      expected_before: freshPreview.before,
      expected_before_hash: reviewed.before_hash,
    });
    if (sheetSync.status !== "ok") {
      sheetSync.removed_count = null;
      sheetSync.remaining_count = null;
    }
    sheetSync.spreadsheet_url = sheetSync.spreadsheet_url || freshPreview.spreadsheet_url || null;
    return {
      status: sheetSync.status === "ok" ? "completed" : "sheet_sync_incomplete",
      ...scope,
      filtered_rows: sheetSync.filtered_rows || freshPreview.filtered_rows,
      sheet_sync: sheetSync,
    };
  };
}
