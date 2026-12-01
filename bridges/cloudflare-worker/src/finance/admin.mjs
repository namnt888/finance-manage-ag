/**
 * Purpose: Keep the existing allowlisted finance administration operations in a service.
 * Owns: Admin record validation, preview, update and audit reads.
 * Dependencies: Injected database query and limit helper; pure JSON decoding.
 * Invariants: No transport dependency; existing confirm and audit behavior remains unchanged.
 */
import { parseJsonObject } from "../core/text.mjs";
import { PublicError } from "../core/errors.mjs";
import { isYieldPocket } from "../core/accounts.mjs";

export function createFinanceAdmin({ queryNeon, clampLimit }) {
  const ADMIN_RESOURCE_CONFIG = {
    account: {
      table: "accounts",
      idArg: "account_id",
      nameArg: "account_name",
      readableFields: [
        "id", "name", "type", "is_active", "status", "parent_id", "credit_limit",
        "cashback_type", "billing_day", "payment_due_day", "receiver_name", "account_number",
        "bank_receive", "bank_number", "image_url", "is_salary_account", "is_mom_salary_account",
        "annual_fee", "cashback_policy", "interest_config", "fx_fee_rate", "fx_fee_on_refund",
      ],
      fields: {
        name: { type: "text" },
        type: { type: "text" },
        is_active: { type: "boolean" },
        status: { type: "text" },
        parent_id: { type: "nullableId", referenceTable: "accounts" },
        credit_limit: { type: "nonnegative" },
        cashback_type: { type: "nullableText" },
        billing_day: { type: "day" },
        payment_due_day: { type: "day" },
        receiver_name: { type: "nullableText" },
        account_number: { type: "nullableText" },
        bank_receive: { type: "nullableText" },
        bank_number: { type: "nullableText" },
        image_url: { type: "nullableText" },
        is_salary_account: { type: "boolean" },
        is_mom_salary_account: { type: "boolean" },
        annual_fee: { type: "nonnegative" },
        cashback_policy: { type: "json" },
        interest_config: { type: "json" },
        fx_fee_rate: { type: "nullableNonnegative" },
        fx_fee_on_refund: { type: "boolean" },
      },
    },
    cashback_rule: {
      table: "cashback_rules",
      idArg: "rule_id",
      readableFields: [
        "id", "account_id", "category_id", "rate", "fixed_amount", "max_budget",
        "is_excluded", "merchant_match", "min_cycle_spend", "exclude_mcc", "sub_caps",
      ],
      fields: {
        account_id: { type: "id", referenceTable: "accounts" },
        category_id: { type: "nullableId", referenceTable: "categories" },
        rate: { type: "nullableNonnegative" },
        fixed_amount: { type: "nonnegative" },
        max_budget: { type: "nullableNonnegative" },
        is_excluded: { type: "boolean" },
        merchant_match: { type: "nullableText" },
        min_cycle_spend: { type: "nonnegative" },
        exclude_mcc: { type: "nullableText" },
        sub_caps: { type: "jsonArray" },
      },
    },
    person: {
      table: "people",
      idArg: "person_id",
      nameArg: "person_name",
      readableFields: [
        "id", "name", "label", "is_active", "image_url", "sheet_url", "has_electricity",
        "has_water", "repay_account_id", "is_favorite", "sheet_show_bank_account",
        "sheet_show_qr_image", "sheet_mode", "sheet_year_url", "disable_installment_gen",
        "sheet_receipt_info", "balance_tolerance",
      ],
      fields: {
        name: { type: "text" },
        label: { type: "nullableText" },
        is_active: { type: "boolean" },
        image_url: { type: "nullableText" },
        sheet_url: { type: "nullableUrl" },
        has_electricity: { type: "boolean" },
        has_water: { type: "boolean" },
        repay_account_id: { type: "nullableId", referenceTable: "accounts" },
        is_favorite: { type: "boolean" },
        sheet_show_bank_account: { type: "boolean" },
        sheet_show_qr_image: { type: "boolean" },
        sheet_mode: { type: "nullableText" },
        sheet_year_url: { type: "nullableUrl" },
        disable_installment_gen: { type: "boolean" },
        sheet_receipt_info: { type: "json" },
        balance_tolerance: { type: "nullableNonnegative" },
      },
    },
    deploy_config: {
      table: "deploy_configs",
      idArg: "config_id",
      readableFields: ["id", "type", "person_id", "sheet_url", "spreadsheet_url", "config_json", "updated_at"],
      fields: {
        type: { type: "text" },
        person_id: { type: "nullableId", referenceTable: "people" },
        sheet_url: { type: "nullableUrl" },
        spreadsheet_url: { type: "nullableUrl" },
        config_json: { type: "json" },
      },
    },
  };

  function normalizeAdminValue(field, definition, rawValue) {
    if (rawValue === null && ["nullableText", "nullableId", "nullableUrl", "nullableNonnegative", "day", "json", "jsonArray"].includes(definition.type)) {
      return null;
    }
    if (definition.type === "text" || definition.type === "nullableText") {
      const value = String(rawValue ?? "").trim();
      if (definition.type === "text" && !value) throw new PublicError(`${field} cannot be empty`);
      if (definition.type === "nullableText" && rawValue == null) return null;
      return value;
    }
    if (definition.type === "id" || definition.type === "nullableId") {
      const value = String(rawValue ?? "").trim();
      if (!value) {
        if (definition.type === "nullableId") return null;
        throw new PublicError(`${field} is required`);
      }
      return value;
    }
    if (definition.type === "boolean") {
      if (typeof rawValue !== "boolean") throw new PublicError(`${field} must be a boolean`);
      return rawValue;
    }
    if (["nonnegative", "nullableNonnegative"].includes(definition.type)) {
      const value = Number(rawValue);
      if (!Number.isFinite(value) || value < 0) throw new PublicError(`${field} must be a non-negative number`);
      return value;
    }
    if (definition.type === "day") {
      const value = Number(rawValue);
      if (!Number.isInteger(value) || value < 1 || value > 31) throw new PublicError(`${field} must be an integer from 1 to 31`);
      return value;
    }
    if (definition.type === "nullableUrl") {
      const value = String(rawValue ?? "").trim();
      if (!value) return null;
      let parsed;
      try { parsed = new URL(value); } catch { throw new PublicError(`${field} must be a valid URL`); }
      if (parsed.protocol !== "https:") throw new PublicError(`${field} must use https`);
      return value;
    }
    if (definition.type === "json" || definition.type === "jsonArray") {
      const parsed = typeof rawValue === "string" ? JSON.parse(rawValue) : rawValue;
      if (definition.type === "jsonArray" && !Array.isArray(parsed)) throw new PublicError(`${field} must be a JSON array`);
      if (definition.type === "json" && (parsed === null || typeof parsed !== "object")) {
        if (parsed === null && rawValue === null) return null;
        throw new PublicError(`${field} must be a JSON object or array`);
      }
      return JSON.stringify(parsed);
    }
    throw new PublicError(`Unsupported admin field type for ${field}`);
  }

  function adminSelectFields(resource) {
    const config = ADMIN_RESOURCE_CONFIG[resource];
    const base = config.readableFields.map((field) => `t.${field}`).join(", ");
    if (resource === "cashback_rule") return `${base}, a.name AS account_name, c.name AS category_name`;
    if (resource === "deploy_config") return `${base}, p.name AS person_name`;
    return base;
  }

  async function findAdminRecord(env, resource, args) {
    const config = ADMIN_RESOURCE_CONFIG[resource];
    const predicates = [];
    const params = [];
    const id = String(args[config.idArg] || "").trim();
    const nameArg = config.nameArg ? String(args[config.nameArg] || "").trim() : "";
    if (id) {
      params.push(id);
      predicates.push("t.id = $1");
    } else if (nameArg) {
      params.push(nameArg);
      predicates.push("LOWER(t.name) = LOWER(TRIM($1))");
    } else if (resource === "cashback_rule") {
      if (!args.account_name || !args.category_name) {
        throw new PublicError("cashback rule lookup requires rule_id, or both account_name and category_name");
      }
      params.push(String(args.account_name).trim(), String(args.category_name).trim());
      predicates.push("LOWER(a.name) = LOWER(TRIM($1))");
      predicates.push("LOWER(c.name) = LOWER(TRIM($2))");
    } else if (resource === "deploy_config") {
      if (!args.person_name || !args.type) {
        throw new PublicError("deploy config lookup requires config_id, or both person_name and type");
      }
      params.push(String(args.person_name).trim(), String(args.type).trim());
      predicates.push("LOWER(p.name) = LOWER(TRIM($1))");
      predicates.push("LOWER(t.type) = LOWER(TRIM($2))");
    } else {
      throw new PublicError(`${config.idArg} or ${config.nameArg || "exact lookup fields"} is required`);
    }

    const joins = resource === "cashback_rule"
      ? "LEFT JOIN public.accounts a ON a.id = t.account_id LEFT JOIN public.categories c ON c.id = t.category_id"
      : resource === "deploy_config"
        ? "LEFT JOIN public.people p ON p.id = t.person_id"
        : "";
    const rows = await queryNeon(
      env,
      `SELECT ${adminSelectFields(resource)} FROM public.${config.table} t ${joins}
     WHERE ${predicates.join(" AND ")}`,
      params
    );
    if (rows.length === 0) throw new PublicError(`${resource} not found`);
    if (rows.length > 1) throw new PublicError(`${resource} lookup is ambiguous; use ${config.idArg}`);
    return rows[0];
  }

  async function listAdminRecords(env, resource, args = {}) {
    const config = ADMIN_RESOURCE_CONFIG[resource];
    const predicates = ["1=1"];
    const params = [];
    let joins = "";
    if (resource === "cashback_rule") joins = "LEFT JOIN public.accounts a ON a.id = t.account_id LEFT JOIN public.categories c ON c.id = t.category_id";
    if (resource === "deploy_config") joins = "LEFT JOIN public.people p ON p.id = t.person_id";

    if (args.account_name) {
      params.push(`%${String(args.account_name).trim()}%`);
      const ref = "$" + params.length;
      if (resource === "cashback_rule") predicates.push(`LOWER(a.name) LIKE LOWER(${ref})`);
      else predicates.push(`LOWER(t.name) LIKE LOWER(${ref})`);
    }
    if (args.person_name) {
      params.push(`%${String(args.person_name).trim()}%`);
      const ref = "$" + params.length;
      if (resource === "deploy_config") predicates.push(`LOWER(p.name) LIKE LOWER(${ref})`);
      else predicates.push(`LOWER(t.name) LIKE LOWER(${ref})`);
    }
    if (args.type) {
      params.push(String(args.type).trim());
      const ref = "$" + params.length;
      predicates.push(`LOWER(t.type) = LOWER(${ref})`);
    }
    if (args.include_inactive !== true && resource === "account") predicates.push("COALESCE(t.is_active, true) = true");
    if (args.include_inactive !== true && resource === "person") predicates.push("COALESCE(t.is_active, true) = true");
    if (args.limit !== undefined) {
      params.push(clampLimit(args.limit, 50, 200));
    } else {
      params.push(resource === "cashback_rule" || resource === "deploy_config" ? 200 : 100);
    }
    const rows = await queryNeon(
      env,
      `SELECT ${adminSelectFields(resource)} FROM public.${config.table} t ${joins}
     WHERE ${predicates.join(" AND ")}
     ORDER BY t.id LIMIT $${params.length}`,
      params
    );
    if (resource === "account") {
      for (const row of rows) row.is_yield_pocket = isYieldPocket(row);
    }
    return { count: rows.length, [resource + "s"]: rows };
  }

  async function validateAdminReferences(env, updates) {
    for (const [field, definition, value] of updates) {
      if (!definition.referenceTable || value === null) continue;
      const rows = await queryNeon(env, `SELECT id FROM public.${definition.referenceTable} WHERE id = $1 LIMIT 1`, [value]);
      if (!rows.length) throw new PublicError(`${field} references a missing record in ${definition.referenceTable}`);
    }
  }

  async function getAdminAuditLog(env, args = {}) {
    const limit = clampLimit(args.limit, 50, 200);
    const params = [];
    const predicates = ["1=1"];
    if (args.resource) {
      params.push(String(args.resource).trim());
      const ref = "$" + params.length;
      predicates.push(`resource = ${ref}`);
    }
    if (args.record_id) {
      params.push(String(args.record_id).trim());
      const ref = "$" + params.length;
      predicates.push(`record_id = ${ref}`);
    }
    params.push(limit);
    const rows = await queryNeon(
      env,
      `SELECT id, resource, record_id, action, before_json, after_json, reason, actor, created_at
     FROM public.admin_audit_log
     WHERE ${predicates.join(" AND ")}
     ORDER BY created_at DESC LIMIT $${params.length}`,
      params
    );
    return {
      count: rows.length,
      entries: rows.map((row) => ({
        ...row,
        before_json: parseJsonObject(row.before_json),
        after_json: parseJsonObject(row.after_json),
      })),
    };
  }

/** Preview unless explicitly confirmed; confirmed changes and audit retain the existing service policy. */
  async function updateAdminRecord(env, resource, args = {}) {
    const config = ADMIN_RESOURCE_CONFIG[resource];
    const supplied = args.changes;
    if (!supplied || typeof supplied !== "object" || Array.isArray(supplied)) {
      throw new PublicError("changes must be a non-empty object");
    }
    const updates = [];
    for (const [field, rawValue] of Object.entries(supplied)) {
      const definition = config.fields[field];
      if (!definition) throw new PublicError(`Field is not writable for ${resource}: ${field}`);
      updates.push([field, definition, normalizeAdminValue(field, definition, rawValue)]);
    }
    if (!updates.length) throw new PublicError("changes must contain at least one writable field");

    const before = await findAdminRecord(env, resource, args);
    const preview = {};
    for (const [field, , value] of updates) preview[field] = value;
    if (args.confirm !== true) {
      return {
        status: "confirmation_required",
        resource,
        record_id: before.id,
        before,
        changes: preview,
        warning: "No data changed. Review before/changes and call again with confirm=true.",
      };
    }

    if (!String(args.reason || "").trim()) {
      throw new PublicError("reason is required when confirm=true so the change can be audited");
    }
    await validateAdminReferences(env, updates);
    const params = [];
    const sets = updates.map(([field, , value]) => {
      params.push(value);
      return `${field} = $${params.length}`;
    });
    if (resource === "deploy_config") {
      params.push(new Date().toISOString());
      sets.push(`updated_at = $${params.length}`);
    }
    params.push(before.id);
    await queryNeon(
      env,
      `UPDATE public.${config.table} SET ${sets.join(", ")} WHERE id = $${params.length}`,
      params
    );

    const after = await findAdminRecord(env, resource, { [config.idArg]: before.id });
    const auditId = crypto.randomUUID();
    await queryNeon(
      env,
      `INSERT INTO public.admin_audit_log
       (id, resource, record_id, action, before_json, after_json, reason, actor)
     VALUES ($1, $2, $3, 'update', $4, $5, $6, $7)`,
      [auditId, resource, before.id, JSON.stringify(before), JSON.stringify(after), args.reason || null, "finance-mcp"]
    );
    return {
      status: "updated",
      resource,
      record_id: before.id,
      audit_id: auditId,
      changed_fields: updates.map(([field]) => field),
      before,
      after,
    };
  }
  return { getAdminAuditLog, listAdminRecords, updateAdminRecord };
}
