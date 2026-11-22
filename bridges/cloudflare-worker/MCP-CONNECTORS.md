# Finance MCP Connectors for Gemini

## Recommended

Add these as two separate Gemini apps:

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

## Gemini prompt behavior

For a balance/debt/autopay request, use the Read connector:

```json
{
  "operations": [
    {"name": "get_finance_context", "arguments": {}},
    {"name": "get_card_autopay_cycles", "arguments": {"cycle_month": "2026-11", "cluster_filter": "VIB"}}
  ]
}
```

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

After user approval, repeat with `confirm=true`.

## Legacy endpoint

`https://finance-manage-ag-bridge.namnt05.workers.dev/mcp` remains compatible and exposes all 45 tools. Use it for existing ChatGPT/Claude automation, not as the recommended Gemini connector.

## OAuth

Both split endpoints reuse the same authorization and refresh-token flow:

- Access token: 30 days
- Refresh token: 180 days
- Authorize once, then let Gemini refresh automatically
