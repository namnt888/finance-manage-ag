/** Purpose: Handle allowlisted finance resource creation; Owns: preview, validation and audit.
 * Dependencies: Injected primary database/configuration and note sync; Invariants: mutation requires explicit confirmation.
 */
import { z } from "zod";
import { buildObsidianNote, deleteObsidianNoteFromGitHub, syncObsidianNoteToGitHub } from "./obsidian_sync.mjs";
import { PublicError } from "./core/errors.mjs";
import { accountLookup } from "./finance/account_lookup.mjs";
const { normalizeAccountNumber, normalizeAccountText, resolveAccountSelector } = accountLookup;

const id = z.string().trim().uuid("must be a valid UUID");
const nonempty = (field) => z.string({ required_error: `${field} is required` }).trim().min(1, `${field} cannot be empty`);
const nullableText = z.string().trim().optional().nullable();
const nullableHttpsUrl = z.string().url().refine((value) => value.startsWith("https://"), "must use https").nullable().optional();
const boolean = z.boolean().optional().default(true);
const nonnegative = z.number().finite().min(0);
const day = z.number().int().min(1).max(31);
const jsonValue = z.record(z.any()).or(z.array(z.any())).nullable().optional();

const confirmShape = {
  reason: z.string().trim().min(1).optional(),
  confirm: z.boolean().optional().default(false),
};

