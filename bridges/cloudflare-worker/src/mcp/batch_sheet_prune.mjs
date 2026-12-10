/**
 * Purpose: Guard exact draft-row removal from bank batch Sheets.
 * Owns: Row identity validation, preview-token binding and confirmation orchestration.
 * Dependencies: Injected batch Sheet projection, config and MCP signing helpers.
 * Invariants: Preview is read-only; confirmation rechecks the exact Sheet snapshot before deletion.
 */
import { BridgeError } from "../core/errors.mjs";
import { stableStringify } from "../core/canonical_json.mjs";
import { oauthSignCode, oauthVerifySignedToken } from "./protocol.mjs";

const BANKS = new Set(["MBB", "VIB", "VPB"]);
const TOKEN_KIND = "batch_sheet_rows_prune";
const TOKEN_VERSION = 1;
const REVIEW_TTL_MS = 15 * 60_000;
const HEX_SHA256 = /^[0-9a-f]{64}$/;

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashValue(value) {
  return sha256Hex(stableStringify(value ?? null));
}

function normalizeRows(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) {
    throw new BridgeError("VALIDATION_ERROR", "rows must contain 1-10 exact Sheet row identities");
  }
  const seen = new Set();
  return value.map((row) => {
    const rowKey = String(row?.row_key || "").trim();
    const accountNumber = String(row?.account_number || "").trim();
    const memo = String(row?.memo || row?.note || "").trim();
    const amount = Number(row?.amount);
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new BridgeError("VALIDATION_ERROR", "each row needs a non-negative integer amount");
    }
    let cycleId = "";
    let cardAccountId = "";
    if (rowKey) {
      const split = rowKey.split(":");
      if (split.length !== 2 || !split[0] || !split[1]) {
        throw new BridgeError("VALIDATION_ERROR", "row_key must be cycle_id:card_account_id");
      }
      [cycleId, cardAccountId] = split;
      if (rowKey !== `${cycleId}:${cardAccountId}`) {
        throw new BridgeError("VALIDATION_ERROR", "row_key is not canonical");
      }
    } else if (!accountNumber || !memo) {
      throw new BridgeError("VALIDATION_ERROR", "an unkeyed row needs account_number and memo as well as amount");
    }
    const normalized = { row_key: rowKey, account_number: accountNumber, memo, amount };
    const fingerprint = stableStringify(normalized);
    if (seen.has(fingerprint)) throw new BridgeError("VALIDATION_ERROR", "duplicate row identity");
    seen.add(fingerprint);
    return { ...normalized, cycle_id: cycleId, card_account_id: cardAccountId };
  });
}

async function buildRemoveRecords(bank, cycleMonth, rows) {
  const result = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    let cycleId = row.cycle_id;
    let cardAccountId = row.card_account_id;
    if (!cycleId) {
      const identity = await sha256Hex(stableStringify({ bank, cycleMonth, row }));
      cycleId = `manual-${identity.slice(0, 24)}`;
      cardAccountId = `row-${identity.slice(24, 48)}`;
    }
    result.push({
      cycle_id: cycleId,
      card_account_id: cardAccountId,
      row_key: row.row_key || `${cycleId}:${cardAccountId}`,
      item_id: `manual-row-${index + 1}`,
      cycle_month: cycleMonth,
      account_number: row.account_number,
      memo: row.memo,
      amount: row.amount,
      item_status: "archived",
    });
  }
  return result;
}

export const BATCH_SHEET_PRUNE_TOOL = Object.freeze({
  name: "prune_batch_sheet_rows",
  description: "Preview and remove exact bank batch Sheet rows by row_key or unique account_number+memo+amount. Requires confirmation with the returned review_token.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["bank", "cycle_month", "rows"],
    properties: {
      bank: { type: "string", enum: ["MBB", "VIB", "VPB"] },
      cycle_month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" },
      rows: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            row_key: { type: "string" },
            account_number: { type: "string" },
            memo: { type: "string" },
            amount: { type: "integer", minimum: 0 },
          },
          required: ["amount"],
        },
      },
      confirm: { type: "boolean", default: false },
      review_token: { type: "string" },
    },
  },
});

