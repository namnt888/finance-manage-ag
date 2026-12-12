/**
 * Purpose: Verify Milestone 3D Part 1 — Discord #submit-txn ingest endpoint, sendChannelMessage message_reference forwarding, and Samsung webhook Discord mirroring.
 * Owns: Unit coverage for bridges/cloudflare-worker/src/discord/ingest.mjs, client.mjs, and http/routes/samsung_webhook.mjs.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createDiscordIngestHandler } from "../src/discord/ingest.mjs";
import { createDiscordClient } from "../src/discord/client.mjs";
import { createSamsungWebhook } from "../src/http/routes/samsung_webhook.mjs";

const BRIDGE_TOKEN = "test-bridge-token-m3d";
const SIGNING_KEY = "s".repeat(48);
const CORS = { "Access-Control-Allow-Origin": "*" };

const SAMPLE_ACCOUNTS = [
  { id: "acc-vib-max", name: "Vib Max", type: "credit_card" },
  { id: "acc-vcb-digi", name: "Vcb Digi", type: "bank" },
];
const SAMPLE_CATEGORIES = [
  { name: "Online Shopping", type: "expense" },
  { name: "Food & Dining", type: "expense" },
];
const SAMPLE_PEOPLE = [
  { id: "p-lam", name: "Lam", sheet_url: "https://docs.google.com/spreadsheets/d/lam" },
];

function makeReads() {
  return {
    listActiveAccounts: async () => SAMPLE_ACCOUNTS,
    listCategories: async () => SAMPLE_CATEGORIES,
    listActivePeople: async () => SAMPLE_PEOPLE,
    getAgentCatalog: async () => ({ accounts: SAMPLE_ACCOUNTS, categories: SAMPLE_CATEGORIES, people: SAMPLE_PEOPLE }),
    getImageReceipt: async () => null,
    resolveAccountNumbers: async () => [],
  };
}

function makeApprovals() {
  const issued = [];
  return {
    issued,
    issue: async (_env, sessionKey, action) => {
      const rec = { ...action, id: `appr-${issued.length + 1}`, chat: sessionKey };
      issued.push({ sessionKey, action, rec });
      return rec;
    },
  };
}

function makeConfig(overrides = {}) {
  return {
    bridgeToken: () => BRIDGE_TOKEN,
    samsungSigningKey: () => SIGNING_KEY,
    discordBotToken: () => "bot-token-test",
    discordChannelTxnId: () => "1491234567890",
    discordSamsungMirror: () => true,
    sensitiveValues: () => [BRIDGE_TOKEN, "bot-token-test"],
    ...overrides,
  };
}

test("POST /api/discord/ingest-message rejects missing or wrong X-Bridge-Token with 401", async () => {
  const handler = createDiscordIngestHandler({
    config: makeConfig(),
    reads: makeReads(),
    approvals: makeApprovals(),
    discordClient: { sendChannelMessage: async () => ({ id: "m1" }) },
  });

  const noHeaderReq = new Request("https://bridge.test/api/discord/ingest-message", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: "hi" }),
  });
  const res1 = await handler(noHeaderReq, {}, new URL(noHeaderReq.url), CORS);
  assert.equal(res1.status, 401);

  const wrongHeaderReq = new Request("https://bridge.test/api/discord/ingest-message", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Bridge-Token": "wrong" },
    body: JSON.stringify({ content: "hi" }),
  });
  const res2 = await handler(wrongHeaderReq, {}, new URL(wrongHeaderReq.url), CORS);
  assert.equal(res2.status, 401);
});

test("ingest-message with image + 'Txn thẻ Max cho Lâm, back 8%' posts multi-txn Draft Embed with message_reference, buttons and select menus", async () => {
  const sentMessages = [];
  const savedSessions = [];
  const approvals = makeApprovals();
  const fakeImageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

  const handler = createDiscordIngestHandler({
    config: makeConfig(),
    reads: makeReads(),
    approvals,
    sessions: {
      loadTgSession: async () => ({ history: [] }),
      saveTgSession: async (_env, key, _history, pending) => {
        savedSessions.push({ key, pending });
      },
    },
    parseImageDraft: async () => ({
      kind: "transaction",
      type: "expense",
      transactions: [
        { amount: 250000, notes: "Shopee Don 1", shop_source: "Shopee", category_name: "Online Shopping" },
        { amount: 150000, notes: "Shopee Don 2", shop_source: "Shopee", category_name: "Online Shopping" },
      ],
      _vision: { provider: "gemini", model: "gemini-2.5-flash", latencyMs: 420 },
    }),
    discordClient: {
      sendChannelMessage: async (_env, channelId, payload) => {
        sentMessages.push({ channelId, payload });
        return { id: "bot-msg-999" };
      },
    },
    fetch: async () => new Response(fakeImageBytes, { status: 200, headers: { "content-type": "image/jpeg" } }),
  });

  const req = new Request("https://bridge.test/api/discord/ingest-message", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
    body: JSON.stringify({
      channel_id: "1491234567890",
      message_id: "user-msg-777",
      author_id: "user-42",
      content: "Txn thẻ Max cho Lâm, back 8%",
      attachment_url: "https://cdn.discordapp.com/attachments/1/2/bill.jpg",
      attachment_content_type: "image/jpeg",
    }),
  });

  const res = await handler(req, {}, new URL(req.url), CORS);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, "posted");
  assert.equal(json.message_id, "bot-msg-999");

  assert.equal(sentMessages.length, 1);
  const posted = sentMessages[0];
  assert.equal(posted.channelId, "1491234567890");
  assert.deepEqual(posted.payload.message_reference, { message_id: "user-msg-777" });

  // Verify approval session key matches interactions.mjs resolveSessionKey
  assert.equal(approvals.issued.length, 1);
  assert.equal(approvals.issued[0].sessionKey, "discord:1491234567890:user-42");
  assert.equal(savedSessions.length, 1);
  assert.equal(savedSessions[0].key, "discord:1491234567890:user-42");

  // Verify batch items resolved Vib Max, Lam, Back 8%
  const batchTxns = approvals.issued[0].action.args.transactions;
  assert.equal(batchTxns.length, 2);
  for (const txn of batchTxns) {
    assert.equal(txn.account_name, "Vib Max");
    assert.equal(txn.person_name, "Lam");
    assert.equal(txn.cashback_share_percent, 8);
  }

  // Verify Embed content: thumbnail, Prompt, Vib Max, Lam, Back 8%
  const embed = posted.payload.embeds[0];
  assert.equal(embed.thumbnail?.url, "https://cdn.discordapp.com/attachments/1/2/bill.jpg");
  assert.match(embed.description, /💬 Prompt: Txn thẻ Max cho Lâm, back 8%/);

  // Verify interactive components: confirm/cancel/edit buttons + Account & Category select menus
  const rows = posted.payload.components;
  assert.equal(rows.length, 3);
  const buttonIds = rows[0].components.map((c) => c.custom_id);
  assert.ok(buttonIds.includes("discord_batch_ok:appr-1"));
  assert.ok(buttonIds.includes("discord_batch_cancel:appr-1"));
  assert.ok(buttonIds.includes("discord_batch_edit:appr-1"));
  assert.equal(rows[1].components[0].custom_id, "discord_batch_acc:appr-1");
  assert.equal(rows[2].components[0].custom_id, "discord_batch_cat:appr-1");
});

test("ingest-message dry_run returns embed/components without posting or issuing approval", async () => {
  const approvals = makeApprovals();
  let sendCalls = 0;

  const handler = createDiscordIngestHandler({
    config: makeConfig(),
    reads: makeReads(),
    approvals,
    parseImageDraft: async () => ({
      kind: "transaction",
      type: "expense",
      amount: 120000,
      account_name: "Vib Max",
      notes: "Cafe sang",
      category_name: "Food & Dining",
    }),
    discordClient: {
      sendChannelMessage: async () => {
        sendCalls += 1;
        return { id: "should-not-send" };
      },
    },
  });

  const req = new Request("https://bridge.test/api/discord/ingest-message", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
    body: JSON.stringify({
      dry_run: true,
      content: "Cafe",
      image_base64: "data:image/jpeg;base64,/9j/2Q==",
      image_mime: "image/jpeg",
    }),
  });

  const res = await handler(req, {}, new URL(req.url), CORS);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, "dry_run");
  assert.equal(json.dry_run, true);
  assert.equal(sendCalls, 0);
  assert.equal(approvals.issued.length, 0);
  assert.equal(json.payload.embeds.length, 1);
  assert.ok(json.payload.components.length >= 1);

  // Also test dry_run smoke check without image
  const smokeReq = new Request("https://bridge.test/api/discord/ingest-message", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
    body: JSON.stringify({ dry_run: true }),
  });
  const smokeRes = await handler(smokeReq, {}, new URL(smokeReq.url), CORS);
  assert.equal(smokeRes.status, 200);
  assert.equal((await smokeRes.json()).dry_run, true);
});

test("createDiscordClient.sendChannelMessage forwards message_reference and stays backwards-compatible", async () => {
  const requests = [];
  const client = createDiscordClient({
    config: makeConfig(),
    fetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: "msg-1" }), { status: 200 });
    },
  });

  await client.sendChannelMessage({}, "ch-1", {
    embeds: [{ title: "Draft" }],
    message_reference: { message_id: "orig-123" },
  });
  assert.deepEqual(requests[0].body.message_reference, { message_id: "orig-123" });

  await client.sendChannelMessage({}, "ch-1", {
    embeds: [{ title: "Plain" }],
    message_reference: undefined,
  });
  assert.equal("message_reference" in requests[1].body, false);
});

test("POST /webhook/samsung mirrors Draft Card to Discord #submit-txn (target=discord, push_telegram non-blocking, and normal preview)", async () => {
  const sentMessages = [];
  const approvals = makeApprovals();
  let parseCalls = 0;

  const ingestHandler = createDiscordIngestHandler({
    config: makeConfig(),
    reads: makeReads(),
    approvals,
    parseImageDraft: async () => ({
      kind: "transaction",
      type: "expense",
      amount: 99000,
      account_name: "Vib Max",
      notes: "Grab Food",
      category_name: "Food & Dining",
    }),
    discordClient: {
      sendChannelMessage: async (_env, channelId, payload) => {
        sentMessages.push({ channelId, payload });
        return { id: `disc-${sentMessages.length}` };
      },
    },
  });

  const webhook = createSamsungWebhook({
    LEDGER: {
      prepareBoundSubmit: async (_env, parsed) => ({
        preview: { transaction: parsed },
        plan: { result: { type: "expense", amount: parsed.amount, final_price: parsed.amount } },
      }),
      submitBound: async () => ({ ok: true }),
    },
    parseWithMistral: async () => {
      parseCalls += 1;
      return {
        kind: "transaction",
        type: "expense",
        amount: 210000,
        account_name: "Vib Max",
        notes: "Highlands",
        category_name: "Food & Dining",
      };
    },
    config: makeConfig(),
    pushTelegramImage: async () => ({ status: "sent", message_id: 555 }),
    pushDiscordDraft: ingestHandler.ingestMessage,
    reads: makeReads(),
  });

  // 1. target: "discord"
  const req1 = new Request("https://bridge.test/webhook/samsung", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
    body: JSON.stringify({
      target: "discord",
      text: "Grab",
      image_base64: "data:image/jpeg;base64,/9j/2Q==",
    }),
  });
  const res1 = await webhook(req1, {}, new URL(req1.url), CORS);
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.status, "posted");
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].channelId, "1491234567890");

  // 2. Normal preview path mirrors without re-calling Vision
  const req2 = new Request("https://bridge.test/webhook/samsung", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
    body: JSON.stringify({ text: "Highlands 210k" }),
  });
  const res2 = await webhook(req2, {}, new URL(req2.url), CORS);
  assert.equal(res2.status, 200);
  const body2 = await res2.json();
  assert.equal(body2.status, "ok");
  assert.equal(parseCalls, 1);
  assert.equal(body2.discord_mirror?.status, "posted");
  assert.equal(sentMessages.length, 2);

  // 3. push_telegram: true stays non-blocking even if Discord mirror throws
  const failingWebhook = createSamsungWebhook({
    LEDGER: { prepareBoundSubmit: async () => ({}), submitBound: async () => ({}) },
    parseWithMistral: async () => ({}),
    config: makeConfig(),
    pushTelegramImage: async () => ({ status: "sent", message_id: 888 }),
    pushDiscordDraft: async () => {
      throw new Error("Discord 503 temporary outage");
    },
    reads: makeReads(),
  });
  const req3 = new Request("https://bridge.test/webhook/samsung", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
    body: JSON.stringify({ push_telegram: true, image_base64: "data:image/jpeg;base64,/9j/2Q==" }),
  });
  const res3 = await failingWebhook(req3, {}, new URL(req3.url), CORS);
  assert.equal(res3.status, 200);
  const body3 = await res3.json();
  assert.equal(body3.status, "sent");
  assert.equal(body3.message_id, 888);
  assert.equal(body3.discord_mirror?.status, "error");
});
