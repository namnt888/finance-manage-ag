/**
 * Purpose: Declare the Auto-Pay MCP input contracts.
 * Owns: Zod validators and JSON tool definitions for get_card_autopay_cycles / upsert_card_autopay_batch, plus the
 * VALIDATION_ERROR issue formatter.
 * Dependencies: zod only.
 * Invariants: Tool names, descriptions, aliases (items/entries/cards, account_name/card_name/card_account_id,
 * amount/statement_amount, source_* aliases) and the confirm=false default are part of the 47-tool registry fingerprint
 * and must not change.
 */
import { z } from "zod";

export const upsertBatchSchema = z.object({
  cycle_month: z.string().regex(/^\d{4}-\d{2}$/, "cycle_month must be YYYY-MM").nullable().optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "due_date must be YYYY-MM-DD").nullable().optional(),
  cluster_key: z.string().trim().min(1).optional(),
  account_name: z.string().trim().min(1).optional(),
  card_name: z.string().trim().min(1).optional(),
  card_account_id: z.string().trim().min(1).optional(),
  source_bank_name: z.string().trim().min(1).optional().nullable(),
  source_account_name: z.string().trim().min(1).optional().nullable(),
  source_account: z.string().trim().min(1).optional().nullable(),
  source_bank_id: z.string().trim().min(1).optional().nullable(),
  export_bank: z.string().trim().min(1).max(32).optional().nullable(),
  sync_sheet: z.boolean().optional(),
  statement_amount: z.number().finite().min(0).optional(),
  amount: z.number().finite().min(0).optional(),
  items: z.array(z.object({
    card_name: z.string().trim().min(1).optional(),
    account_name: z.string().trim().min(1).optional(),
    card_account_id: z.string().trim().min(1).optional(),
    amount: z.number().finite().min(0).optional(),
    statement_amount: z.number().finite().min(0).optional(),
  }).passthrough()).min(1).optional(),
  entries: z.array(z.object({
    card_name: z.string().trim().min(1).optional(),
    account_name: z.string().trim().min(1).optional(),
    card_account_id: z.string().trim().min(1).optional(),
    amount: z.number().finite().min(0).optional(),
    statement_amount: z.number().finite().min(0).optional(),
  }).passthrough()).min(1).optional(),
  cards: z.array(z.object({
    card_name: z.string().trim().min(1).optional(),
    account_name: z.string().trim().min(1).optional(),
    card_account_id: z.string().trim().min(1).optional(),
    amount: z.number().finite().min(0).optional(),
    statement_amount: z.number().finite().min(0).optional(),
  }).passthrough()).min(1).optional(),
  notes: z.string().trim().optional().nullable(),
  confirm: z.boolean().optional().default(false),
}).passthrough();

export const getCyclesSchema = z.object({
  cycle_month: z.string().regex(/^\d{4}-\d{2}$/, "cycle_month must be YYYY-MM").nullable().optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "due_date must be YYYY-MM-DD").nullable().optional(),
  from_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from_due_date must be YYYY-MM-DD").nullable().optional(),
  cluster_filter: z.string().trim().optional(),
}).passthrough();

export function formatZodIssues(error) {
  return error.issues.map((issue) => {
    const path = Array.isArray(issue.path) && issue.path.length ? issue.path.map(String).join(".") : "<root>";
    const received = issue.received === undefined ? "" : `; received=${issue.received}`;
    const expected = issue.expected === undefined ? "" : `; expected=${issue.expected}`;
    return `${path}: ${issue.message}${expected}${received}`;
  }).join(" | ");
}

export const AUTOPAY_TOOL_DEFINITIONS = [
  {
    name: "get_card_autopay_cycles",
    description: "List credit card auto-pay clusters using the next due date. Use from_due_date for the same upcoming-cycle view as Telegram /autopay, or an explicit cycle_month/due_date.",
    inputSchema: {
      type: "object",
      additionalProperties: true,
      properties: {
        cycle_month: { type: ["string", "null"], description: "Payment-due YYYY-MM. Null is treated as omitted when resolving upcoming due dates." },
        due_date: { type: ["string", "null"], description: "Explicit payment due date YYYY-MM-DD; takes precedence over cycle_month; null means omitted" },
        from_due_date: { type: ["string", "null"], description: "Resolve clusters whose due date is on/after this YYYY-MM-DD, matching Telegram /autopay; null means today" },
        cluster_filter: { type: "string", description: "Keyword filter matched against cluster, source bank, and card names" },
      },
    },
  },
  {
    name: "upsert_card_autopay_batch",
    description: "Preview/save an auto-pay batch shared by MCP and Telegram. Resolve by cluster_key or account/card name; accept items/entries with amount/statement_amount and root-level single-card shorthand. confirm=false never writes.",
    inputSchema: {
      type: "object",
      additionalProperties: true,
      properties: {
        cycle_month: { type: ["string", "null"], description: "Payment-due YYYY-MM; null is omitted and inferred from due_date" },
        due_date: { type: ["string", "null"], description: "Exact payment due date YYYY-MM-DD; drives cycle_month; null means omitted" },
        cluster_key: { type: "string", description: "Existing/discovered cluster key; alternative to account/card name" },
        account_name: { type: "string", description: "Friendly account/card name used to resolve its cluster" },
        card_name: { type: "string", description: "Alias of account_name" },
        card_account_id: { type: "string", description: "Single-card shorthand UUID; alternative to account_name/card_name" },
        source_bank_name: { type: ["string", "null"], description: "Optional source bank; also accepts source_account_name" },
        source_account_name: { type: ["string", "null"], description: "Alias of source_bank_name" },
        source_account: { type: ["string", "null"], description: "Alias of source_bank_name/source_account_name" },
        source_bank_id: { type: ["string", "null"], description: "Optional source bank UUID" },
        export_bank: { type: ["string", "null"], description: "Bank batch template/profile to sync/export (MBB or VIB). Existing cycle export_bank is reused when omitted." },
        sync_sheet: { type: "boolean", default: true, description: "After confirm=true, wait for one scoped batch Sheet sync and return its result. Set false only to queue the sync in background." },
        statement_amount: { type: "number", minimum: 0, description: "Single-card shorthand amount" },
        amount: { type: "number", minimum: 0, description: "Alias of single-card statement_amount" },
        items: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            additionalProperties: true,
            properties: {
              card_name: { type: "string" },
              account_name: { type: "string" },
              card_account_id: { type: "string" },
              amount: { type: "number", minimum: 0 },
              statement_amount: { type: "number", minimum: 0 },
              note: { type: "string", description: "Optional item/batch note hint" },
            },
          },
        },
        entries: { type: "array", description: "Alias of items with the same item shape" },
        cards: { type: "array", description: "Alias of items/entries with the same item shape" },
        notes: { type: ["string", "null"] },
        confirm: { type: "boolean", default: false },
      },
    },
  },
];
