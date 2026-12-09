# Hermes-side plugins (Finance OS)

Hermes runs the chat surface (Telegram) and answers balance questions through the
`finance-fastpath` plugin. This directory versions the plugins so a reinstall or a
second Mac can reproduce the setup.

## finance-image-txn — bank screenshot → reviewed draft → ledger write

`__init__.py` (hook `post_gateway_admission`) does:

1. Takes the photo the Telegram adapter already downloaded (`media_urls` on the hook payload;
   added in `gateway/run_inbound_consumer.py`).
2. POSTs `image_base64` to the Bridge `/webhook/samsung` preview endpoint. The Worker's Vision
   Router reads the screenshot, guesses bank/account, direction (expense/income/transfer) and
   amount, and returns a signed `confirmation_token` + frozen `parsed` plan.
3. Replies with a plain-text preview. Nothing is written yet.
4. Replying `ok` / `xác nhận` / `ghi` confirms with `{confirm:true, confirmation_token, parsed}`
   and prints the real UUID. `hủy` drops the draft. The signature expires after 5 minutes.

### Install

```bash
cp -R bridges/hermes/plugins/finance-image-txn ~/.hermes/plugins/
hermes plugins enable finance-image-txn
# core patch touches gateway/run_inbound_consumer.py, so restart once:
hermes gateway restart
```

### Worker requirement

`/webhook/samsung` returns `503 DRAFT_SIGNING_UNAVAILABLE` until the Worker has a signing key:

```bash
cd bridges/cloudflare-worker
openssl rand -hex 32                     # copy the value
npx wrangler secret put SAMSUNG_DRAFT_SIGNING_KEY
```

The key must be ≥ 32 chars and must not equal `BRIDGE_API_TOKEN` (the Worker rejects that on
purpose). No deploy is needed — secrets apply immediately.

### Fallback

If the Bridge cannot preview (missing key, vision outage), the plugin returns nothing and the
message falls through to the normal Hermes turn, which can still parse the image and use the
`finance_write` MCP tools under the `samsung-image-to-txn` skill.
