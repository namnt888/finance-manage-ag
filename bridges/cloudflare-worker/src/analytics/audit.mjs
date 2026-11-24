/**
 * Purpose: Audit-trail reads for MCP (get_finance_audit_logs).
 * Owns: transaction_audit_log and admin_audit_log queries and their before/after JSON decoding.
 * Dependencies: core/errors.mjs, analytics/common.mjs; injected queryNeon.
 * Invariants: read-only; newest first (created_at DESC, id DESC); invalid source/operation/date fail with
 *             VALIDATION_ERROR before any query; undecodable JSON is returned as the raw string.
 */
import { BridgeError } from "../core/errors.mjs";
import { intArg, isoDate, parseJson } from "./common.mjs";

export function createAuditLogRead({ queryNeon }) {
  /**
   * get_finance_audit_logs. source=transaction (default) | admin | all. Transaction filters: transaction_id,
   * operation (insert/update/delete), from_date/to_date (inclusive UTC audit dates). Pagination: limit 1–200
   * (default 50) and offset ≥ 0 for both sources; transaction_audit adds total_count and has_more. Side effects: none.
   */
  async function auditLogs(env, args) {
    const limit = intArg(args.limit, 50, 1, 200);
    const offset = intArg(args.offset, 0, 0, 100000);
    const source = String(args.source || "transaction").trim().toLowerCase();
    if (!["transaction", "admin", "all"].includes(source)) throw new BridgeError("VALIDATION_ERROR", "source must be transaction, admin or all");
    const result = { source, limit, offset };
    if (source === "transaction" || source === "all") {
      const params = [];
      const where = [];
      if (args.transaction_id) { params.push(String(args.transaction_id).trim()); where.push(`transaction_id = $${params.length}`); }
      if (args.operation) {
        const op = String(args.operation).trim().toLowerCase();
        if (!["insert", "update", "delete"].includes(op)) throw new BridgeError("VALIDATION_ERROR", "operation must be insert, update or delete");
        params.push(op); where.push(`operation = $${params.length}`);
      }
      if (args.from_date) { params.push(isoDate(args.from_date, "from_date")); where.push(`substr(created_at, 1, 10) >= $${params.length}`); }
      if (args.to_date) { params.push(isoDate(args.to_date, "to_date")); where.push(`substr(created_at, 1, 10) <= $${params.length}`); }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const countRows = await queryNeon(env, `SELECT COUNT(*) AS total_count FROM public.transaction_audit_log ${whereSql}`, [...params]);
      params.push(limit, offset);
      const rows = await queryNeon(
        env,
        `SELECT id, operation, transaction_id, before_json, after_json, created_at
         FROM public.transaction_audit_log ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      const total = Number(countRows[0]?.total_count || 0);
      result.transaction_audit = {
        total_count: total,
        has_more: offset + rows.length < total,
        entries: rows.map((row) => ({ ...row, before_json: parseJson(row.before_json), after_json: parseJson(row.after_json) })),
      };
    }
    if (source === "admin" || source === "all") {
      const rows = await queryNeon(
        env,
        `SELECT id, resource, record_id, action, before_json, after_json, reason, actor, created_at
         FROM public.admin_audit_log
         ORDER BY created_at DESC, id DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      result.admin_audit = rows.map((row) => ({ ...row, before_json: parseJson(row.before_json), after_json: parseJson(row.after_json) }));
    }
    return result;
  }

  return auditLogs;
}
