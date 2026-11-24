/**
 * Purpose: Select the existing minimal tool schemas for natural-language Telegram requests.
 * Owns: Grounding detection and compact per-request tool selection.
 * Dependencies: Injected MCP tool registry.
 * Invariants: Tool names, schemas and grounding triggers remain unchanged.
 */
const TELEGRAM_TOOL_NAMES = new Set([
  "get_finance_context",
  "get_finance_snapshot",
  "get_finance_transactions",
  "get_finance_accounts",
  "get_finance_people",
  "get_finance_cashback_rules",
  "get_finance_health",
  "submit_finance_transaction",
  "submit_finance_transactions_batch",
  "update_finance_transaction",
  "delete_finance_transaction",
  "sync_person_sheet",
  "save_learned_alias",
  "create_finance_account",
  "create_finance_person",
  "create_finance_shop",
]);

export function needsToolGrounding(text) {
  return /(\d+|xoá|xóa|delete|sửa|update|số dư|hạn mức|khả dụng|công nợ|nợ|cashback|hoàn tiền|nhập|chi|thu|chuyển|lãi|interest|yield|hũ|bank|card|thẻ|stk|tk|vpbank|vpb|vcb|vib|acb|shinhan|sh|mbb|msb|bidv|techcombank|tcb|hdbank|sacombank|today|hôm nay|qua|repay|trả nợ|sync|sheet|giao dịch|txn|viết tắt|nhớ|learn|alias|là )/i.test(text || "");
}

export function createTelegramToolSelection({ BRIDGE_TOOLS }) {
  function compactJsonSchema(schema) {
    if (!schema || typeof schema !== "object") return schema;
    const out = {};
    for (const [k, v] of Object.entries(schema)) {
      if (k === "description") {
        if (typeof v === "string" && v.length <= 45) out[k] = v;
        continue;
      }
      if (k === "properties" && v && typeof v === "object") {
        out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, compactJsonSchema(pv)]));
      } else if (k === "items" && v && typeof v === "object") {
        out.items = compactJsonSchema(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  function selectTelegramTools(text = "", hasImage = false) {
    const norm = String(text || "").toLowerCase();
    if (!hasImage && /(xoá|xóa|delete)/i.test(norm) && !/(tài khoản|tk|thẻ|card)/i.test(norm)) {
      const delSet = new Set(["get_finance_transactions", "delete_finance_transaction"]);
      return BRIDGE_TOOLS
        .filter((t) => delSet.has(t.name))
        .map((t) => ({
          type: "function",
          function: {
            name: t.name,
            description: String(t.description || "").slice(0, 95),
            parameters: compactJsonSchema(t.inputSchema),
          },
        }));
    }
    const selected = new Set([
      "get_finance_context",
      "get_finance_snapshot",
      "get_finance_transactions",
      "submit_finance_transaction",
      "update_finance_transaction",
      "delete_finance_transaction",
      "sync_person_sheet",
      "save_learned_alias",
    ]);
    if (hasImage || /\n/.test(text || "") || /(batch|nhiều|danh sách|hàng loạt)/i.test(norm)) {
      selected.add("submit_finance_transactions_batch");
    }
    if (/(tạo|thêm|mở|xoá|xóa)\s+(tài khoản|tk|thẻ|card|người|person|shop|category)/i.test(norm)) {
      selected.add("create_finance_account");
      selected.add("delete_finance_account");
      selected.add("create_finance_person");
      selected.add("create_finance_shop");
    }
    return BRIDGE_TOOLS
      .filter((t) => selected.has(t.name))
      .map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: String(t.description || "").slice(0, 95),
          parameters: compactJsonSchema(t.inputSchema),
        },
      }));
  }
  return selectTelegramTools;
}
