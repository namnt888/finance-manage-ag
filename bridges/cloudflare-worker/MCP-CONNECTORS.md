# Finance MCP Connectors for Gemini

## Recommended for testing first

0. **Finance Simulator**
   - URL: `https://finance-manage-ag-bridge.namnt05.workers.dev/mcp/simulate`
   - One permission action: `finance_simulate`
   - `readOnlyHint=true`; never touches Turso, D1, GAS, or any account/transaction.
   - Use `scenario="all"` to verify Gemini permission/UI before enabling the production write app.

## Production

Add these as separate Gemini apps after Simulator passes:

1. **Finance Read**
   - URL: `https://finance-manage-ag-bridge.namnt05.workers.dev/mcp/read`
   - One permission action: `finance_read`
   - Safe to allow broadly; it cannot execute write/sync tools.
   - Use `operations[]` to batch up to 12 read operations in one action.

2. **Finance Write**
   - URL: `https://finance-manage-ag-bridge.namnt05.workers.dev/mcp/write`
   - One permission action: `finance_write`
   - Keep Gemini confirmation enabled.
   - Omitting `confirm` always forces preview; only execute after explicit approval.
   - Google may still require explicit per-call confirmation for destructive actions. This is platform behavior and should remain enabled.

## Gemini prompt behavior

For a balance/debt/autopay request, use the Read connector:

```json
{
  "operations": [
    {"name": "get_finance_context", "arguments": {}},
    {"name": "get_card_autopay_cycles", "arguments": {"from_due_date": "2026-11-23", "cluster_filter": "VIB"}}
  ]
}
```

`/autopay` and `/batch <card>` use the same upcoming `from_due_date` resolver. For writes, `upsert_card_autopay_batch` also accepts `account_name` + `due_date` + `statement_amount` as a preview-friendly single-card shorthand.

For a transaction, use the Write connector:

```json
{
  "operation": "submit_finance_transaction",
  "arguments": {
    "amount": 100000,
    "type": "expense",
    "account_name": "<account from context>",
    "category_name": "<valid category>"
  },
  "confirm": false
}
```

After user approval, repeat with `confirm=true`. A missing/false confirm always remains a side-effect-free preview for submit and batch writes.

On retries, reuse the same `idempotency_key`. A fingerprint match returns the original transaction UUID with `warning_code: DUPLICATE_TRANSACTION_SKIPPED` and does not insert another row. `allow_duplicate=true` is an explicit exception and must not be used without approval.

### Reconciliation seal

Use `finance_write` with operation `seal_account_reconciliation` after the user confirms the real balance:

```json
{
  "operation": "seal_account_reconciliation",
  "arguments": {
    "account_name": "Vib Max",
    "verified_available_balance": 224248848,
    "verified_utilized_debt": 175751152,
    "as_of_at": "2026-11-23T09:00:00+07:00",
    "reconciled_by": "gemini-mcp",
    "lock_existing_txns": true,
    "notes": "Matched VIB family app balance"
  },
  "confirm": false
}
```

The preview must match Live DB before `confirm=true`. Locked transactions reject normal update/delete with `LOCKED_RECONCILED_TXN`; override requires explicit `override_lock=true`.

## Legacy endpoint

`https://finance-manage-ag-bridge.namnt05.workers.dev/mcp` remains compatible and exposes all 47 tools. Use it for existing ChatGPT/Claude automation, not as the recommended Gemini connector.

## OAuth

Both split endpoints reuse the same authorization and refresh-token flow:

- Access token: 30 days
- Refresh token: 180 days
- Authorize once, then let Gemini refresh automatically