export function createBatchSheetPruneHandler({ syncBatchSheet, config }) {
  return async function pruneBatchSheetRows(env, args = {}, { signal } = {}) {
    const bank = String(args.bank || "").trim().toUpperCase();
    const cycleMonth = String(args.cycle_month || "").trim();
    if (!BANKS.has(bank) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(cycleMonth)) {
      throw new BridgeError("VALIDATION_ERROR", "bank and cycle_month are required for an exact batch Sheet scope");
    }
    if (typeof syncBatchSheet !== "function") throw new BridgeError("VALIDATION_ERROR", "Batch Sheet sync is not configured");
    const secret = String(config.batchPruneSigningKey?.(env) || "").trim();
    if (!secret) throw new BridgeError("VALIDATION_ERROR", "Batch Sheet review is not configured");

    const rows = normalizeRows(args.rows);
    const rowsHash = await hashValue(rows.map(({ cycle_id, card_account_id, ...row }) => row));
    const manualRemoveRecords = await buildRemoveRecords(bank, cycleMonth, rows);
    const manualPruneKey = await sha256Hex(`${bank}:${cycleMonth}:${rowsHash}`);
    const sync = (extra = {}) => syncBatchSheet(env, cycleMonth, {
      bank,
      manual_remove_records: manualRemoveRecords,
      manual_prune_key: manualPruneKey,
      preview_only: true,
      signal,
      ...extra,
    });

    if (args.confirm !== true) {
      const preview = await sync();
      if (preview.status !== "preview") return preview;
      if (!Array.isArray(preview.before) || preview.before.length !== rows.length) {
        return {
          status: "row_identity_not_unique_or_missing",
          bank,
          cycle_month: cycleMonth,
          requested_count: rows.length,
          matched_count: preview.before?.length || 0,
          before: preview.before || [],
          filtered_rows: preview.filtered_rows || [],
          target_tab: preview.target_tab || null,
          spreadsheet_url: preview.spreadsheet_url || null,
          review_token: null,
          warning: "No data changed. Every requested row must match exactly one managed Sheet row.",
        };
      }
      const expiresAt = Date.now() + REVIEW_TTL_MS;
      const beforeHash = await hashValue(preview.before);
      const filteredRowsHash = await hashValue(preview.filtered_rows);
      const spreadsheetUrlHash = await hashValue(preview.spreadsheet_url);
      const reviewToken = await oauthSignCode({
        version: TOKEN_VERSION,
        kind: TOKEN_KIND,
        scope: { bank, cycle_month: cycleMonth, rows_hash: rowsHash },
        before_hash: beforeHash,
        filtered_rows_hash: filteredRowsHash,
        spreadsheet_url_hash: spreadsheetUrlHash,
        nonce: crypto.randomUUID(),
        exp: expiresAt,
      }, secret);
      return {
        status: "confirmation_required",
        bank,
        cycle_month: cycleMonth,
        requested_rows: rows,
        before: preview.before,
        filtered_rows: preview.filtered_rows,
        after_preview: preview.after_preview,
        target_tab: preview.target_tab || null,
        spreadsheet_url: preview.spreadsheet_url || null,
        review_token: reviewToken,
        review_token_expires_at: expiresAt,
        warning: "No data changed. Confirm only after checking the exact row numbers and Sheet values.",
      };
    }

    const token = String(args.review_token || "").trim();
    if (!token) throw new BridgeError("VALIDATION_ERROR", "A fresh review_token from confirm=false is required");
    const reviewed = await oauthVerifySignedToken(token, secret);
    const scope = reviewed?.scope;
    if (!reviewed || reviewed.version !== TOKEN_VERSION || reviewed.kind !== TOKEN_KIND
        || scope?.bank !== bank || scope?.cycle_month !== cycleMonth || scope?.rows_hash !== rowsHash
        || !HEX_SHA256.test(String(reviewed.before_hash || ""))
        || !HEX_SHA256.test(String(reviewed.filtered_rows_hash || ""))
        || !HEX_SHA256.test(String(reviewed.spreadsheet_url_hash || ""))) {
      throw new BridgeError("VALIDATION_ERROR", "review_token is invalid, expired or bound to a different row selection");
    }

    const fresh = await sync();
    if (fresh.status !== "preview") return { status: "sheet_sync_incomplete", bank, cycle_month: cycleMonth, sheet_sync: fresh };
    if (fresh.before?.length !== rows.length
        || await hashValue(fresh.before) !== reviewed.before_hash
        || await hashValue(fresh.filtered_rows) !== reviewed.filtered_rows_hash
        || await hashValue(fresh.spreadsheet_url) !== reviewed.spreadsheet_url_hash) {
      return {
        status: "sheet_sync_incomplete",
        bank,
        cycle_month: cycleMonth,
        before: fresh.before || [],
        filtered_rows: fresh.filtered_rows || [],
        spreadsheet_url: fresh.spreadsheet_url || null,
        sheet_sync: { status: "error", error: "BATCH_PRUNE_STALE_PREVIEW" },
        warning: "Sheet changed since preview. No rows were removed; review a fresh preview.",
      };
    }

    const result = await syncBatchSheet(env, cycleMonth, {
      bank,
      manual_remove_records: manualRemoveRecords,
      manual_prune_key: manualPruneKey,
      preview_only: false,
      reviewed_filtered_rows: fresh.filtered_rows,
      expected_before: fresh.before,
      expected_before_hash: reviewed.before_hash,
      signal,
    });
    if (result.status !== "ok") {
      result.removed_count = null;
      result.remaining_count = null;
      return { status: "sheet_sync_incomplete", bank, cycle_month: cycleMonth, sheet_sync: result };
    }
    return {
      status: "completed",
      bank,
      cycle_month: cycleMonth,
      requested_count: rows.length,
      removed_count: result.removed_count,
      remaining_count: result.remaining_count,
      target_tab: result.target_tab,
      spreadsheet_url: result.spreadsheet_url || fresh.spreadsheet_url || null,
      sheet_sync: result,
    };
  };
}
