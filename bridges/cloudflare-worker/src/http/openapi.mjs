/**
 * Purpose: Render the stable public OpenAPI document.
 * Owns: OpenAPI response metadata, paths and schemas.
 * Dependencies: Request origin only.
 * Invariants: No database, network or authentication side effects.
 */
export function renderOpenApiSpec(origin) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Finance OS — Mistral & Agent Bridge API",
      version: "1.0.0",
      description: "Zero-VPS API for Mistral Agents to query live balances, transactions, cashback and debts, and submit transactions with automatic Yield-Pocket routing and Google Sheet sync.",
    },
    servers: [{ url: origin }],
    paths: {
      "/api/snapshot": {
        get: {
          operationId: "getFinanceSnapshot",
          summary: "Get live balances, credit card cashback caps, and person cycle debts",
          responses: { "200": { description: "Live JSON snapshot" } },
        },
      },
      "/api/transactions": {
        get: {
          operationId: "getFinanceTransactions",
          summary: "Read a compact filtered transaction history for reconciliation",
          parameters: [
            { name: "account_name", in: "query", schema: { type: "string" } },
            { name: "account_id", in: "query", schema: { type: "string" } },
            { name: "exact_match", in: "query", schema: { type: "boolean", default: false } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "order", in: "query", schema: { type: "string", enum: ["asc", "desc"], default: "desc" } },
            { name: "person_name", in: "query", schema: { type: "string" } },
            { name: "from_date", in: "query", schema: { type: "string", format: "date" } },
            { name: "to_date", in: "query", schema: { type: "string", format: "date" } },
            { name: "cycle_tag", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 20, minimum: 1, maximum: 50 } },
          ],
          responses: { "200": { description: "Compact live transaction history" } },
        },
      },
      "/api/submit-txn": {
        post: {
          operationId: "submitFinanceTransaction",
          summary: "Submit a transaction to Live DB (automatically routes Yield Pockets like Vpbank Premier to parent VPBank and syncs Google Sheets)",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["amount", "type", "account_name"],
                  properties: {
                    confirm: { type: "boolean", default: false, description: "Only true commits; otherwise returns a read-only preview." },
                    amount: { type: "number", description: "Positive amount in VND" },
                    type: { type: "string", enum: ["expense", "income", "transfer"] },
                    account_name: { type: "string", description: "Account, Card, or Yield Pocket name (e.g. Vpbank Premier, Shinhan Supreme)" },
                    person_name: { type: "string", description: "Person name for debt/repayment (e.g. Tuấn, Mom, Thái)" },
                    notes: { type: "string", description: "Transaction note" },
                    subtype: { type: "string", description: "lent or repayment" },
                    shop_source: { type: "string", description: "Shop or bank name" },
                    cashback_share_percent: { type: "number", default: 0 },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "Confirmation preview, or inserted transaction and Google Sheet sync status" } },
        },
      },
    },
  };
}