export const createSchemas = {
  account: z.object({
    name: nonempty("name"),
    type: z.enum(["bank", "credit_card", "wallet", "cash", "invest", "investment"]),
    parent_id: id.optional().nullable(),
    parent_name: z.string().trim().min(1).optional().nullable(),
    initial_balance: nonnegative.optional().default(0),
    credit_limit: nonnegative.optional(),
    billing_day: day.optional(),
    payment_due_day: day.optional(),
    cashback_type: nullableText,
    receiver_name: nullableText,
    account_number: nullableText,
    bank_receive: nullableText,
    bank_number: nullableText,
    image_url: nullableHttpsUrl,
    is_salary_account: z.boolean().optional().default(false),
    is_mom_salary_account: z.boolean().optional().default(false),
    annual_fee: nonnegative.optional().default(0),
    cashback_policy: jsonValue,
    interest_config: jsonValue,
    fx_fee_rate: nonnegative.nullable().optional(),
    fx_fee_on_refund: z.boolean().optional().default(false),
    is_active: z.boolean().optional().default(true),
    status: z.string().trim().min(1).optional().default("active"),
    ...confirmShape,
  }).strict().superRefine((value, ctx) => {
    if (value.type === "credit_card") {
      for (const field of ["credit_limit", "billing_day", "payment_due_day"]) {
        if (value[field] === undefined) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} is required for credit_card` });
        }
      }
    }
    if (value.parent_id && value.parent_name) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["parent_name"], message: "provide parent_id or parent_name, not both" });
    }
  }),
  person: z.object({
    name: nonempty("name"),
    label: nullableText,
    image_url: nullableHttpsUrl,
    sheet_url: nullableHttpsUrl,
    sheet_year_url: nullableHttpsUrl,
    repay_account_id: id.optional().nullable(),
    has_electricity: z.boolean().optional().default(false),
    has_water: z.boolean().optional().default(false),
    is_favorite: z.boolean().optional().default(false),
    sheet_show_bank_account: z.boolean().optional().default(false),
    sheet_show_qr_image: z.boolean().optional().default(false),
    sheet_mode: z.string().trim().min(1).optional().nullable(),
    disable_installment_gen: z.boolean().optional().default(false),
    sheet_receipt_info: jsonValue,
    balance_tolerance: nonnegative.nullable().optional(),
    is_active: z.boolean().optional().default(true),
    ...confirmShape,
  }).strict(),
  category: z.object({
    name: nonempty("name"),
    code: nullableText,
    type: nullableText,
    parent_id: id.optional().nullable(),
    image_url: nullableHttpsUrl,
    mcc: nullableText,
    is_active: z.boolean().optional().default(true),
    ...confirmShape,
  }).strict(),
  cashback_rule: z.object({
    account_id: id.optional(),
    account_name: z.string().trim().min(1).optional(),
    category_id: id.optional(),
    category_name: z.string().trim().min(1).optional(),
    rate: z.number().finite().min(0).max(1).optional().default(0),
    fixed_amount: nonnegative.optional().default(0),
    max_budget: nonnegative.nullable().optional(),
    is_excluded: z.boolean().optional().default(false),
    merchant_match: nullableText,
    min_cycle_spend: nonnegative.optional().default(0),
    exclude_mcc: nullableText,
    sub_caps: z.array(z.any()).optional().default([]),
    ...confirmShape,
  }).strict().superRefine((value, ctx) => {
    if (Boolean(value.account_id) === Boolean(value.account_name)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["account_id"], message: "provide exactly one of account_id or account_name" });
    }
    if (Boolean(value.category_id) === Boolean(value.category_name)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["category_id"], message: "provide exactly one of category_id or category_name" });
    }
  }),
  shop: z.object({
    name: nonempty("name"),
    image_url: nullableHttpsUrl,
    is_active: z.boolean().optional().default(true),
    ...confirmShape,
  }).strict(),
};

const resourceConfig = {
  account: {
    table: "accounts",
    selectable: "*",
    columns: [
      "name", "type", "parent_id", "initial_balance", "credit_limit", "billing_day", "payment_due_day",
      "cashback_type", "receiver_name", "account_number", "bank_receive", "bank_number", "image_url",
      "is_salary_account", "is_mom_salary_account", "annual_fee", "cashback_policy", "interest_config",
      "fx_fee_rate", "fx_fee_on_refund", "is_active", "status",
    ],
  },
  person: {
    table: "people",
    selectable: "*",
    columns: [
      "name", "label", "image_url", "sheet_url", "sheet_year_url", "repay_account_id",
      "has_electricity", "has_water", "is_favorite", "sheet_show_bank_account", "sheet_show_qr_image",
      "sheet_mode", "disable_installment_gen", "sheet_receipt_info", "balance_tolerance", "is_active",
    ],
  },
  category: {
    table: "categories",
    selectable: "*",
    columns: ["name", "code", "type", "parent_id", "image_url", "mcc", "is_active"],
  },
  cashback_rule: {
    table: "cashback_rules",
    selectable: "*",
    columns: [
      "account_id", "category_id", "rate", "fixed_amount", "max_budget", "is_excluded",
      "merchant_match", "min_cycle_spend", "exclude_mcc", "sub_caps",
    ],
  },
  shop: {
    table: "shops",
    selectable: "*",
    columns: ["name", "image_url", "is_active"],
  },
};

const toolDefinitions = [
  {
    name: "create_finance_account",
    description: "Preview/create an account in Turso with strict type rules. credit_card requires credit_limit, billing_day and payment_due_day; parent_name/id is resolved before insert. confirm=false never writes.",
    inputSchema: {
      type: "object",
      required: ["name", "type"],
      additionalProperties: false,
      properties: {
        name: { type: "string" },
        type: { type: "string", enum: ["bank", "credit_card", "wallet", "cash", "invest", "investment"] },
        parent_id: { type: ["string", "null"] }, parent_name: { type: ["string", "null"] },
        initial_balance: { type: "number", minimum: 0, default: 0 }, credit_limit: { type: "number", minimum: 0 },
        billing_day: { type: "integer", minimum: 1, maximum: 31 }, payment_due_day: { type: "integer", minimum: 1, maximum: 31 },
        cashback_type: { type: ["string", "null"] }, receiver_name: { type: ["string", "null"] },
        account_number: { type: ["string", "null"] }, bank_receive: { type: ["string", "null"] },
        bank_number: { type: ["string", "null"] }, image_url: { type: ["string", "null"] },
        is_salary_account: { type: "boolean", default: false }, is_mom_salary_account: { type: "boolean", default: false },
        annual_fee: { type: "number", minimum: 0, default: 0 }, cashback_policy: { type: ["object", "array", "null"] },
        interest_config: { type: ["object", "array", "null"] }, fx_fee_rate: { type: ["number", "null"], minimum: 0 },
        fx_fee_on_refund: { type: "boolean", default: false }, is_active: { type: "boolean", default: true },
        status: { type: "string", default: "active" }, reason: { type: "string" }, confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "create_finance_person",
    description: "Preview/create a person and optional Sheet/repayment settings in Turso. confirm=false resolves references and checks duplicates without writing.",
    inputSchema: {
      type: "object", required: ["name"], additionalProperties: false,
      properties: {
        name: { type: "string" }, label: { type: ["string", "null"] }, image_url: { type: ["string", "null"] },
        sheet_url: { type: ["string", "null"] }, sheet_year_url: { type: ["string", "null"] },
        repay_account_id: { type: ["string", "null"] }, has_electricity: { type: "boolean", default: false },
        has_water: { type: "boolean", default: false }, is_favorite: { type: "boolean", default: false },
        sheet_show_bank_account: { type: "boolean", default: false }, sheet_show_qr_image: { type: "boolean", default: false },
        sheet_mode: { type: ["string", "null"] }, disable_installment_gen: { type: "boolean", default: false },
        sheet_receipt_info: { type: ["object", "array", "null"] }, balance_tolerance: { type: ["number", "null"], minimum: 0 },
        is_active: { type: "boolean", default: true }, reason: { type: "string" }, confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "create_finance_category",
    description: "Preview/create a transaction category in Turso, checking name/code uniqueness and optional parent reference. confirm=false never writes.",
    inputSchema: {
      type: "object", required: ["name"], additionalProperties: false,
      properties: {
        name: { type: "string" }, code: { type: ["string", "null"] }, type: { type: ["string", "null"] },
        parent_id: { type: ["string", "null"] }, image_url: { type: ["string", "null"] },
        mcc: { type: ["string", "null"] }, is_active: { type: "boolean", default: true },
        reason: { type: "string" }, confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "create_finance_cashback_rule",
    description: "Preview/create a cashback rule after resolving account/category UUIDs and checking duplicate scope. confirm=false never writes.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        account_id: { type: "string" }, account_name: { type: "string" }, category_id: { type: "string" },
        category_name: { type: "string" }, rate: { type: "number", minimum: 0, maximum: 1, default: 0 },
        fixed_amount: { type: "number", minimum: 0, default: 0 }, max_budget: { type: ["number", "null"], minimum: 0 },
        is_excluded: { type: "boolean", default: false }, merchant_match: { type: ["string", "null"] },
        min_cycle_spend: { type: "number", minimum: 0, default: 0 }, exclude_mcc: { type: ["string", "null"] },
        sub_caps: { type: "array", default: [] }, reason: { type: "string" }, confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "create_finance_shop",
    description: "Preview/create a merchant/shop in Turso after case-insensitive duplicate detection. confirm=false never writes.",
    inputSchema: {
      type: "object", required: ["name"], additionalProperties: false,
      properties: {
        name: { type: "string" }, image_url: { type: ["string", "null"] },
        is_active: { type: "boolean", default: true }, reason: { type: "string" }, confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "delete_finance_account",
    description: "Preview/hard-delete an unused account (0 transactions, 0 child accounts) from Turso and delete its Obsidian .md file from GitHub. confirm=false never writes.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        account_id: { type: "string" },
        account_name: { type: "string" },
        reason: { type: "string" },
        confirm: { type: "boolean", default: false },
      },
    },
  },
];

function zodMessage(error) {
  return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
}

function serialize(value) {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (Array.isArray(value) || (value && typeof value === "object")) return JSON.stringify(value);
  return value;
}

async function resolveOne(query, table, value, field) {
  const selector = /^[0-9a-f-]{36}$/i.test(value || "")
    ? "id = $1"
    : "LOWER(name) = LOWER(TRIM($1))";
  const rows = await query(table, selector, value);
  if (!rows.length) throw new PublicError(`${field} was not found in ${table}`);
  if (rows.length > 1) throw new PublicError(`${field} is ambiguous in ${table}`);
  return rows[0];
}

export function createFinanceCreateTools({ queryPrimary, executeSqlTransaction, assertPrimaryWritable, config }) {
  const parse = (resource, input) => {
    const parsed = createSchemas[resource].safeParse(input || {});
    if (!parsed.success) {
      const error = new PublicError(`VALIDATION_ERROR: ${zodMessage(parsed.error)}`);
      error.code = "VALIDATION_ERROR";
      throw error;
    }
    return parsed.data;
  };

  async function prepare(env, resource, raw) {
    const queryTable = (table, selector, value) =>
      queryPrimary(env, `SELECT * FROM public.${table} WHERE ${selector} LIMIT 2`, [value]);
    const input = parse(resource, raw);
    const payload = { ...input };
    delete payload.confirm;
    delete payload.reason;
    delete payload.parent_name;
    delete payload.account_name;
    delete payload.category_name;

    let parentAccountName = null;
    let repayAccountName = null;
    if (resource === "account" && (input.parent_id || input.parent_name)) {
      const parentAccount = await resolveAccountSelector(queryPrimary, env, input.parent_id || input.parent_name, { idOnly: Boolean(input.parent_id) });
      if (!parentAccount) throw new PublicError("parent account was not found");
      payload.parent_id = parentAccount.id;
      parentAccountName = parentAccount.name || null;
    }
    if (resource === "person" && input.repay_account_id) {
      const repayAccount = await resolveOne(queryTable, "accounts", input.repay_account_id, "repay_account_id");
      repayAccountName = repayAccount.name || null;
    }
    if (resource === "category" && input.parent_id) {
      await resolveOne(queryTable, "categories", input.parent_id, "parent_id");
    }
    if (resource === "cashback_rule") {
      const account = await resolveAccountSelector(queryPrimary, env, input.account_id || input.account_name, { idOnly: Boolean(input.account_id) });
      if (!account) throw new PublicError("account was not found");
      const category = await resolveOne(queryTable, "categories", input.category_id || input.category_name, "category");
      payload.account_id = account.id;
      payload.category_id = category.id;
    }

    let duplicate = [];
    let accountSnapshot = null;
    if (resource === "account") {
      const accounts = await queryPrimary(env, "SELECT id, name, type, account_number FROM public.accounts");
      accountSnapshot = accounts;
      const number = normalizeAccountNumber(input.account_number);
      duplicate = accounts.filter((account) => normalizeAccountText(account.name) === normalizeAccountText(input.name)
        || (number && account.type === input.type && normalizeAccountNumber(account.account_number) === number));
    } else if (resource === "person") {
      duplicate = await queryPrimary(env, "SELECT id, name FROM public.people WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [input.name]);
    } else if (resource === "category") {
      duplicate = await queryPrimary(
        env,
        "SELECT id, name, code FROM public.categories WHERE LOWER(name) = LOWER(TRIM($1)) OR ($2 IS NOT NULL AND LOWER(COALESCE(code, '')) = LOWER(TRIM($2))) LIMIT 1",
        [input.name, input.code || null],
      );
    } else if (resource === "shop") {
      duplicate = await queryPrimary(env, "SELECT id, name FROM public.shops WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [input.name]);
    } else if (resource === "cashback_rule") {
      duplicate = await queryPrimary(
        env,
        `SELECT id FROM public.cashback_rules
         WHERE account_id = $1 AND category_id = $2
           AND LOWER(COALESCE(TRIM(merchant_match), '')) = LOWER(COALESCE(TRIM($3), ''))
         LIMIT 1`,
        [payload.account_id, payload.category_id, payload.merchant_match || null],
      );
    }
    if (duplicate.length) {
      const error = new PublicError(`DUPLICATE_RESOURCE: ${resource} already exists (${duplicate[0].name || duplicate[0].id})`);
      error.code = "DUPLICATE_RESOURCE";
      throw error;
    }
    return { input, payload, parentAccountName, repayAccountName, accountSnapshot };
  }

  async function execute(env, resource, raw) {
    const started = performance.now();
    const { input, payload, parentAccountName, repayAccountName, accountSnapshot } = await prepare(env, resource, raw);
    const resourceSettings = resourceConfig[resource];
    const columnsToInsert = resourceSettings.columns.filter((column) => payload[column] !== undefined);
    const values = columnsToInsert.map((column) => serialize(payload[column]));
    if (input.confirm !== true) {
      const previewNote = buildObsidianNote({
        resource,
        record: { id: "<generated on confirm>", ...payload },
        parentAccountName,
        repayAccountName,
      });
      return {
        status: "confirmation_required",
        resource,
        resolved: payload,
        insert_payload: Object.fromEntries([["id", "<generated on confirm>"], ...columnsToInsert.map((column, index) => [column, values[index]])]),
        ...(previewNote ? { obsidian_path: previewNote.path } : {}),
        warning: "No data changed. Review resolved/insert_payload, then repeat with confirm=true.",
        duration_ms: Math.round(performance.now() - started),
      };
    }
    await assertPrimaryWritable(env);
    const recordId = crypto.randomUUID();
    const auditId = crypto.randomUUID();
    const columns = ["id", ...columnsToInsert];
    const refs = columns.map((_, index) => `$${index + 1}`);
    const insertParams = [recordId, ...values];
    const duplicateParams = resource === "category"
      ? [payload.name, payload.code || null]
      : resource === "cashback_rule"
        ? [payload.account_id, payload.category_id, payload.merchant_match || null]
        : resource === "account"
          ? [payload.name, payload.type, normalizeAccountNumber(payload.account_number)]
          : [payload.name];
    let duplicateWhere;
    if (resource === "account") {
      duplicateWhere = `LOWER(REPLACE(TRIM(name), ' ', '')) = LOWER(REPLACE(TRIM($${insertParams.length + 1}), ' ', ''))
        OR ($${insertParams.length + 3} <> '' AND type = $${insertParams.length + 2}
          AND LOWER(REPLACE(REPLACE(COALESCE(account_number, ''), ' ', ''), '-', '')) = $${insertParams.length + 3})`;
    } else if (resource === "person" || resource === "shop") {
      duplicateWhere = `LOWER(name) = LOWER(TRIM($${insertParams.length + 1}))`;
    } else if (resource === "category") {
      duplicateWhere = `LOWER(name) = LOWER(TRIM($${insertParams.length + 1}))
        OR ($${insertParams.length + 2} IS NOT NULL
          AND LOWER(COALESCE(code, '')) = LOWER(TRIM($${insertParams.length + 2})))`;
    } else {
      duplicateWhere = `account_id = $${insertParams.length + 1}
        AND category_id = $${insertParams.length + 2}
        AND LOWER(COALESCE(TRIM(merchant_match), '')) = LOWER(COALESCE(TRIM($${insertParams.length + 3}), ''))`;
    }
    const params = [...insertParams, ...duplicateParams];
    let snapshotGuard = "";
    if (resource === "account") {
      params.push(JSON.stringify(accountSnapshot));
      const snapshotRef = `$${params.length}`;
      // The write transaction must see exactly the catalog used by Unicode-aware preflight.
      snapshotGuard = `AND (SELECT COUNT(*) FROM public.accounts) = json_array_length(${snapshotRef})
        AND NOT EXISTS (
          SELECT 1 FROM json_each(${snapshotRef}) snapshot
          LEFT JOIN public.accounts original ON original.id = json_extract(snapshot.value, '$.id')
          WHERE original.id IS NULL
            OR original.name IS NOT json_extract(snapshot.value, '$.name')
            OR original.type IS NOT json_extract(snapshot.value, '$.type')
            OR original.account_number IS NOT json_extract(snapshot.value, '$.account_number')
        )`;
    }
    try {
      const results = await executeSqlTransaction(env, [
        {
          sql: `INSERT INTO public.${resourceSettings.table} (${columns.join(", ")})
                SELECT ${refs.join(", ")}
                WHERE NOT EXISTS (
                  SELECT 1 FROM public.${resourceSettings.table} WHERE ${duplicateWhere}
                )
                ${snapshotGuard}
                RETURNING *`,
          params,
        },
        {
          sql: `INSERT INTO public.admin_audit_log
                  (id, resource, record_id, action, before_json, after_json, reason, actor)
                SELECT $1, $2, $3, 'create', '{}', $4, $5, 'finance-mcp'
                WHERE EXISTS (SELECT 1 FROM public.${resourceSettings.table} WHERE id = $3)`,
          params: [
            auditId,
            resource,
            recordId,
            JSON.stringify({ id: recordId, ...payload }),
            input.reason || `Created ${resource} via MCP`,
          ],
        },
      ]);
      const inserted = results?.[0];
      const returnedRecord = inserted?.rows?.[0] || inserted?.results?.[0] || null;
      const changes = inserted?.rowsAffected ?? inserted?.meta?.changes ?? 1;
      if (resource === "account" && !returnedRecord) {
        throw new PublicError("Account catalog changed or a duplicate was detected; review a new preview");
      }
      if (!returnedRecord && Number(changes) === 0) {
        const duplicate = new PublicError(`DUPLICATE_RESOURCE: ${resource} already exists`);
        duplicate.code = "DUPLICATE_RESOURCE";
        throw duplicate;
      }
      if (returnedRecord) {
        Object.assign(payload, returnedRecord);
      }
    } catch (error) {
      if (error instanceof PublicError) throw error;
      if (/unique constraint|unique violation|already exists|duplicate/i.test(String(error?.message || error))) {
        const duplicate = new PublicError(`DUPLICATE_RESOURCE: ${resource} already exists`);
        duplicate.code = "DUPLICATE_RESOURCE";
        throw duplicate;
      }
      throw error;
    }
    const record = { id: recordId, ...payload };
    const note = buildObsidianNote({ resource, record, parentAccountName, repayAccountName });
    const obsidian_sync = note ? await syncObsidianNoteToGitHub(config.github(env), note) : undefined;
    return {
      status: "created",
      resource,
      id: recordId,
      record,
      audit_id: auditId,
      ...(obsidian_sync ? { obsidian_sync } : {}),
      db_ms: Math.round(performance.now() - started),
      duration_ms: Math.round(performance.now() - started),
    };
  }

  async function executeDeleteAccount(env, raw) {
    const started = performance.now();
    const deleteSchema = z.object({
      account_id: id.optional(),
      account_name: z.string().trim().min(1).optional(),
      reason: z.string().trim().min(1).optional(),
      confirm: z.boolean().optional().default(false),
    }).strict().superRefine((value, ctx) => {
      if (Boolean(value.account_id) === Boolean(value.account_name)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["account_id"], message: "provide exactly one of account_id or account_name" });
      }
    });
    const parsed = deleteSchema.safeParse(raw || {});
    if (!parsed.success) {
      const error = new PublicError(`VALIDATION_ERROR: ${zodMessage(parsed.error)}`);
      error.code = "VALIDATION_ERROR";
      throw error;
    }
    const input = parsed.data;
    const queryTable = (table, selector, value) =>
      queryPrimary(env, `SELECT * FROM public.${table} WHERE ${selector} LIMIT 2`, [value]);
    const account = await resolveOne(queryTable, "accounts", input.account_id || input.account_name, input.account_id ? "account_id" : "account_name");

    const [txnRows, childRows, repayRows] = await Promise.all([
      queryPrimary(env, "SELECT COUNT(*) AS cnt FROM public.transactions WHERE account_id = $1 OR from_account_id = $1", [account.id]),
      queryPrimary(env, "SELECT COUNT(*) AS cnt FROM public.accounts WHERE parent_id = $1", [account.id]),
      queryPrimary(env, "SELECT COUNT(*) AS cnt FROM public.people WHERE repay_account_id = $1", [account.id]),
    ]);
    const txnCount = Number(txnRows?.[0]?.cnt || 0);
    const childCount = Number(childRows?.[0]?.cnt || 0);
    const repayCount = Number(repayRows?.[0]?.cnt || 0);
    if (txnCount > 0 || childCount > 0 || repayCount > 0) {
      const error = new PublicError(`HAS_DEPENDENCIES: Cannot hard-delete "${account.name}" (txns=${txnCount}, children=${childCount}, repay_people=${repayCount}). Use update_finance_account(is_active=false) instead.`);
      error.code = "HAS_DEPENDENCIES";
      throw error;
    }

    const note = buildObsidianNote({ resource: "account", record: account });
    if (input.confirm !== true) {
      return {
        status: "confirmation_required",
        resource: "account",
        action: "delete",
        target: { id: account.id, name: account.name, type: account.type, is_active: account.is_active },
        ...(note ? { obsidian_path: note.path } : {}),
        warning: "Permanent hard-delete from Turso and GitHub Obsidian vault. Review target, then repeat with confirm=true.",
        duration_ms: Math.round(performance.now() - started),
      };
    }

    await assertPrimaryWritable(env);
    const auditId = crypto.randomUUID();
    await executeSqlTransaction(env, [
      { sql: "DELETE FROM public.cashback_rules WHERE account_id = $1", params: [account.id] },
      { sql: "DELETE FROM public.accounts WHERE id = $1", params: [account.id] },
      {
        sql: `INSERT INTO public.admin_audit_log
                (id, resource, record_id, action, before_json, after_json, reason, actor)
              VALUES ($1, 'account', $2, 'delete', $3, '{}', $4, 'finance-mcp')`,
        params: [auditId, account.id, JSON.stringify(account), input.reason || `Deleted account ${account.name} via MCP`],
      },
    ]);

    const obsidian_sync = note ? await deleteObsidianNoteFromGitHub(config.github(env), note.path) : undefined;
    return {
      status: "deleted",
      resource: "account",
      id: account.id,
      deleted_account: { id: account.id, name: account.name, type: account.type },
      audit_id: auditId,
      ...(obsidian_sync ? { obsidian_sync } : {}),
      db_ms: Math.round(performance.now() - started),
      duration_ms: Math.round(performance.now() - started),
    };
  }

  const resources = {
    create_finance_account: "account",
    create_finance_person: "person",
    create_finance_category: "category",
    create_finance_cashback_rule: "cashback_rule",
    create_finance_shop: "shop",
  };
  return {
    tools: toolDefinitions,
    handlers: {
      ...Object.fromEntries(Object.entries(resources).map(([tool, resource]) => [
        tool,
        (env, args) => execute(env, resource, args),
      ])),
      delete_finance_account: (env, args) => executeDeleteAccount(env, args),
    },
  };
}
