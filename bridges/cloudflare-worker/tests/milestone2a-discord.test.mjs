import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { hexToBytes, verifyDiscordRequest, verifyDiscordSignature } from "../src/discord/verify.mjs";
import {
  DISCORD_BUTTON_STYLES,
  DISCORD_COLORS,
  DISCORD_SLASH_COMMANDS,
  buildApprovalButtons,
  buildBalanceEmbed,
  buildBatchDraftEmbed,
  buildBatchReceiptEmbed,
  buildDebtsEmbed,
  buildDraftAccountSelect,
  buildLocalTaskWebhookPayload,
  buildProgressBar,
  buildRefreshButton,
  buildTxnDraftEmbed,
  buildTxnReceiptEmbed,
  buildUndoButton,
  createDiscordClient,
  fmtVnd,
} from "../src/discord/client.mjs";
import { createTelegramReads } from "../src/finance/telegram_reads.mjs";
import { formatShopWithIcon } from "../src/discord/embeds.mjs";
import { fuzzyMatchAccount, parseBackInput, parseModalPersonAndBack, parsePersonCbInput } from "../src/discord/modal.mjs";
import {
  DISCORD_INTERACTION_TYPE,
  DISCORD_MESSAGE_FLAGS,
  DISCORD_RESPONSE_TYPE,
  createDiscordInteractions,
  parsePromptHints,
  resolveCategoryName,
  resolveShopSource,
  stripPromptDirectives,
} from "../src/discord/interactions.mjs";
import { normalizeParsedDraft } from "../src/samsung/parser.mjs";

function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function createEd25519Fixture() {
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rawPub = await crypto.subtle.exportKey("raw", keyPair.publicKey);
  const publicKeyHex = bytesToHex(rawPub);
  async function sign(timestamp, body) {
    const payload = new TextEncoder().encode(`${timestamp}${body}`);
    const sig = await crypto.subtle.sign("Ed25519", keyPair.privateKey, payload);
    return bytesToHex(sig);
  }
  return { publicKeyHex, sign };
}

async function signedInteractionRequest(fixture, payload, timestamp = "1733971200") {
  const body = JSON.stringify(payload);
  const signature = await fixture.sign(timestamp, body);
  return new Request("https://bridge.example/discord/interactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Signature-Ed25519": signature,
      "X-Signature-Timestamp": timestamp,
    },
    body,
  });
}

describe("Milestone 2A — Discord Ed25519 verification", () => {
  test("verifies valid Ed25519 signature and rejects tampered body, wrong key, or bad hex", async () => {
    const fixture = await createEd25519Fixture();
    const otherFixture = await createEd25519Fixture();
    const timestamp = "1733971200";
    const rawBody = JSON.stringify({ type: 1 });
    const signatureHex = await fixture.sign(timestamp, rawBody);

    assert.equal(
      await verifyDiscordSignature({
        publicKeyHex: fixture.publicKeyHex,
        signatureHex,
        timestamp,
        rawBody,
      }),
      true,
    );

    // Tampered body fails
    assert.equal(
      await verifyDiscordSignature({
        publicKeyHex: fixture.publicKeyHex,
        signatureHex,
        timestamp,
        rawBody: JSON.stringify({ type: 2 }),
      }),
      false,
    );

    // Wrong public key fails
    assert.equal(
      await verifyDiscordSignature({
        publicKeyHex: otherFixture.publicKeyHex,
        signatureHex,
        timestamp,
        rawBody,
      }),
      false,
    );

    // Invalid hex / lengths fail cleanly
    assert.equal(hexToBytes("zzzz"), null);
    assert.equal(hexToBytes("abc"), null);
    assert.equal(
      await verifyDiscordSignature({
        publicKeyHex: "deadbeef",
        signatureHex,
        timestamp,
        rawBody,
      }),
      false,
    );
  });

  test("verifyDiscordRequest reads headers and validates body", async () => {
    const fixture = await createEd25519Fixture();
    const req = await signedInteractionRequest(fixture, { type: 1 });
    const res = await verifyDiscordRequest(req, fixture.publicKeyHex);
    assert.equal(res.valid, true);
    assert.equal(res.rawBody, '{"type":1}');
  });
});

describe("Milestone 2A — Discord Embed, VND & Webhook builders", () => {
  test("fmtVnd formats Vietnamese currency with dot separators", () => {
    assert.equal(fmtVnd(1234567), "1.234.567 ₫");
    assert.equal(fmtVnd(-45000), "-45.000 ₫");
    assert.equal(fmtVnd(0), "0 ₫");
  });

  test("buildBalanceEmbed separates Bank/Yield and Credit Cards cleanly", () => {
    const embed = buildBalanceEmbed(
      [
        {
          account_name: "Vcb Digi",
          type: "bank",
          own_balance: 5000000,
          yield_balance: 2000000,
          available_balance: 7000000,
        },
        {
          account_name: "Vib Max",
          type: "credit_card",
          available_balance: 224248848,
          utilized_debt: 175751152,
          effective_credit_limit: 400000000,
          remaining_cb_cap: 350000,
        },
      ],
      { query: "all", elapsedMs: 42 },
    );

    assert.equal(embed.color, DISCORD_COLORS.info);
    assert.equal(embed.fields.length, 2);
    assert.match(embed.fields[0].name, /ngân hàng/i);
    assert.match(embed.fields[0].value, /5\.000\.000 ₫/);
    assert.match(embed.fields[0].value, /2\.000\.000 ₫/);
    assert.match(embed.fields[0].value, /7\.000\.000 ₫/);
    assert.match(embed.fields[1].name, /Thẻ tín dụng/i);
    assert.match(embed.fields[1].value, /224\.248\.848 ₫/);
    assert.match(embed.fields[1].value, /175\.751\.152 ₫/);
    assert.match(embed.fields[1].value, /350\.000 ₫/);
    assert.match(embed.footer.text, /42ms/);
  });

  test("buildDebtsEmbed includes Gốc, CB Share, Final, Đã trả, Còn lại", () => {
    const embed = buildDebtsEmbed(
      [
        {
          person_name: "Nam",
          debt_cycle_tag: "2026-12",
          total_original: 1000000,
          total_cashback: 50000,
          total_final_price: 950000,
          total_repaid: 400000,
          net_debt: 550000,
        },
      ],
      { person: "Nam", elapsedMs: 18 },
    );
    assert.equal(embed.fields.length, 1);
    assert.match(embed.fields[0].value, /1\.000\.000 ₫/);
    assert.match(embed.fields[0].value, /50\.000 ₫/);
    assert.match(embed.fields[0].value, /950\.000 ₫/);
    assert.match(embed.fields[0].value, /400\.000 ₫/);
    assert.match(embed.fields[0].value, /550\.000 ₫/);
  });

  test("buildLocalTaskWebhookPayload builds valid Discord webhook embed payload", () => {
    const payload = buildLocalTaskWebhookPayload({
      agent: "Hermes",
      title: "Auto-Pay Sync",
      status: "success",
      summary: "Đã đồng bộ 3 thẻ VIB",
      commit: "feat/discord@abc1234",
      uuid: "11111111-2222-3333-4444-555555555555",
      durationMs: 2340,
    });
    assert.equal(payload.username, "Finance OS Local Notifier");
    assert.equal(payload.embeds.length, 1);
    assert.equal(payload.embeds[0].color, DISCORD_COLORS.success);
    assert.match(payload.embeds[0].title, /\[Hermes\] Auto-Pay Sync/);
    assert.equal(payload.embeds[0].fields.some((f) => f.value.includes("2.3s")), true);
    assert.equal(payload.embeds[0].fields.some((f) => f.value.includes("11111111-2222-3333-4444-555555555555")), true);
  });

  test("buildApprovalButtons & buildTxnDraftEmbed / buildTxnReceiptEmbed", () => {
    const rows = buildApprovalButtons("appr-123");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, 1);
    assert.equal(rows[0].components.length, 2);
    assert.equal(rows[0].components[0].custom_id, "discord_draft_ok:appr-123");
    assert.equal(rows[0].components[0].style, DISCORD_BUTTON_STYLES.success);
    assert.equal(rows[0].components[1].custom_id, "discord_draft_cancel:appr-123");

    const draftEmbed = buildTxnDraftEmbed({
      draft: { amount: 45000, type: "expense", account_name: "Vcb Digi", notes: "Ăn trưa" },
      approvalId: "appr-123",
    });
    assert.match(draftEmbed.title, /Xem trước giao dịch/);
    assert.match(draftEmbed.fields[0].value, /45\.000 ₫/);

    const receipt = buildTxnReceiptEmbed({
      id: "uuid-live-1",
      amount: 45000,
      type: "expense",
      executed_account: "Vcb Digi",
      updated_account: { account_name: "Vcb Digi", type: "bank", own_balance: 1000000, available_balance: 1000000 },
    });
    assert.match(receipt.fields[0].value, /uuid-live-1/);
    assert.match(receipt.fields[4].value, /1\.000\.000 ₫/);
  });

  test("createDiscordClient calls REST endpoints and redacts secrets on error", async () => {
    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push({ url, init });
      if (url.includes("/fail")) {
        return new Response(JSON.stringify({ message: "bad token SUPER_SECRET_TOKEN" }), { status: 401 });
      }
      return new Response(JSON.stringify({ id: "msg-1" }), { status: 200 });
    };
    const client = createDiscordClient({
      fetch: fakeFetch,
      config: {
        discordBotToken: () => "SUPER_SECRET_TOKEN",
        discordApplicationId: () => "app-1",
        discordGuildId: () => "guild-1",
        sensitiveValues: () => ["SUPER_SECRET_TOKEN"],
      },
    });

    await client.sendChannelMessage({}, "chan-1", { content: "hello" });
    assert.equal(calls[0].url, "https://discord.com/api/v10/channels/chan-1/messages");
    assert.equal(calls[0].init.headers.Authorization, "Bot SUPER_SECRET_TOKEN");

    await client.sendWebhookMessage("https://discord.com/api/webhooks/123456/abcdef_token", { content: "done" }, { wait: true });
    assert.equal(calls[1].url, "https://discord.com/api/webhooks/123456/abcdef_token?wait=true");

    await client.registerGuildCommands({}, { commands: DISCORD_SLASH_COMMANDS });
    assert.equal(calls[2].url, "https://discord.com/api/v10/applications/app-1/guilds/guild-1/commands");
    assert.equal(calls[2].init.method, "PUT");

    await assert.rejects(
      () => client.sendWebhookMessage("https://evil.example/not-discord", { content: "x" }),
      /Invalid Discord webhook URL/,
    );

    const errClient = createDiscordClient({
      fetch: fakeFetch,
      apiBase: "https://discord.com/api/v10/fail",
      config: {
        discordBotToken: () => "SUPER_SECRET_TOKEN",
        sensitiveValues: () => ["SUPER_SECRET_TOKEN"],
      },
    });
    await assert.rejects(
      () => errClient.sendChannelMessage({}, "chan-1", "hi"),
      (err) => !String(err.publicMessage || "").includes("SUPER_SECRET_TOKEN"),
    );
  });
});

describe("Milestone 2A — Discord Interactions HTTP handler", () => {
  test("handles PING (type 1 -> {type:1}), rejects GET (405) and invalid signature (401)", async () => {
    const fixture = await createEd25519Fixture();
    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
    });

    // GET -> 405
    const getRes = await handler(new Request("https://bridge.example/discord/interactions", { method: "GET" }), {});
    assert.equal(getRes.status, 405);

    // Invalid signature -> 401
    const badReq = new Request("https://bridge.example/discord/interactions", {
      method: "POST",
      headers: { "X-Signature-Ed25519": "00".repeat(64), "X-Signature-Timestamp": "1733971200" },
      body: JSON.stringify({ type: 1 }),
    });
    const badRes = await handler(badReq, {});
    assert.equal(badRes.status, 401);

    // Valid PING -> { type: 1 }
    const pingReq = await signedInteractionRequest(fixture, { type: DISCORD_INTERACTION_TYPE.PING });
    const pingRes = await handler(pingReq, {});
    assert.equal(pingRes.status, 200);
    assert.deepEqual(await pingRes.json(), { type: DISCORD_RESPONSE_TYPE.PONG });
  });

  test("routes /balance, /debts, /autopay slash commands to existing read/autopay services", async () => {
    const fixture = await createEd25519Fixture();
    const reads = {
      listActiveAccounts: async () => [
        { id: "a1", name: "Vib Max", type: "credit_card" },
        { id: "a2", name: "Vcb Digi", type: "bank" },
      ],
      getBalances: async (_env, names) =>
        names.map((name) => ({
          account_name: name,
          type: name === "Vib Max" ? "credit_card" : "bank",
          own_balance: 5000000,
          available_balance: name === "Vib Max" ? 220000000 : 5000000,
          utilized_debt: name === "Vib Max" ? 180000000 : null,
          effective_credit_limit: name === "Vib Max" ? 400000000 : null,
          remaining_cb_cap: name === "Vib Max" ? 300000 : null,
        })),
      getOpenDebts: async (_env, person) => [
        {
          person_name: person || "An",
          debt_cycle_tag: "2026-12",
          total_original: 500000,
          total_cashback: 25000,
          total_final_price: 475000,
          total_repaid: 0,
          net_debt: 475000,
        },
      ],
    };
    const autopay = {
      formatAutopayOverviewCard: async (_env, cycleMonth, opts) => ({
        text: `Auto-Pay ${cycleMonth || "current"} (${opts.clusterFilter || "all"})`,
      }),
    };
    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      autopay,
      getVnDateParts: () => ({ isoDate: "2026-12-12" }),
    });

    // /balance account:VIB
    const balReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      data: { name: "balance", options: [{ name: "account", value: "VIB" }] },
    });
    const balJson = await (await handler(balReq, {})).json();
    assert.equal(balJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.match(balJson.data.embeds[0].fields[0].value, /Vib Max/);

    // /debts person:An
    const debtReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      data: { name: "debts", options: [{ name: "person", value: "An" }] },
    });
    const debtJson = await (await handler(debtReq, {})).json();
    assert.equal(debtJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.match(debtJson.data.embeds[0].fields[0].name, /An \(2026-12\)/);

    // /autopay cycle:2026-12 cluster:VIB
    const apReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      data: {
        name: "autopay",
        options: [
          { name: "cycle", value: "2026-12" },
          { name: "cluster", value: "VIB" },
        ],
      },
    });
    const apJson = await (await handler(apReq, {})).json();
    assert.equal(apJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.match(apJson.data.embeds[0].description, /Auto-Pay 2026-12 \(VIB\)/);
  });

  test("/txn issues draft preview with approval buttons and button confirm/cancel mutates only via approvals", async () => {
    const fixture = await createEd25519Fixture();
    const store = new Map();
    const confirmed = [];
    const approvals = {
      issue: async (_env, sessionKey, action) => {
        const pending = { id: "appr-99", chat: sessionKey, ...action, reviewed: { transaction: action.draft } };
        return pending;
      },
      inspect: async (_env, sessionKey, id, type) => {
        const pending = store.get(sessionKey);
        if (!pending || pending.id !== id || pending.type !== type) throw new Error("Expired");
        return pending;
      },
      replace: async (_env, sessionKey) => {
        store.delete(sessionKey);
      },
      confirm: async (_env, sessionKey, pending) => {
        store.delete(sessionKey);
        confirmed.push(pending);
        return {
          id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          amount: pending.draft.amount,
          type: pending.draft.type,
          executed_account: pending.draft.account_name,
          updated_account: {
            account_name: pending.draft.account_name,
            type: "bank",
            own_balance: 955000,
            available_balance: 955000,
          },
        };
      },
    };
    const sessions = {
      loadTgSession: async () => ({ history: [] }),
      saveTgSession: async (_env, sessionKey, _history, pending) => {
        store.set(sessionKey, pending);
      },
    };
    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      approvals,
      sessions,
    });

    // 1. /txn creates draft preview (does NOT confirm/write)
    const txnReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-1",
      member: { user: { id: "u-1" } },
      data: {
        name: "txn",
        options: [
          { name: "amount", value: 45000 },
          { name: "account", value: "Vcb Digi" },
          { name: "note", value: "Ăn trưa" },
        ],
      },
    });
    const txnJson = await (await handler(txnReq, {})).json();
    assert.equal(confirmed.length, 0);
    assert.equal(txnJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.equal(txnJson.data.components[0].components[0].custom_id, "discord_draft_ok:appr-99");

    // 2. Clicking Confirm button executes approvals.confirm and updates message with UUID receipt
    const confirmReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-1",
      member: { user: { id: "u-1" } },
      data: { custom_id: "discord_draft_ok:appr-99" },
    });
    const confirmJson = await (await handler(confirmReq, {})).json();
    assert.equal(confirmed.length, 1);
    assert.equal(confirmJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.equal(confirmJson.data.components.length, 1);
    assert.equal(confirmJson.data.components[0].components[0].custom_id, "discord_undo:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    assert.equal(confirmJson.data.components[0].components[0].label, "Hoàn tác");
    assert.match(confirmJson.data.embeds[0].fields[0].value, /aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/);

    // 3. Clicking again after consumption returns ephemeral error
    const replayReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-1",
      member: { user: { id: "u-1" } },
      data: { custom_id: "discord_draft_ok:appr-99" },
    });
    const replayJson = await (await handler(replayReq, {})).json();
    assert.equal(replayJson.data.flags, DISCORD_MESSAGE_FLAGS.EPHEMERAL);

    // 4. Cancel button clears pending approval without confirming
    const txnReq2 = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-1",
      member: { user: { id: "u-1" } },
      data: {
        name: "txn",
        options: [
          { name: "amount", value: 30000 },
          { name: "account", value: "Vcb Digi" },
          { name: "note", value: "Cà phê" },
        ],
      },
    });
    await handler(txnReq2, {});
    const cancelReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-1",
      member: { user: { id: "u-1" } },
      data: { custom_id: "discord_draft_cancel:appr-99" },
    });
    const cancelJson = await (await handler(cancelReq, {})).json();
    assert.equal(confirmed.length, 1);
    assert.equal(cancelJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.match(cancelJson.data.embeds[0].title, /Đã huỷ/);
    assert.deepEqual(cancelJson.data.components, []);
  });

  test("/txn image attachment uses deferred response, parses via Vision, and issues draft approval", async () => {
    const txnCmd = DISCORD_SLASH_COMMANDS.find((c) => c.name === "txn");
    const imageOpt = txnCmd.options.find((o) => o.name === "image");
    assert.equal(imageOpt.type, 11);
    assert.equal(imageOpt.required, false);

    const fixture = await createEd25519Fixture();
    const store = new Map();
    const editedPayloads = [];
    const parsedCalls = [];
    const waitTasks = [];

    const approvals = {
      issue: async (_env, sessionKey, action) => ({
        id: "appr-img-1",
        chat: sessionKey,
        ...action,
        reviewed: { transaction: action.draft },
      }),
    };
    const sessions = {
      loadTgSession: async () => ({ history: [] }),
      saveTgSession: async (_env, sessionKey, _history, pending) => {
        store.set(sessionKey, pending);
      },
    };
    const discordClient = {
      editInteractionResponse: async (_env, appId, token, payload) => {
        editedPayloads.push({ appId, token, payload });
      },
    };
    const fakeFetch = async () => new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "Content-Type": "image/png" },
    });
    const parseImageDraft = async (_env, input) => {
      parsedCalls.push(input);
      if (input.text === "snapshot") {
        return { kind: "balance_snapshot", account_name: "Vpbank", balance_after: 15000000 };
      }
      return {
        kind: "transaction",
        type: "income",
        amount: 123456,
        account_name: "Vpbank",
        notes: "Lãi số dư sinh lời VPBank",
        category_name: "Interest & Yield",
      };
    };

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      approvals,
      sessions,
      parseImageDraft,
      discordClient,
      fetch: fakeFetch,
    });

    // 1. Deferred flow with valid PNG attachment
    const imgReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      application_id: "app-1",
      token: "tok-1",
      channel_id: "ch-txn",
      member: { user: { id: "u-1" } },
      data: {
        name: "txn",
        options: [{ name: "image", value: "att-1" }],
        resolved: {
          attachments: {
            "att-1": {
              id: "att-1",
              filename: "vpbank-interest.png",
              content_type: "image/png",
              size: 4096,
              url: "https://cdn.discordapp.com/attachments/1/2/vpbank-interest.png",
            },
          },
        },
      },
    });
    const deferredRes = await handler(imgReq, {}, { waitUntil: (p) => waitTasks.push(p) });
    assert.equal(deferredRes.status, 200);
    assert.deepEqual(await deferredRes.json(), { type: DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
    assert.equal(waitTasks.length, 1);
    await Promise.all(waitTasks);

    assert.equal(parsedCalls.length, 1);
    assert.match(parsedCalls[0].imageBase64, /^data:image\/png;base64,/);
    assert.equal(editedPayloads.length, 1);
    assert.equal(editedPayloads[0].payload.components[0].components[0].custom_id, "discord_draft_ok:appr-img-1");
    assert.match(editedPayloads[0].payload.embeds[0].fields[0].value, /123\.456 ₫/);

    // 2. Balance snapshot image returns read-only embed without issuing approval
    const snapReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-txn",
      member: { user: { id: "u-1" } },
      data: {
        name: "txn",
        options: [
          { name: "image", value: "att-2" },
          { name: "note", value: "snapshot" },
        ],
        resolved: {
          attachments: {
            "att-2": {
              id: "att-2",
              filename: "bal.jpg",
              content_type: "image/jpeg",
              url: "https://cdn.discordapp.com/attachments/1/2/bal.jpg",
            },
          },
        },
      },
    });
    const snapJson = await (await handler(snapReq, {})).json();
    assert.equal(snapJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.match(snapJson.data.embeds[0].title, /chỉ đọc/i);
    assert.equal(snapJson.data.components, undefined);

    // 3. Non-image attachment returns ephemeral error
    const badAttReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      data: {
        name: "txn",
        options: [{ name: "image", value: "att-3" }],
        resolved: {
          attachments: {
            "att-3": {
              id: "att-3",
              filename: "notes.txt",
              content_type: "text/plain",
              url: "https://cdn.discordapp.com/attachments/1/2/notes.txt",
            },
          },
        },
      },
    });
    const badAttJson = await (await handler(badAttReq, {})).json();
    assert.equal(badAttJson.data.flags, DISCORD_MESSAGE_FLAGS.EPHEMERAL);
  });

  test("/txn image resolves STK 8668668899 to VPBank bank over credit_card even when Vision puts 'eKash HD' in account_name, and never crashes with ACCOUNT_NOT_FOUND", async () => {
    const fixture = await createEd25519Fixture();
    const issuedDrafts = [];
    const liveAccounts = [
      { id: "acc-vpbank", name: "VPBank", type: "bank", account_number: "8668668899", bank_number: null },
      { id: "acc-vpb-cc", name: "VPBank Diamond World", type: "credit_card", account_number: "8668668899", bank_number: null },
      { id: "acc-ekash", name: "Vpbank eKash", type: "bank", account_number: "0000123499", bank_number: null },
      { id: "acc-vcb", name: "Vcb Digi", type: "bank", account_number: "0441000804422", bank_number: null },
    ];
    const reads = {
      listActiveAccounts: async () => liveAccounts,
      resolveAccountNumbers: async (_env, numbers) => numbers.map((number) => ({
        number,
        accounts: liveAccounts.filter((acc) => acc.account_number === number),
      })),
    };
    const approvals = {
      issue: async (_env, sessionKey, action) => {
        if (!action.awaitingAccountChoice && !liveAccounts.some((a) => a.name === action.draft.account_name)) {
          throw new Error(`ACCOUNT_NOT_FOUND: Account not found: ${action.draft.account_name}`);
        }
        if (!action.awaitingAccountChoice) issuedDrafts.push(action.draft);
        return {
          id: `appr-${issuedDrafts.length + (action.awaitingAccountChoice ? 100 : 0)}`,
          chat: sessionKey,
          ...action,
          reviewed: action.awaitingAccountChoice ? undefined : { transaction: action.draft },
        };
      },
    };
    const fakeFetch = async () => new Response(new Uint8Array([255, 216, 255, 224]), {
      status: 200,
      headers: { "Content-Type": "image/jpeg" },
    });

    let mode = "stk";
    const parseImageDraft = async () => {
      if (mode === "stk") {
        const res = {
          kind: "transaction",
          type: "income",
          amount: 29271,
          account_name: "eKash HD",
          account_number: "8668668899",
          notes: "eKash HD WHCVPB079096027558KW60A Tra lai ngay 11.12.2026 da tru thue TNCN",
          category_name: "Interest & Yield",
        };
        Object.defineProperty(res, "_vision", { value: { provider: "groq", model: "llama-4-scout", latencyMs: 1420 }, enumerable: false });
        return res;
      }
      if (mode === "keyword") {
        const res = {
          kind: "transaction",
          type: "income",
          amount: 29271,
          account_name: "eKash HD",
          notes: "eKash HD WHCVPB079096027558KW60A Tra lai ngay 11.12.2026 da tru thue TNCN",
        };
        Object.defineProperty(res, "_vision", { value: { provider: "gemini", latencyMs: 2150 }, enumerable: false });
        return res;
      }
      const res = {
        kind: "transaction",
        type: "expense",
        amount: 50000,
        account_name: "Unknown Ghost Wallet",
        notes: "Thanh toan bi an",
      };
      Object.defineProperty(res, "_vision", { value: { provider: "groq", latencyMs: 980 }, enumerable: false });
      return res;
    };

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      approvals,
      parseImageDraft,
      fetch: fakeFetch,
    });

    const makeImgReq = (id) => signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-txn",
      member: { user: { id: "u-1" } },
      data: {
        name: "txn",
        options: [{ name: "image", value: id }],
        resolved: {
          attachments: {
            [id]: {
              id,
              filename: "vpbank-ekash.jpg",
              content_type: "image/jpeg",
              size: 102400,
              url: `https://cdn.discordapp.com/attachments/1/2/${id}.jpg`,
            },
          },
        },
      },
    });

    // Case 1: STK 8668668899 resolves to VPBank (bank) over VPBank Diamond World (credit_card)
    mode = "stk";
    const stkJson = await (await handler(await makeImgReq("att-stk"), {})).json();
    assert.equal(stkJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.equal(issuedDrafts.length, 1);
    assert.equal(issuedDrafts[0].account_name, "VPBank");
    assert.equal(issuedDrafts[0].amount, 29271);
    assert.equal(issuedDrafts[0].type, "income");
    assert.match(stkJson.data.embeds[0].footer.text, /groq · 1\.4s/);
    assert.equal(stkJson.data.components[0].components[0].custom_id, "discord_draft_ok:appr-1");

    // Case 2: No STK, bank keyword fallback (eKash HD + WHCVPB + Tra lai -> VPBank)
    mode = "keyword";
    const kwJson = await (await handler(await makeImgReq("att-kw"), {})).json();
    assert.equal(issuedDrafts.length, 2);
    assert.equal(issuedDrafts[1].account_name, "VPBank");
    assert.equal(issuedDrafts[1].category_name, "Interest & Yield");
    assert.match(kwJson.data.embeds[0].footer.text, /gemini · 2\.1s|gemini · 2\.2s/);

    // Case 3: Truly unknown account shows warning field + Account Select Menu with Confirm disabled instead of crashing
    mode = "unknown";
    const unkJson = await (await handler(await makeImgReq("att-unk"), {})).json();
    assert.equal(unkJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.equal(issuedDrafts.length, 2);
    assert.equal(unkJson.data.components.length, 2); // Row 1 buttons (Confirm disabled) + Row 2 Account Select Menu
    assert.equal(unkJson.data.components[0].components[0].disabled, true);
    assert.equal(unkJson.data.components[1].components[0].type, 3);
    assert.equal(unkJson.data.embeds[0].fields.some((f) => f.name.includes("Cảnh báo") && f.value.includes("Unknown Ghost Wallet")), true);
    assert.match(unkJson.data.embeds[0].footer.text, /groq · 1\.0s/);
  });

  test("resolveCategoryName maps Interest & Yield and unknown categories safely to Live DB categories", () => {
    const dbCategories = [
      { id: "c-sys", name: "Balance Adjustment", type: "system" },
      { id: "c-1", name: "Bills & Utilities", type: null },
      { id: "c-2", name: "Cashback Income", type: null },
      { id: "c-3", name: "Food & Dining", type: null },
      { id: "c-4", name: "Internal Transfer", type: null },
      { id: "c-5", name: "Online Shopping", type: null },
      { id: "c-6", name: "Other Income", type: null },
      { id: "c-7", name: "Salary", type: null },
      { id: "c-8", name: "Uncategorized", type: null },
    ];

    assert.equal(resolveCategoryName("food & dining", "expense", dbCategories), "Food & Dining");
    assert.equal(resolveCategoryName("Interest & Yield", "income", dbCategories), "Other Income");
    assert.equal(resolveCategoryName("", "income", dbCategories, "Tra lai ngay 11.12.2026"), "Other Income");
    assert.equal(resolveCategoryName("Shopee Mall", "expense", dbCategories), "Online Shopping");
    assert.equal(resolveCategoryName("Ăn trưa phở bò", "expense", dbCategories), "Food & Dining");
    assert.equal(resolveCategoryName("Unknown Martian Category", "expense", dbCategories), "Uncategorized");
    assert.equal(resolveCategoryName("Unknown Martian Income", "income", dbCategories), "Other Income");
    assert.equal(resolveCategoryName("Unknown Transfer", "transfer", dbCategories), "Internal Transfer");
  });

  test("/txn image resolves Interest & Yield without CATEGORY_NOT_FOUND, renders Account/Category Select Menus, and updates draft via type 7 UPDATE_MESSAGE", async () => {
    const fixture = await createEd25519Fixture();
    const store = new Map();
    const confirmed = [];
    let nextId = 1;

    const liveAccounts = [
      { id: "a1", name: "VPBank", type: "bank", account_number: "8668668899" },
      { id: "a2", name: "Vcb Digi", type: "bank", account_number: "0441000804422" },
      { id: "a3", name: "Vib Max", type: "credit_card", account_number: null },
      { id: "a4", name: "MBB Bank", type: "bank", account_number: null },
    ];
    const liveCategories = [
      { id: "c-sys", name: "Balance Adjustment", type: "system" },
      { id: "c-1", name: "Cashback Income", type: null },
      { id: "c-2", name: "Food & Dining", type: null },
      { id: "c-3", name: "Online Shopping", type: null },
      { id: "c-4", name: "Other Income", type: null },
      { id: "c-5", name: "Salary", type: null },
      { id: "c-6", name: "Uncategorized", type: null },
    ];

    const reads = {
      listActiveAccounts: async () => liveAccounts,
      listCategories: async () => liveCategories,
      resolveAccountNumbers: async (_env, numbers) => numbers.map((number) => ({
        number,
        accounts: liveAccounts.filter((acc) => acc.account_number === number),
      })),
    };

    const approvals = {
      issue: async (_env, sessionKey, action) => {
        const cat = action.draft.category_name;
        if (cat && !liveCategories.some((c) => c.name === cat)) {
          throw new Error(`CATEGORY_NOT_FOUND: Category not found: ${cat}`);
        }
        if (!liveAccounts.some((a) => a.name === action.draft.account_name)) {
          throw new Error(`ACCOUNT_NOT_FOUND: Account not found: ${action.draft.account_name}`);
        }
        return {
          id: `appr-sel-${nextId++}`,
          chat: sessionKey,
          ...action,
          reviewed: { transaction: action.draft },
        };
      },
      inspect: async (_env, sessionKey, id, type) => {
        const pending = store.get(sessionKey);
        if (!pending || pending.id !== id || pending.type !== type) throw new Error("Expired");
        return pending;
      },
      replace: async (_env, sessionKey, _original, next = null) => {
        if (next) store.set(sessionKey, next);
        else store.delete(sessionKey);
      },
      confirm: async (_env, sessionKey, pending) => {
        store.delete(sessionKey);
        confirmed.push(pending.draft);
        return {
          id: "11111111-2222-3333-4444-555555555555",
          amount: pending.draft.amount,
          type: pending.draft.type,
          executed_account: pending.draft.account_name,
          category_name: pending.draft.category_name,
        };
      },
    };
    const sessions = {
      loadTgSession: async () => ({ history: [] }),
      saveTgSession: async (_env, sessionKey, _history, pending) => {
        store.set(sessionKey, pending);
      },
    };
    const fakeFetch = async () => new Response(new Uint8Array([255, 216, 255, 224]), {
      status: 200,
      headers: { "Content-Type": "image/jpeg" },
    });
    const parseImageDraft = async () => {
      const res = {
        kind: "transaction",
        type: "income",
        amount: 29271,
        account_name: "eKash HD",
        account_number: "8668668899",
        notes: "eKash HD Tra lai ngay 11.12.2026",
        category_name: "Interest & Yield",
      };
      Object.defineProperty(res, "_vision", { value: { provider: "groq", latencyMs: 1200 }, enumerable: false });
      return res;
    };

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      approvals,
      sessions,
      parseImageDraft,
      fetch: fakeFetch,
    });

    // 1. /txn image with Vision category "Interest & Yield" resolves to "Other Income" and builds 3 component rows
    const imgReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-sel",
      member: { user: { id: "u-sel" } },
      data: {
        name: "txn",
        options: [{ name: "image", value: "att-1" }],
        resolved: {
          attachments: {
            "att-1": {
              id: "att-1",
              filename: "ekash.jpg",
              content_type: "image/jpeg",
              size: 12345,
              url: "https://cdn.discordapp.com/attachments/1/2/ekash.jpg",
            },
          },
        },
      },
    });
    const draftJson = await (await handler(imgReq, {})).json();
    assert.equal(draftJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.equal(draftJson.data.components.length, 3);
    // Row 1: Confirm + Cancel buttons
    assert.equal(draftJson.data.components[0].components[0].custom_id, "discord_draft_ok:appr-sel-1");
    assert.equal(draftJson.data.components[0].components[1].custom_id, "discord_draft_cancel:appr-sel-1");
    // Row 2: Account Select Menu
    const accMenu = draftJson.data.components[1].components[0];
    assert.equal(accMenu.type, 3);
    assert.equal(accMenu.custom_id, "discord_draft_acc:appr-sel-1");
    assert.equal(accMenu.options.find((o) => o.default)?.value, "VPBank");
    // Row 3: Category Select Menu (excludes system Balance Adjustment, selects Other Income)
    const catMenu = draftJson.data.components[2].components[0];
    assert.equal(catMenu.type, 3);
    assert.equal(catMenu.custom_id, "discord_draft_cat:appr-sel-1");
    assert.equal(catMenu.options.find((o) => o.default)?.value, "Other Income");
    assert.equal(catMenu.options.some((o) => o.value === "Balance Adjustment"), false);
    assert.match(draftJson.data.embeds[0].fields.find((f) => f.name === "Danh mục").value, /Other Income/);

    // 2. Selecting a new Account via String Select Menu returns type 7 UPDATE_MESSAGE
    const accSelectReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-sel",
      member: { user: { id: "u-sel" } },
      data: {
        component_type: 3,
        custom_id: "discord_draft_acc:appr-sel-1",
        values: ["Vcb Digi"],
      },
    });
    const accUpdJson = await (await handler(accSelectReq, {})).json();
    assert.equal(accUpdJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.match(accUpdJson.data.embeds[0].fields.find((f) => f.name === "Tài khoản / Thẻ").value, /Vcb Digi/);
    assert.match(accUpdJson.data.embeds[0].footer.text, /groq · 1\.2s/);
    assert.equal(accUpdJson.data.components[0].components[0].custom_id, "discord_draft_ok:appr-sel-2");
    assert.equal(accUpdJson.data.components[1].components[0].options.find((o) => o.default)?.value, "Vcb Digi");

    // 3. Selecting a new Category via String Select Menu returns type 7 UPDATE_MESSAGE
    const catSelectReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-sel",
      member: { user: { id: "u-sel" } },
      data: {
        component_type: 3,
        custom_id: "discord_draft_cat:appr-sel-2",
        values: ["Cashback Income"],
      },
    });
    const catUpdJson = await (await handler(catSelectReq, {})).json();
    assert.equal(catUpdJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.match(catUpdJson.data.embeds[0].fields.find((f) => f.name === "Danh mục").value, /Cashback Income/);
    assert.equal(catUpdJson.data.components[0].components[0].custom_id, "discord_draft_ok:appr-sel-3");
    assert.equal(catUpdJson.data.components[2].components[0].options.find((o) => o.default)?.value, "Cashback Income");

    // 4. Confirming after select-menu edits persists the updated Account + Category
    const confirmReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-sel",
      member: { user: { id: "u-sel" } },
      data: { custom_id: "discord_draft_ok:appr-sel-3" },
    });
    const confirmJson = await (await handler(confirmReq, {})).json();
    assert.equal(confirmJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0].account_name, "Vcb Digi");
    assert.equal(confirmed[0].category_name, "Cashback Income");
  });

  test("normalizeParsedDraft handles multi-txn arrays and keeps single-txn backwards-compatible", () => {
    const multi = normalizeParsedDraft({
      kind: "transaction",
      type: "expense",
      transactions: [
        { amount: "-401,672", notes: "Shopee", occurred_at: "07:47" },
        { amount: 444000, notes: "Shopee", occurred_at: "07:47" },
        { amount: "488.400", notes: "Shopee", occurred_at: "07:47" },
        { amount: 586080, notes: "Shopee", occurred_at: "07:47" },
        { amount: 680800, notes: "Shopee", occurred_at: "07:46" },
      ],
    });
    assert.equal(multi.kind, "transaction");
    assert.equal(multi.transactions.length, 5);
    assert.deepEqual(
      multi.transactions.map((t) => t.amount),
      [401672, 444000, 488400, 586080, 680800],
    );
    assert.equal(multi.transactions.every((t) => t.type === "expense"), true);

    const singleWrapped = normalizeParsedDraft({
      transactions: [{ amount: 120000, type: "expense", notes: "Highlands Coffee" }],
    });
    assert.equal(singleWrapped.amount, 120000);
    assert.equal(singleWrapped.notes, "Highlands Coffee");
    assert.equal(singleWrapped.type, "expense");
  });

  test("parsePromptHints extracts account (card preference), person (diacritic-insensitive), and cashback %", () => {
    const accounts = [
      { id: "a1", name: "VPBank", type: "bank" },
      { id: "a2", name: "Vcb Digi", type: "bank" },
      { id: "a3", name: "Vib Max", type: "credit_card" },
      { id: "a4", name: "VIB Online 2in1", type: "credit_card" },
      { id: "a5", name: "VCB Visa Signature", type: "credit_card" },
      { id: "a6", name: "Max Saving", type: "bank" },
    ];
    const people = [
      { name: "Lam", label: "Lâm" },
      { name: "An", label: "An" },
      { name: "Minh Anh", label: "Minh Anh" },
    ];

    const h1 = parsePromptHints("Txn thẻ Max cho Lâm, back 8%", accounts, people);
    assert.equal(h1.account_name, "Vib Max");
    assert.equal(h1.person_name, "Lam");
    assert.equal(h1.subtype, "lent");
    assert.equal(h1.is_sync_sheet, true);
    assert.equal(h1.cashback_share_percent, 8);

    const h2 = parsePromptHints("mua hộ Minh Anh bằng thẻ Signature hoàn 5.5%", accounts, people);
    assert.equal(h2.account_name, "VCB Visa Signature");
    assert.equal(h2.person_name, "Minh Anh");
    assert.equal(h2.subtype, "lent");
    assert.equal(h2.cashback_share_percent, 5.5);

    const h3 = parsePromptHints("tk Digi thu nợ An", accounts, people);
    assert.equal(h3.account_name, "Vcb Digi");
    assert.equal(h3.person_name, "An");
    assert.equal(h3.subtype, "repayment");
    assert.equal(h3.cashback_share_percent, null);
  });

  test("/txn image multi-txn batch draft shows thumbnail + prompt echo, updates all items via Select Menus, and confirms via submit_batch", async () => {
    const fixture = await createEd25519Fixture();
    const store = new Map();
    const confirmedBatches = [];
    let nextId = 1;

    const liveAccounts = [
      { id: "a1", name: "Vib Max", type: "credit_card" },
      { id: "a2", name: "VIB Online 2in1", type: "credit_card" },
      { id: "a3", name: "Vcb Digi", type: "bank" },
    ];
    const liveCategories = [
      { id: "c1", name: "Online Shopping", type: null },
      { id: "c2", name: "Shopping", type: null },
      { id: "c3", name: "Food & Dining", type: null },
      { id: "c4", name: "Uncategorized", type: null },
    ];
    const livePeople = [
      { name: "Lam", label: "Lâm" },
    ];

    const reads = {
      listActiveAccounts: async () => liveAccounts,
      listCategories: async () => liveCategories,
      listActivePeople: async () => livePeople,
      resolveAccountNumbers: async () => [],
    };
    const approvals = {
      issue: async (_env, sessionKey, action) => ({
        id: `appr-batch-${nextId++}`,
        chat: sessionKey,
        ...action,
      }),
      inspect: async (_env, sessionKey, id, type) => {
        const pending = store.get(sessionKey);
        if (!pending || pending.id !== id || pending.type !== type) throw new Error("Expired");
        return pending;
      },
      replace: async (_env, sessionKey, _original, next = null) => {
        if (next) store.set(sessionKey, next);
        else store.delete(sessionKey);
      },
      confirm: async (_env, sessionKey, pending) => {
        store.delete(sessionKey);
        confirmedBatches.push(pending.args.transactions);
        return {
          count: pending.args.transactions.length,
          inserted_count: pending.args.transactions.length,
          duplicate_skipped_count: 0,
          results: pending.args.transactions.map((tx, index) => ({
            index,
            transaction: {
              id: `00000000-0000-4000-8000-00000000000${index + 1}`,
              inserted: true,
              ...tx,
            },
          })),
          updated_accounts: [
            {
              account_name: pending.args.transactions[0].account_name,
              type: "credit_card",
              available_balance: 200000000,
              utilized_debt: 200000000,
              effective_credit_limit: 400000000,
            },
          ],
        };
      },
    };
    const sessions = {
      loadTgSession: async () => ({ history: [] }),
      saveTgSession: async (_env, sessionKey, _history, pending) => {
        store.set(sessionKey, pending);
      },
    };
    const fakeFetch = async () => new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "Content-Type": "image/png" },
    });
    const parseImageDraft = async () => {
      const res = {
        kind: "transaction",
        type: "expense",
        transactions: [
          { amount: 401672, type: "expense", notes: "Shopee", shop_source: "Shopee", occurred_at: "07:47" },
          { amount: 444000, type: "expense", notes: "Shopee", shop_source: "Shopee", occurred_at: "07:47" },
          { amount: 488400, type: "expense", notes: "Shopee", shop_source: "Shopee", occurred_at: "07:47" },
          { amount: 586080, type: "expense", notes: "Shopee", shop_source: "Shopee", occurred_at: "07:47" },
          { amount: 680800, type: "expense", notes: "Shopee", shop_source: "Shopee", occurred_at: "07:46" },
        ],
      };
      Object.defineProperty(res, "_vision", { value: { provider: "gemini", latencyMs: 1850 }, enumerable: false });
      return res;
    };

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      approvals,
      sessions,
      getVnDateParts: () => ({ isoDate: "2026-12-12" }),
      parseImageDraft,
      fetch: fakeFetch,
    });

    const imageUrl = "https://cdn.discordapp.com/attachments/1/2/shopee-5.png";
    const promptText = "Txn thẻ Max cho Lâm, back 8%";
    const req = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-batch",
      member: { user: { id: "u-batch" } },
      data: {
        name: "txn",
        options: [
          { name: "image", value: "att-5" },
          { name: "note", value: promptText },
        ],
        resolved: {
          attachments: {
            "att-5": {
              id: "att-5",
              filename: "shopee-5.png",
              content_type: "image/png",
              size: 54321,
              url: imageUrl,
            },
          },
        },
      },
    });

    const resJson = await (await handler(req, {})).json();
    assert.equal(resJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    const embed = resJson.data.embeds[0];
    assert.equal(embed.image.url, imageUrl);
    assert.match(embed.description, /💬 Prompt: Txn thẻ Max cho Lâm, back 8%/);
    assert.match(embed.title, /5 giao dịch/);
    assert.match(embed.fields.find((f) => f.name === "Tài khoản / Thẻ").value, /Vib Max/);
    assert.match(embed.fields.find((f) => f.name === "Tổng cộng").value, /2\.600\.952 ₫/);
    const personField = embed.fields.find((f) => f.name === "👤 Người mượn");
    assert.ok(personField, "Expected dedicated 👤 Người mượn field on batch draft");
    assert.match(personField.value, /Lâm \(Lam\)/);
    assert.match(personField.value, /Back \*\*8%\*\*/);
    assert.match(personField.value, /Sync Sheet: Bật/);
    const listField = embed.fields.find((f) => f.name.includes("Danh sách giao dịch")).value;
    assert.match(listField, /401\.672 ₫/);
    assert.match(listField, /444\.000 ₫/);
    assert.match(listField, /488\.400 ₫/);
    assert.match(listField, /586\.080 ₫/);
    assert.match(listField, /680\.800 ₫/);

    // 3 component rows: Row 1 buttons, Row 2 Account Select, Row 3 Category Select
    assert.equal(resJson.data.components.length, 3);
    assert.equal(resJson.data.components[0].components[0].custom_id, "discord_batch_ok:appr-batch-1");
    assert.match(resJson.data.components[0].components[0].label, /Xác nhận lưu 5 đơn/);
    assert.equal(resJson.data.components[0].components[1].custom_id, "discord_batch_cancel:appr-batch-1");
    assert.equal(resJson.data.components[1].components[0].custom_id, "discord_batch_acc:appr-batch-1");
    assert.equal(resJson.data.components[2].components[0].custom_id, "discord_batch_cat:appr-batch-1");

    // Update Account via Select Menu -> updates all 5 items in place & preserves thumbnail + prompt echo
    const accUpdReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-batch",
      member: { user: { id: "u-batch" } },
      data: {
        component_type: 3,
        custom_id: "discord_batch_acc:appr-batch-1",
        values: ["VIB Online 2in1"],
      },
    });
    const accUpdJson = await (await handler(accUpdReq, {})).json();
    assert.equal(accUpdJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.equal(accUpdJson.data.embeds[0].image.url, imageUrl);
    assert.match(accUpdJson.data.embeds[0].description, /💬 Prompt: Txn thẻ Max cho Lâm, back 8%/);
    assert.match(accUpdJson.data.embeds[0].fields.find((f) => f.name === "Tài khoản / Thẻ").value, /VIB Online 2in1/);
    assert.equal(accUpdJson.data.components[0].components[0].custom_id, "discord_batch_ok:appr-batch-2");

    // Update Category via Select Menu -> updates all 5 items in place
    const catUpdReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-batch",
      member: { user: { id: "u-batch" } },
      data: {
        component_type: 3,
        custom_id: "discord_batch_cat:appr-batch-2",
        values: ["Shopping"],
      },
    });
    const catUpdJson = await (await handler(catUpdReq, {})).json();
    assert.equal(catUpdJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.match(catUpdJson.data.embeds[0].fields.find((f) => f.name === "Danh mục").value, /Shopping/);
    assert.equal(catUpdJson.data.components[0].components[0].custom_id, "discord_batch_ok:appr-batch-3");

    // Confirm batch -> commits all 5 items with updated account/category + person/cb%/sync_sheet
    const confirmReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-batch",
      member: { user: { id: "u-batch" } },
      data: { custom_id: "discord_batch_ok:appr-batch-3" },
    });
    const confirmJson = await (await handler(confirmReq, {})).json();
    assert.equal(confirmJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.deepEqual(confirmJson.data.components, []);
    assert.equal(confirmedBatches.length, 1);
    assert.equal(confirmedBatches[0].length, 5);
    assert.equal(confirmedBatches[0].every((t) => t.account_name === "VIB Online 2in1"), true);
    assert.equal(confirmedBatches[0].every((t) => t.category_name === "Shopping"), true);
    assert.equal(confirmedBatches[0].every((t) => t.person_name === "Lam"), true);
    assert.equal(confirmedBatches[0].every((t) => t.cashback_share_percent === 8), true);
    assert.equal(confirmedBatches[0].every((t) => t.is_sync_sheet === true), true);
    assert.equal(confirmedBatches[0].every((t) => t.subtype === "lent"), true);
    assert.equal(confirmedBatches[0][0].occurred_at, "2026-12-12T07:47:00+07:00");
    assert.equal(confirmedBatches[0][4].occurred_at, "2026-12-12T07:46:00+07:00");
    assert.match(confirmJson.data.embeds[0].title, /5\/5 giao dịch/);
    assert.match(confirmJson.data.embeds[0].fields[0].value, /2\.600\.952 ₫/);
  });

  test("buildBatchDraftEmbed and buildBatchReceiptEmbed format cleanly", () => {
    const draftEmbed = buildBatchDraftEmbed({
      items: [
        { amount: 401672, notes: "Shopee", account_name: "Vib Max", category_name: "Online Shopping", person_name: "Lam", cashback_share_percent: 8, occurred_at: "07:47" },
        { amount: 680800, notes: "Shopee", account_name: "Vib Max", category_name: "Online Shopping", person_name: "Lam", cashback_share_percent: 8, occurred_at: "07:46" },
      ],
      approvalId: "appr-b1",
      imageUrl: "https://cdn.discordapp.com/attachments/1/2/test.png",
      userPrompt: "Txn thẻ Max cho Lâm, back 8%",
      vision: { provider: "groq", latencyMs: 1100 },
    });
    assert.equal(draftEmbed.image.url, "https://cdn.discordapp.com/attachments/1/2/test.png");
    assert.match(draftEmbed.description, /💬 Prompt: Txn thẻ Max cho Lâm, back 8%/);
    assert.match(draftEmbed.fields.find((f) => f.name === "Tổng cộng").value, /1\.082\.472 ₫/);

    const receiptEmbed = buildBatchReceiptEmbed({
      count: 2,
      inserted_count: 2,
      results: [
        { index: 0, transaction: { id: "uuid-1", amount: 401672, notes: "Shopee", inserted: true } },
        { index: 1, transaction: { id: "uuid-2", amount: 680800, notes: "Shopee", inserted: true } },
      ],
    });
    assert.match(receiptEmbed.title, /2\/2 giao dịch/);
    assert.match(receiptEmbed.fields[1].value, /uuid-1/);
    assert.match(receiptEmbed.fields[1].value, /uuid-2/);
  });

  test("Person (Lam), Back 8%, Final Price and clickable Google Sheet link render on Draft Embed & Confirmed Receipt Embed (single & batch)", () => {
    const sheetUrl = "https://docs.google.com/spreadsheets/d/lam-sheet-2026/edit";
    const people = [{ name: "Lam", label: "Lâm", sheet_url: sheetUrl }];

    // 1. Single Draft Embed
    const singleDraft = buildTxnDraftEmbed({
      draft: {
        amount: 500000,
        type: "expense",
        account_name: "Vib Max",
        person_name: "Lam",
        cashback_share_percent: 8,
        is_sync_sheet: true,
        notes: "Shopee hộ Lâm",
      },
      approvalId: "appr-lam-1",
      people,
    });
    const draftPerson = singleDraft.fields.find((f) => f.name === "👤 Người mượn");
    assert.ok(draftPerson);
    assert.match(draftPerson.value, /Lâm \(Lam\)/);
    assert.match(draftPerson.value, /Back \*\*8%\*\*/);
    assert.match(draftPerson.value, /Final: \*\*460\.000 ₫\*\*/);
    assert.ok(draftPerson.value.includes(`[📊 Mở Sheet](${sheetUrl})`));

    // 2. Single Confirmed Receipt Embed
    const singleReceipt = buildTxnReceiptEmbed(
      {
        id: "uuid-lam-1",
        amount: 500000,
        final_price: 460000,
        type: "expense",
        executed_account: "Vib Max",
        person_name: "Lam",
        is_sync_sheet: true,
        sheet_sync: { status: "ok", spreadsheet_url: sheetUrl },
      },
      { people, draft: { cashback_share_percent: 8 } },
    );
    const receiptPerson = singleReceipt.fields.find((f) => f.name === "👤 Người mượn");
    assert.ok(receiptPerson);
    assert.match(receiptPerson.value, /Lâm \(Lam\)/);
    assert.match(receiptPerson.value, /Back \*\*8%\*\*/);
    assert.match(receiptPerson.value, /Final: \*\*460\.000 ₫\*\*/);
    const receiptSheet = singleReceipt.fields.find((f) => f.name === "📊 Sync Sheet");
    assert.ok(receiptSheet);
    assert.match(receiptSheet.value, /ok/);
    assert.ok(receiptSheet.value.includes(`[📊 Mở Google Sheet](${sheetUrl})`));

    // 3. Batch Draft Embed & Batch Confirmed Receipt Embed
    const batchItems = [
      { amount: 400000, account_name: "Vib Max", person_name: "Lam", cashback_share_percent: 8, is_sync_sheet: true, notes: "Đơn 1" },
      { amount: 600000, account_name: "Vib Max", person_name: "Lam", cashback_share_percent: 8, is_sync_sheet: true, notes: "Đơn 2" },
    ];
    const batchDraft = buildBatchDraftEmbed({ items: batchItems, approvalId: "appr-lam-b1", people });
    const batchDraftPerson = batchDraft.fields.find((f) => f.name === "👤 Người mượn");
    assert.ok(batchDraftPerson);
    assert.match(batchDraftPerson.value, /Back \*\*8%\*\*/);
    assert.match(batchDraftPerson.value, /Final: \*\*920\.000 ₫\*\*/);
    assert.ok(batchDraftPerson.value.includes(`[📊 Mở Sheet](${sheetUrl})`));

    const batchReceipt = buildBatchReceiptEmbed(
      {
        count: 2,
        inserted_count: 2,
        results: [
          { index: 0, transaction: { id: "uuid-b1", amount: 400000, final_price: 368000, person_name: "Lam", is_sync_sheet: true, notes: "Đơn 1", inserted: true } },
          { index: 1, transaction: { id: "uuid-b2", amount: 600000, final_price: 552000, person_name: "Lam", is_sync_sheet: true, notes: "Đơn 2", inserted: true } },
        ],
        sheet_syncs: [{ person: "Lam", cycle: "2026-12", result: { status: "queued" } }],
      },
      { people, items: batchItems },
    );
    const batchReceiptPerson = batchReceipt.fields.find((f) => f.name === "👤 Người mượn");
    assert.ok(batchReceiptPerson);
    assert.match(batchReceiptPerson.value, /Lâm \(Lam\)/);
    assert.match(batchReceiptPerson.value, /Back \*\*8%\*\*/);
    assert.match(batchReceiptPerson.value, /Final: \*\*920\.000 ₫\*\*/);
    const batchReceiptSheet = batchReceipt.fields.find((f) => f.name === "📊 Sync Sheet");
    assert.ok(batchReceiptSheet);
    assert.match(batchReceiptSheet.value, /queued/);
    assert.ok(batchReceiptSheet.value.includes(`[📊 Mở Google Sheet](${sheetUrl})`));
  });

  test("buildDraftAccountSelect adds emoji prefixes, puts selected #1, and prioritizes main banks & top credit cards", () => {
    const accounts = [
      { id: "1", name: "AAA Unknown Wallet", type: "investment" },
      { id: "2", name: "ABB Bank", type: "bank" },
      { id: "3", name: "VPBank", type: "bank" },
      { id: "4", name: "Vcb Salad", type: "bank" },
      { id: "5", name: "Vib Max", type: "credit_card" },
      { id: "6", name: "VCB Visa Signature", type: "credit_card" },
      { id: "7", name: "Shinhan Supreme", type: "credit_card" },
    ];
    const select = buildDraftAccountSelect("appr-sort", accounts, "Shinhan Supreme");
    assert.equal(select.options[0].value, "Shinhan Supreme");
    assert.equal(select.options[0].label, "💳 Shinhan Supreme");
    assert.equal(select.options[0].default, true);
    assert.equal(select.options[1].value, "VPBank");
    assert.equal(select.options[1].label, "🏦 VPBank");
    assert.equal(select.options[2].value, "Vcb Salad");
    assert.equal(select.options[3].value, "Vib Max");
    assert.equal(select.options[4].value, "VCB Visa Signature");
    assert.equal(select.options.find((o) => o.value === "AAA Unknown Wallet").label, "📈 AAA Unknown Wallet");
  });

  test("Clicking ✏️ Sửa nhanh opens Modal (type 9), submitting Modal (type 5) with 'vpb' / 'Lam 8%' updates Draft Embed (type 7) and confirms with Sheet link", async () => {
    const fixture = await createEd25519Fixture();
    const store = new Map();
    const confirmed = [];
    let nextId = 1;
    const sheetUrl = "https://docs.google.com/spreadsheets/d/lam-modal-sheet/edit";

    const liveAccounts = [
      { id: "a1", name: "VPBank", type: "bank" },
      { id: "a2", name: "Vcb Salad", type: "bank" },
      { id: "a3", name: "Vib Max", type: "credit_card" },
      { id: "a4", name: "VCB Visa Signature", type: "credit_card" },
      { id: "a5", name: "Shinhan Supreme", type: "credit_card" },
    ];
    const liveCategories = [
      { id: "c1", name: "Online Shopping", type: null },
      { id: "c2", name: "Food & Dining", type: null },
    ];
    const livePeople = [
      { name: "Lam", label: "Lâm", sheet_url: sheetUrl },
      { name: "An", label: "An", sheet_url: null },
    ];

    // Unit-check fuzzy account matching & person_cb parser
    assert.equal(fuzzyMatchAccount("max", liveAccounts), "Vib Max");
    assert.equal(fuzzyMatchAccount("vcb", liveAccounts), "VCB Visa Signature");
    assert.equal(fuzzyMatchAccount("vpb", liveAccounts), "VPBank");
    assert.equal(fuzzyMatchAccount("shinhan", liveAccounts), "Shinhan Supreme");
    assert.deepEqual(parsePersonCbInput("Lam 8%", livePeople), {
      cleared: false,
      person_name: "Lam",
      cashback_share_percent: 8,
      subtype: "lent",
      is_sync_sheet: true,
    });

    const reads = {
      listActiveAccounts: async () => liveAccounts,
      listCategories: async () => liveCategories,
      listActivePeople: async () => livePeople,
    };
    const approvals = {
      issue: async (_env, sessionKey, action) => ({
        id: `appr-mod-${nextId++}`,
        chat: sessionKey,
        ...action,
        reviewed: { transaction: action.draft },
      }),
      inspect: async (_env, sessionKey, id, type) => {
        const pending = store.get(sessionKey);
        if (!pending || pending.id !== id || pending.type !== type) throw new Error("Expired");
        return pending;
      },
      replace: async (_env, sessionKey, _original, next = null) => {
        if (next) store.set(sessionKey, next);
        else store.delete(sessionKey);
      },
      confirm: async (_env, sessionKey, pending) => {
        store.delete(sessionKey);
        confirmed.push(pending.draft);
        return {
          id: "22222222-3333-4444-5555-666666666666",
          amount: pending.draft.amount,
          final_price: Math.round(pending.draft.amount * (1 - (pending.draft.cashback_share_percent || 0) / 100)),
          type: pending.draft.type,
          executed_account: pending.draft.account_name,
          person_name: pending.draft.person_name,
          is_sync_sheet: pending.draft.is_sync_sheet,
          sheet_sync: { status: "ok", spreadsheet_url: sheetUrl },
        };
      },
    };
    const sessions = {
      loadTgSession: async () => ({ history: [] }),
      saveTgSession: async (_env, sessionKey, _history, pending) => {
        store.set(sessionKey, pending);
      },
    };
    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      approvals,
      sessions,
    });

    // 1. Issue initial /txn draft -> Row 1 includes ✏️ Sửa nhanh button
    const txnReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-mod",
      member: { user: { id: "u-mod" } },
      data: {
        name: "txn",
        options: [
          { name: "amount", value: 250000 },
          { name: "account", value: "Vib Max" },
          { name: "note", value: "Shopee đơn 1" },
        ],
      },
    });
    const draftJson = await (await handler(txnReq, {})).json();
    assert.equal(draftJson.data.components[0].components.length, 3);
    const editBtn = draftJson.data.components[0].components[2];
    assert.equal(editBtn.custom_id, "discord_draft_edit:appr-mod-1");
    assert.equal(editBtn.label, "Sửa nhanh");

    // 2. Clicking ✏️ Sửa nhanh opens Modal (type 9) with 4 pre-filled inputs (account, person, back, notes)
    const openModalReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-mod",
      member: { user: { id: "u-mod" } },
      data: { custom_id: "discord_draft_edit:appr-mod-1" },
    });
    const modalJson = await (await handler(openModalReq, {})).json();
    assert.equal(modalJson.type, DISCORD_RESPONSE_TYPE.MODAL);
    assert.equal(modalJson.data.custom_id, "discord_draft_modal:appr-mod-1");
    assert.equal(modalJson.data.components.length, 4);
    assert.equal(modalJson.data.components[0].components[0].custom_id, "account");
    assert.equal(modalJson.data.components[0].components[0].value, "Vib Max");
    assert.equal(modalJson.data.components[1].components[0].custom_id, "person");
    assert.equal(modalJson.data.components[2].components[0].custom_id, "back");
    assert.equal(modalJson.data.components[3].components[0].custom_id, "notes");
    assert.equal(modalJson.data.components[3].components[0].value, "Shopee đơn 1");

    // 3. Submitting Modal (type 5) with "vpb" / "Lam 8%" updates Draft Embed (type 7)
    const submitModalReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MODAL_SUBMIT,
      channel_id: "ch-mod",
      member: { user: { id: "u-mod" } },
      data: {
        custom_id: "discord_draft_modal:appr-mod-1",
        components: [
          { type: 1, components: [{ type: 4, custom_id: "account", value: "vpb" }] },
          { type: 1, components: [{ type: 4, custom_id: "person_cb", value: "Lam 8%" }] },
          { type: 1, components: [{ type: 4, custom_id: "notes", value: "Mua hộ Lâm" }] },
        ],
      },
    });
    const updatedJson = await (await handler(submitModalReq, {})).json();
    assert.equal(updatedJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    const updatedEmbed = updatedJson.data.embeds[0];
    assert.match(updatedEmbed.fields.find((f) => f.name === "Tài khoản / Thẻ").value, /VPBank/);
    const personField = updatedEmbed.fields.find((f) => f.name === "👤 Người mượn");
    assert.ok(personField);
    assert.match(personField.value, /Lâm \(Lam\)/);
    assert.match(personField.value, /Back \*\*8%\*\*/);
    assert.match(personField.value, /Final: \*\*230\.000 ₫\*\*/);
    assert.ok(personField.value.includes(`[📊 Mở Sheet](${sheetUrl})`));
    assert.match(updatedEmbed.fields.find((f) => f.name === "Ghi chú").value, /Mua hộ Lâm/);
    assert.equal(updatedJson.data.components[0].components[0].custom_id, "discord_draft_ok:appr-mod-2");

    // 4. Confirming updated draft shows Confirmed Receipt Embed with Person, Back 8%, Final Price & clickable Google Sheet link
    const confirmReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-mod",
      member: { user: { id: "u-mod" } },
      data: { custom_id: "discord_draft_ok:appr-mod-2" },
    });
    const confirmJson = await (await handler(confirmReq, {})).json();
    assert.equal(confirmJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0].account_name, "VPBank");
    assert.equal(confirmed[0].person_name, "Lam");
    assert.equal(confirmed[0].cashback_share_percent, 8);
    assert.equal(confirmed[0].subtype, "lent");
    assert.equal(confirmed[0].is_sync_sheet, true);
    const receiptEmbed = confirmJson.data.embeds[0];
    assert.match(receiptEmbed.fields.find((f) => f.name === "👤 Người mượn").value, /Lâm \(Lam\).*Back \*\*8%\*\*.*Final: \*\*230\.000 ₫\*\*/);
    assert.ok(receiptEmbed.fields.find((f) => f.name === "📊 Sync Sheet").value.includes(`[📊 Mở Google Sheet](${sheetUrl})`));
  });

  test("Task 1 — First-message Person/Account detection on /txn image (note/text, diacritics, honorifics, aliases, fallback people)", async () => {
    const accounts = [
      { id: "a1", name: "Vib Max", type: "credit_card", image_url: "https://cdn.example/vib-max.png" },
      { id: "a2", name: "VPBank", type: "bank", image_url: "https://cdn.example/vpbank.png" },
      { id: "a3", name: "VCB Visa Signature", type: "credit_card" },
      { id: "a4", name: "Shinhan Supreme", type: "credit_card" },
    ];
    const people = [
      { name: "Lam", label: "Lâm", avatar_url: "https://cdn.example/lam.png", sheet_url: "https://docs.google.com/spreadsheets/d/lam/edit" },
      { name: "Tuan", label: "Tuấn", avatar_url: "https://cdn.example/tuan.png" },
      { name: "nhu-le", label: "Như Lê" },
      { name: "Thắm", label: "t" },
    ];

    // Diacritics, honorifics, hyphenated names, shortcut aliases, and back without %
    assert.deepEqual(parsePromptHints("Txn thẻ Max cho Lâm, back 8%", accounts, people), {
      account_name: "Vib Max",
      person_name: "Lam",
      subtype: "lent",
      is_sync_sheet: true,
      cashback_share_percent: 8,
    });
    assert.deepEqual(parsePromptHints("mua hộ anh Tuấn bằng vpb back 5", accounts, people), {
      account_name: "VPBank",
      person_name: "Tuan",
      subtype: "lent",
      is_sync_sheet: true,
      cashback_share_percent: 5,
    });
    assert.deepEqual(parsePromptHints("thẻ sig cho Như Lê 6% back", accounts, people), {
      account_name: "VCB Visa Signature",
      person_name: "nhu-le",
      subtype: "lent",
      is_sync_sheet: true,
      cashback_share_percent: 6,
    });

    // End-to-end /txn image using options.text AND fallback from failing listActivePeople -> listRecentPeople
    const fixture = await createEd25519Fixture();
    const issuedDrafts = [];
    const reads = {
      listActiveAccounts: async () => accounts,
      listCategories: async () => [{ id: "c1", name: "Online Shopping", type: null }],
      listActivePeople: async () => { throw new Error("transient deploy_configs error"); },
      listRecentPeople: async () => people,
    };
    const approvals = {
      issue: async (_env, sessionKey, action) => {
        issuedDrafts.push(action.draft);
        return { id: "appr-first-1", chat: sessionKey, ...action, reviewed: { transaction: action.draft } };
      },
    };
    const fakeFetch = async () => new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "Content-Type": "image/png" },
    });
    const parseImageDraft = async () => ({
      kind: "transaction",
      type: "expense",
      amount: 500000,
      notes: "Shopee order",
      category_name: "Online Shopping",
    });

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      approvals,
      parseImageDraft,
      fetch: fakeFetch,
    });

    const req = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-1",
      member: { user: { id: "u-1" } },
      data: {
        name: "txn",
        options: [
          { name: "image", value: "att-1" },
          { name: "text", value: "Txn thẻ Max cho Lâm, back 8%" },
        ],
        resolved: {
          attachments: {
            "att-1": {
              id: "att-1",
              filename: "bill.png",
              content_type: "image/png",
              url: "https://cdn.discordapp.com/attachments/1/2/bill.png",
            },
          },
        },
      },
    });
    const json = await (await handler(req, {})).json();
    assert.equal(issuedDrafts.length, 1);
    assert.equal(issuedDrafts[0].account_name, "Vib Max");
    assert.equal(issuedDrafts[0].person_name, "Lam");
    assert.equal(issuedDrafts[0].cashback_share_percent, 8);
    assert.equal(issuedDrafts[0].subtype, "lent");
    assert.equal(issuedDrafts[0].is_sync_sheet, true);
    assert.deepEqual(json.data.embeds[0].author, { name: "Lâm (Lam)", icon_url: "https://cdn.example/lam.png" });
    assert.deepEqual(json.data.embeds[0].thumbnail, { url: "https://cdn.example/vib-max.png" });
    assert.deepEqual(json.data.embeds[0].image, { url: "https://cdn.discordapp.com/attachments/1/2/bill.png" });
  });

  test("Task 2 — Uncropped Card Thumbnail (account.image_url), Person Avatar (author.icon_url), & Full Bill Image (embed.image) + SQL columns", async () => {
    const accounts = [
      { id: "a1", name: "Vib Max", type: "credit_card", image_url: "https://cdn.example/vib-max.png" },
      { id: "a2", name: "NoLogo Card", type: "credit_card", image_url: "not-a-valid-url" },
    ];
    const people = [
      { name: "Lam", label: "Lâm", avatar_url: "https://cdn.example/lam-avatar.png", sheet_url: "https://docs.google.com/spreadsheets/d/lam/edit" },
    ];

    // 1. Draft with person + card image + bill attachment shows ALL THREE cleanly:
    //    person avatar in author.icon_url, uncropped card in thumbnail, bill screenshot in image
    const draftWithPersonAndBill = buildTxnDraftEmbed({
      draft: { amount: 500000, type: "expense", account_name: "Vib Max", person_name: "Lam", cashback_share_percent: 8, notes: "Shopee" },
      approvalId: "appr-logo-1",
      imageUrl: "https://cdn.discordapp.com/attachments/1/2/bill.png",
      accounts,
      people,
    });
    assert.deepEqual(draftWithPersonAndBill.author, { name: "Lâm (Lam)", icon_url: "https://cdn.example/lam-avatar.png" });
    assert.deepEqual(draftWithPersonAndBill.thumbnail, { url: "https://cdn.example/vib-max.png" });
    assert.deepEqual(draftWithPersonAndBill.image, { url: "https://cdn.discordapp.com/attachments/1/2/bill.png" });

    // 2. Draft with no person falls back author to account name WITHOUT circular-cropped icon_url, and keeps card in thumbnail
    const draftNoPerson = buildTxnDraftEmbed({
      draft: { amount: 100000, type: "expense", account_name: "Vib Max", notes: "Cafe" },
      approvalId: "appr-logo-2",
      accounts,
      people,
    });
    assert.deepEqual(draftNoPerson.author, { name: "Vib Max" });
    assert.equal(draftNoPerson.author.icon_url, undefined);
    assert.deepEqual(draftNoPerson.thumbnail, { url: "https://cdn.example/vib-max.png" });
    assert.equal(draftNoPerson.image, undefined);

    // 3. Invalid image_url omits thumbnail cleanly and keeps plain account author name without icon_url
    const draftInvalidLogo = buildTxnDraftEmbed({
      draft: { amount: 100000, type: "expense", account_name: "NoLogo Card", notes: "Test" },
      approvalId: "appr-logo-3",
      accounts,
      people,
    });
    assert.deepEqual(draftInvalidLogo.author, { name: "NoLogo Card" });
    assert.equal(draftInvalidLogo.author.icon_url, undefined);
    assert.equal(draftInvalidLogo.thumbnail, undefined);

    // 4. Receipt (single & batch) places person avatar in author.icon_url, card in thumbnail, and bill in image
    const singleReceipt = buildTxnReceiptEmbed(
      { id: "uuid-1", amount: 500000, type: "expense", executed_account: "Vib Max", person_name: "Lam" },
      { accounts, people },
    );
    assert.deepEqual(singleReceipt.author, { name: "Lâm (Lam)", icon_url: "https://cdn.example/lam-avatar.png" });
    assert.deepEqual(singleReceipt.thumbnail, { url: "https://cdn.example/vib-max.png" });
    assert.equal(singleReceipt.image, undefined);

    const batchReceipt = buildBatchReceiptEmbed(
      {
        count: 2,
        inserted_count: 2,
        results: [
          { index: 0, transaction: { id: "u1", amount: 100000, executed_account: "Vib Max", person_name: "Lam", inserted: true } },
          { index: 1, transaction: { id: "u2", amount: 200000, executed_account: "Vib Max", person_name: "Lam", inserted: true } },
        ],
      },
      { accounts, people, imageUrl: "https://cdn.discordapp.com/attachments/1/2/receipt.png" },
    );
    assert.deepEqual(batchReceipt.author, { name: "Lâm (Lam)", icon_url: "https://cdn.example/lam-avatar.png" });
    assert.deepEqual(batchReceipt.thumbnail, { url: "https://cdn.example/vib-max.png" });
    assert.deepEqual(batchReceipt.image, { url: "https://cdn.discordapp.com/attachments/1/2/receipt.png" });

    // 5. Verify telegram_reads queries include image_url & avatar_url (and listActivePeople falls back safely)
    const executedSql = [];
    const reads = createTelegramReads({
      queryNeon: async (_env, sql) => {
        executedSql.push(sql);
        if (sql.includes("deploy_configs")) throw new Error("no such table: deploy_configs");
        return [];
      },
      queryPrimary: async () => [],
    });
    await reads.listActiveAccounts({});
    await reads.listActivePeople({});
    assert.match(executedSql[0], /image_url/);
    assert.match(executedSql[1], /avatar_url/);
    assert.match(executedSql[2], /avatar_url/);
  });

  test("Task 3 — Confirmed receipt attaches ↩️ Hoàn tác button and discord_undo:<txn_id> deletes txn via ledger", async () => {
    const fixture = await createEd25519Fixture();
    const deletedOps = [];
    const ledger = {
      executeOperation: async (_env, op, args) => {
        deletedOps.push({ op, args });
        return {
          status: "deleted",
          deleted_id: args.txn_id,
          updated_account: {
            account_name: "Vcb Digi",
            type: "bank",
            own_balance: 1000000,
            available_balance: 1000000,
          },
        };
      },
    };
    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      ledger,
    });

    const undoRows = buildUndoButton("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    assert.equal(undoRows[0].components[0].custom_id, "discord_undo:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");

    const undoReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      channel_id: "ch-1",
      member: { user: { id: "u-1" } },
      data: { custom_id: "discord_undo:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
    });
    const undoJson = await (await handler(undoReq, {})).json();
    assert.equal(undoJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.equal(deletedOps.length, 1);
    assert.equal(deletedOps[0].op, "delete_finance_transaction");
    assert.deepEqual(deletedOps[0].args, { txn_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", confirm: true });
    assert.equal(undoJson.data.embeds[0].title, "↩️ Đã hoàn tác giao dịch aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    assert.deepEqual(undoJson.data.components, []);
    assert.match(undoJson.data.embeds[0].fields[0].value, /1\.000\.000 ₫/);
  });

  test("Task 4 — /balance, /debts, /autopay include author.icon_url, progress bars, and 🔄 Làm mới refresh button", async () => {
    assert.equal(buildProgressBar(650000, 1000000), "[████░░] 65%");
    assert.equal(buildProgressBar(0, 1000000), "[░░░░░░] 0%");
    assert.equal(buildProgressBar(1500000, 1000000), "[██████] 100%");
    assert.equal(buildProgressBar(500000, 0), "");

    const refreshRows = buildRefreshButton("balance", "Vib Max");
    assert.equal(refreshRows[0].components[0].custom_id, "discord_refresh:balance:Vib Max");

    const fixture = await createEd25519Fixture();
    let balanceCalls = 0;
    let debtCalls = 0;
    let autopayCalls = 0;
    const reads = {
      listActiveAccounts: async () => [
        { id: "a1", name: "Vib Max", type: "credit_card", image_url: "https://cdn.example/vib-max.png" },
      ],
      getBalances: async () => {
        balanceCalls++;
        return [
          {
            account_name: "Vib Max",
            type: "credit_card",
            available_balance: 220000000,
            utilized_debt: 180000000,
            effective_credit_limit: 400000000,
            spent_amount: 6500000,
            min_spend_required: 10000000,
            est_cashback: 650000,
            max_cashback_cap: 1000000,
            remaining_cb_cap: 350000,
          },
        ];
      },
      getOpenDebts: async (_env, person) => {
        debtCalls++;
        return [
          {
            person_name: person || "Lam",
            debt_cycle_tag: "2026-12",
            total_original: 1000000,
            total_cashback: 80000,
            total_final_price: 920000,
            total_repaid: 598000,
            net_debt: 322000,
            avatar_url: "https://cdn.example/lam.png",
          },
        ];
      },
    };
    const autopay = {
      formatAutopayOverviewCard: async (_env, cycleMonth, opts) => {
        autopayCalls++;
        return { text: `Auto-Pay #${autopayCalls} ${cycleMonth || "cur"} (${opts.clusterFilter || "all"})` };
      },
    };
    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      autopay,
      getVnDateParts: () => ({ isoDate: "2026-12-12" }),
    });

    // 1. /balance single card -> uncropped thumbnail + plain author name (no circular crop) + CB & Min progress bars + refresh button
    const balReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      data: { name: "balance", options: [{ name: "account", value: "Vib Max" }] },
    });
    const balJson = await (await handler(balReq, {})).json();
    assert.deepEqual(balJson.data.embeds[0].author, { name: "Vib Max" });
    assert.deepEqual(balJson.data.embeds[0].thumbnail, { url: "https://cdn.example/vib-max.png" });
    assert.match(balJson.data.embeds[0].fields[0].value, /CB `\[████░░\] 65%`/);
    assert.match(balJson.data.embeds[0].fields[0].value, /Min `\[████░░\] 65%`/);
    assert.equal(balJson.data.components[0].components[0].custom_id, "discord_refresh:balance:Vib Max");

    // 2. Clicking 🔄 Làm mới on /balance returns UPDATE_MESSAGE (type 7)
    const balRefreshReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      data: { custom_id: "discord_refresh:balance:Vib Max" },
    });
    const balRefreshJson = await (await handler(balRefreshReq, {})).json();
    assert.equal(balRefreshJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.equal(balanceCalls, 2);

    // 3. /debts single person -> author/thumbnail + repayment progress bar + refresh button
    const debtReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      data: { name: "debts", options: [{ name: "person", value: "Lam" }] },
    });
    const debtJson = await (await handler(debtReq, {})).json();
    assert.deepEqual(debtJson.data.embeds[0].author, { name: "Lam", icon_url: "https://cdn.example/lam.png" });
    assert.deepEqual(debtJson.data.embeds[0].thumbnail, { url: "https://cdn.example/lam.png" });
    assert.match(debtJson.data.embeds[0].fields[0].value, /Trả `\[████░░\] 65%`/);
    assert.equal(debtJson.data.components[0].components[0].custom_id, "discord_refresh:debts:Lam");

    const debtRefreshReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      data: { custom_id: "discord_refresh:debts:Lam" },
    });
    const debtRefreshJson = await (await handler(debtRefreshReq, {})).json();
    assert.equal(debtRefreshJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.equal(debtCalls, 2);

    // 4. /autopay -> refresh button & UPDATE_MESSAGE on click
    const apReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      data: { name: "autopay", options: [{ name: "cycle", value: "2026-12" }, { name: "cluster", value: "VIB" }] },
    });
    const apJson = await (await handler(apReq, {})).json();
    assert.equal(apJson.data.components[0].components[0].custom_id, "discord_refresh:autopay:2026-12|VIB");

    const apRefreshReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      data: { custom_id: "discord_refresh:autopay:2026-12|VIB" },
    });
    const apRefreshJson = await (await handler(apRefreshReq, {})).json();
    assert.equal(apRefreshJson.type, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    assert.equal(autopayCalls, 2);
    assert.match(apRefreshJson.data.embeds[0].description, /Auto-Pay #2 2026-12 \(VIB\)/);
  });

  test("Regression — /txn image with prompt 'Txn thẻ Max cho Lâm, back 8%' works across ALL string options and keeps 👤 Người mượn even when account is unresolved", async () => {
    const txnCmd = DISCORD_SLASH_COMMANDS.find((c) => c.name === "txn");
    const optNames = txnCmd.options.map((o) => o.name);
    assert.ok(optNames.includes("image"), "/txn must include image option");
    assert.ok(optNames.includes("note"), "/txn must include note option");
    assert.ok(optNames.includes("prompt"), "/txn must include prompt option");

    const fixture = await createEd25519Fixture();
    const activeAccounts = [
      { id: "acc-vpb", name: "VPBank", type: "bank" },
      { id: "acc-max", name: "Vib Max", type: "credit_card", image_url: "https://cdn.example/vib-max.png" },
      { id: "acc-super", name: "VIB Super Card", type: "credit_card" },
    ];
    const activePeople = [
      { name: "Lam", label: "Lâm", sheet_url: "https://docs.google.com/spreadsheets/d/lam-sheet" },
      { name: "Tuan", label: "Tuấn" },
    ];
    const categories = [
      { id: "cat-1", name: "Online Shopping", type: "expense" },
      { id: "cat-2", name: "Uncategorized", type: "expense" },
    ];
    const fiveShopeeTxns = [
      { amount: 120000, notes: "Shopee Đơn 1", shop_source: "Shopee", occurred_at: "15:30" },
      { amount: 250000, notes: "Shopee Đơn 2", shop_source: "Shopee", occurred_at: "15:32" },
      { amount: 80000, notes: "Shopee Đơn 3", shop_source: "Shopee", occurred_at: "15:34" },
      { amount: 350000, notes: "Shopee Đơn 4", shop_source: "Shopee", occurred_at: "15:36" },
      { amount: 200000, notes: "Shopee Đơn 5", shop_source: "Shopee", occurred_at: "15:39" },
    ]; // Total = 1,000,000 -> Back 8% -> Final = 920,000 ₫

    const editedPayloads = [];
    const waitTasks = [];
    let issueSeq = 0;

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads: {
        listActiveAccounts: async () => activeAccounts,
        listCategories: async () => categories,
        listActivePeople: async () => activePeople,
      },
      approvals: {
        issue: async (_env, sessionKey, action) => ({
          id: `appr-reg-${++issueSeq}`,
          chat: sessionKey,
          ...action,
        }),
      },
      sessions: {
        loadTgSession: async () => ({ history: [] }),
        saveTgSession: async () => {},
      },
      parseImageDraft: async (_env, { text }) => ({
        kind: "transaction",
        type: "expense",
        transactions: fiveShopeeTxns,
        raw_text: text || "",
        _vision: { provider: "gemini", model: "gemini-2.5-flash", latencyMs: 1200 },
      }),
      discordClient: {
        editInteractionResponse: async (_env, _appId, _token, payload) => {
          editedPayloads.push(payload);
          return { ok: true };
        },
      },
      fetch: async () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      }),
      getVnDateParts: () => ({ isoDate: "2026-12-12" }),
    });

    const promptValue = "Txn thẻ Max cho Lâm, back 8%";
    const stringOptionFields = ["note", "prompt", "text", "notes", "description", "account", "person"];

    for (const fieldName of stringOptionFields) {
      editedPayloads.length = 0;
      waitTasks.length = 0;
      const req = await signedInteractionRequest(fixture, {
        type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
        application_id: "app-reg",
        token: `tok-${fieldName}`,
        channel_id: "ch-reg",
        member: { user: { id: "u-reg" } },
        data: {
          name: "txn",
          options: [
            { name: "image", type: 11, value: "att-5" },
            { name: fieldName, type: 3, value: promptValue },
          ],
          resolved: {
            attachments: {
              "att-5": {
                id: "att-5",
                url: "https://cdn.discordapp.com/attachments/1/2/shopee5.jpg",
                content_type: "image/jpeg",
                filename: "shopee5.jpg",
                size: 51200,
              },
            },
          },
        },
      });
      const res = await handler(req, {}, { waitUntil: (p) => waitTasks.push(p) });
      const ack = await res.json();
      assert.equal(ack.type, DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
      await Promise.all(waitTasks);

      assert.equal(editedPayloads.length, 1, `Expected 1 edited payload for option '${fieldName}'`);
      const payload = editedPayloads[0];
      const embed = payload.embeds[0];

      assert.match(embed.description, /💬 Prompt: Txn thẻ Max cho Lâm, back 8%/, `Prompt echo missing for '${fieldName}'`);

      const accountField = embed.fields.find((f) => f.name === "Tài khoản / Thẻ");
      assert.equal(accountField?.value, "**Vib Max**", `Vib Max not resolved for '${fieldName}'`);

      const personField = embed.fields.find((f) => f.name === "👤 Người mượn");
      assert.ok(personField, `👤 Người mượn missing for '${fieldName}'`);
      assert.match(personField.value, /Lâm \(Lam\)/, `Lam missing for '${fieldName}'`);
      assert.match(personField.value, /Back \*\*8%\*\*/, `Back 8% missing for '${fieldName}'`);
      assert.match(personField.value, /Final: \*\*920\.000 ₫\*\*/, `Final Price missing for '${fieldName}'`);

      const confirmBtn = payload.components[0].components[0];
      assert.equal(confirmBtn.label, "Xác nhận lưu 5 đơn", `Button label mismatch for '${fieldName}'`);
      assert.ok(!confirmBtn.disabled, `Confirm button should be enabled for '${fieldName}'`);
    }

    // Unresolved account STILL echoes 💬 Prompt and displays 👤 Người mượn + Back 8% + Final Price on BOTH single & batch
    const unresolvedBatchEmbed = buildBatchDraftEmbed({
      items: fiveShopeeTxns.map((it) => ({
        ...it,
        account_name: "(chưa khớp Live DB)",
        person_name: "Lam",
        cashback_share_percent: 8,
        is_sync_sheet: true,
      })),
      approvalId: "appr-unres-batch",
      userPrompt: "Đơn Shopee cho Lâm, back 8%",
      people: activePeople,
      accounts: activeAccounts,
    });
    assert.match(unresolvedBatchEmbed.description, /💬 Prompt: Đơn Shopee cho Lâm, back 8%/);
    const unresBatchPerson = unresolvedBatchEmbed.fields.find((f) => f.name === "👤 Người mượn");
    assert.ok(unresBatchPerson);
    assert.match(unresBatchPerson.value, /Lâm \(Lam\).*Back \*\*8%\*\*.*Final: \*\*920\.000 ₫\*\*/);

    const unresolvedSingleEmbed = buildTxnDraftEmbed({
      draft: {
        type: "expense",
        amount: 500000,
        account_name: "(chưa khớp Live DB)",
        notes: "Shopee đơn lẻ",
        person_name: "Lam",
        cashback_share_percent: 8,
        is_sync_sheet: true,
      },
      preview: null,
      approvalId: "appr-unres-single",
      userPrompt: "Đơn lẻ cho Lâm, back 8%",
      people: activePeople,
      accounts: activeAccounts,
    });
    assert.match(unresolvedSingleEmbed.description, /💬 Prompt: Đơn lẻ cho Lâm, back 8%/);
    const unresSinglePerson = unresolvedSingleEmbed.fields.find((f) => f.name === "👤 Người mượn");
    assert.ok(unresSinglePerson);
    assert.match(unresSinglePerson.value, /Lâm \(Lam\).*Back \*\*8%\*\*.*Final: \*\*460\.000 ₫\*\*/);
  });

  test("fetchRecentChannelMessages calls Discord REST GET with Bot auth and fails safe to []", async () => {
    const calls = [];
    const client = createDiscordClient({
      config: {
        discordBotToken: (env) => env.DISCORD_BOT_TOKEN || null,
        sensitiveValues: (env) => [env.DISCORD_BOT_TOKEN].filter(Boolean),
      },
      fetch: async (url, init) => {
        calls.push({ url, method: init.method, auth: init.headers?.Authorization });
        if (url.includes("ch-err")) {
          return new Response(JSON.stringify({ message: "Missing Access" }), { status: 403 });
        }
        if (url.includes("ch-throw")) {
          throw new Error("network reset");
        }
        return new Response(JSON.stringify([{ id: "m1", content: "hi" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    const okMsgs = await client.fetchRecentChannelMessages({ DISCORD_BOT_TOKEN: "bot-secret-tok" }, "ch-123", 5);
    assert.equal(okMsgs.length, 1);
    assert.equal(okMsgs[0].id, "m1");
    assert.equal(calls[0].url, "https://discord.com/api/v10/channels/ch-123/messages?limit=5");
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].auth, "Bot bot-secret-tok");

    // Fail-safe on missing token, HTTP error, and network throw
    assert.deepEqual(await client.fetchRecentChannelMessages({}, "ch-123", 5), []);
    assert.deepEqual(await client.fetchRecentChannelMessages({ DISCORD_BOT_TOKEN: "bot-secret-tok" }, "ch-err", 5), []);
    assert.deepEqual(await client.fetchRecentChannelMessages({ DISCORD_BOT_TOKEN: "bot-secret-tok" }, "ch-throw", 5), []);
  });

  test("Bare /txn and /txn image:<only> auto-read recent user message (<5m) while ignoring bots, other users, and >5m messages", async () => {
    const fixture = await createEd25519Fixture();
    const activeAccounts = [
      { id: "acc-max", name: "Vib Max", type: "credit_card", account_number: null, notes: null, image_url: "https://cdn.example/vib-max.png" },
      { id: "acc-vpb", name: "VPBank", type: "bank", account_number: null, notes: null },
    ];
    const activePeople = [
      { name: "Lam", label: "Lâm", sheet_url: "https://docs.google.com/spreadsheets/d/lam/edit" },
    ];
    const categories = [
      { id: "c-shop", name: "Online Shopping", type: "expense" },
      { id: "c-uncat", name: "Uncategorized", type: "expense" },
    ];
    const fiveShopeeTxns = [
      { amount: 520190, notes: "Shopee đơn 1", category_name: "Online Shopping", shop_source: "Shopee" },
      { amount: 520190, notes: "Shopee đơn 2", category_name: "Online Shopping", shop_source: "Shopee" },
      { amount: 520190, notes: "Shopee đơn 3", category_name: "Online Shopping", shop_source: "Shopee" },
      { amount: 520190, notes: "Shopee đơn 4", category_name: "Online Shopping", shop_source: "Shopee" },
      { amount: 520192, notes: "Shopee đơn 5", category_name: "Online Shopping", shop_source: "Shopee" },
    ];

    const reads = {
      listActiveAccounts: async () => activeAccounts,
      listCategories: async () => categories,
      listActivePeople: async () => activePeople,
      findAccountsByNumberDigits: async () => [],
    };
    const approvals = {
      issue: async (_env, sessionKey, action) => ({
        id: "appr-autoread-1",
        chat: sessionKey,
        ...action,
        reviewed: { transaction: action.draft || action.args?.transactions?.[0] },
      }),
    };
    const fetchedImageUrls = [];
    const fakeFetch = async (url) => {
      fetchedImageUrls.push(url);
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    };
    const parseImageDraft = async (_env, { text }) => ({
      kind: "transaction",
      type: "expense",
      notes: "Shopee batch",
      raw_text: `Shopee 5 đơn | ${text || ""}`,
      transactions: fiveShopeeTxns,
      _vision: { provider: "nvidia", model: "nemotron-vl", latencyMs: 1200 },
    });

    const nowMs = Date.now();
    const recentIso = new Date(nowMs - 60_000).toISOString();
    const staleIso = new Date(nowMs - 6 * 60_000).toISOString();

    let mockRecentMessages = [];
    const editedPayloads = [];
    const discordClient = {
      fetchRecentChannelMessages: async () => mockRecentMessages,
      editInteractionResponse: async (_env, _appId, _token, payload) => {
        editedPayloads.push(payload);
        return { ok: true };
      },
    };

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      approvals,
      parseImageDraft,
      discordClient,
      fetch: fakeFetch,
    });

    // Case 1: Bare /txn (zero options) auto-reads user's recent message with image + "Txn thẻ Max cho Lâm, back 8%"
    mockRecentMessages = [
      {
        id: "m-bot",
        author: { id: "u-auto", bot: true },
        timestamp: recentIso,
        content: "Bot noise",
        attachments: [],
      },
      {
        id: "m-other",
        author: { id: "u-other", bot: false },
        timestamp: recentIso,
        content: "Other user text",
        attachments: [{ id: "att-o", url: "https://cdn.discordapp.com/attachments/1/2/other.png", content_type: "image/png", filename: "other.png" }],
      },
      {
        id: "m-user",
        author: { id: "u-auto", bot: false },
        timestamp: recentIso,
        content: "Txn thẻ Max cho Lâm, back 8%",
        attachments: [{ id: "att-u", url: "https://cdn.discordapp.com/attachments/1/2/shopee5.png", content_type: "image/png", filename: "shopee5.png", size: 50000 }],
      },
    ];

    const waitTasks1 = [];
    const bareReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      application_id: "app-auto",
      token: "tok-bare",
      channel_id: "ch-submit-txn",
      member: { user: { id: "u-auto" } },
      data: { name: "txn", options: [] },
    });
    const bareAck = await (await handler(bareReq, {}, { waitUntil: (p) => waitTasks1.push(p) })).json();
    assert.equal(bareAck.type, DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
    await Promise.all(waitTasks1);

    assert.equal(editedPayloads.length, 1);
    assert.equal(fetchedImageUrls[0], "https://cdn.discordapp.com/attachments/1/2/shopee5.png");
    const bareEmbed = editedPayloads[0].embeds[0];
    assert.match(bareEmbed.description, /💬 Prompt: Txn thẻ Max cho Lâm, back 8%/);
    assert.equal(bareEmbed.fields.find((f) => f.name === "Tài khoản / Thẻ")?.value, "**Vib Max**");
    assert.match(bareEmbed.fields.find((f) => f.name === "👤 Người mượn")?.value || "", /Lâm \(Lam\).*Back \*\*8%\*\*/);
    assert.equal(editedPayloads[0].components[0].components[0].label, "Xác nhận lưu 5 đơn");
    assert.equal(editedPayloads[0].components[0].components[0].disabled, undefined);

    // Case 2: /txn image:<img only> auto-reads "Txn thẻ Max cho Lâm, back 8%" from user's recent message right above
    editedPayloads.length = 0;
    fetchedImageUrls.length = 0;
    mockRecentMessages = [
      {
        id: "m-text-only",
        author: { id: "u-auto", bot: false },
        timestamp: recentIso,
        content: "Txn thẻ Max cho Lâm, back 8%",
        attachments: [],
      },
    ];
    const waitTasks2 = [];
    const imgOnlyReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      application_id: "app-auto",
      token: "tok-img-only",
      channel_id: "ch-submit-txn",
      member: { user: { id: "u-auto" } },
      data: {
        name: "txn",
        options: [{ name: "image", type: 11, value: "att-explicit" }],
        resolved: {
          attachments: {
            "att-explicit": {
              id: "att-explicit",
              url: "https://cdn.discordapp.com/attachments/1/2/explicit.jpg",
              content_type: "image/jpeg",
              filename: "explicit.jpg",
              size: 40000,
            },
          },
        },
      },
    });
    const imgOnlyAck = await (await handler(imgOnlyReq, {}, { waitUntil: (p) => waitTasks2.push(p) })).json();
    assert.equal(imgOnlyAck.type, DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
    await Promise.all(waitTasks2);

    assert.equal(editedPayloads.length, 1);
    assert.equal(fetchedImageUrls[0], "https://cdn.discordapp.com/attachments/1/2/explicit.jpg");
    const imgOnlyEmbed = editedPayloads[0].embeds[0];
    assert.match(imgOnlyEmbed.description, /💬 Prompt: Txn thẻ Max cho Lâm, back 8%/);
    assert.equal(imgOnlyEmbed.fields.find((f) => f.name === "Tài khoản / Thẻ")?.value, "**Vib Max**");
    assert.match(imgOnlyEmbed.fields.find((f) => f.name === "👤 Người mượn")?.value || "", /Lâm \(Lam\).*Back \*\*8%\*\*/);

    // Case 3: Ignores bot messages, other users' messages, and messages older than 5 minutes (>300s)
    editedPayloads.length = 0;
    mockRecentMessages = [
      {
        id: "m-bot-2",
        author: { id: "u-auto", bot: true },
        timestamp: recentIso,
        content: "Txn thẻ Max cho Lâm, back 8%",
        attachments: [{ id: "att-b", url: "https://cdn.discordapp.com/attachments/1/2/bot.png", content_type: "image/png" }],
      },
      {
        id: "m-other-2",
        author: { id: "u-stranger", bot: false },
        timestamp: recentIso,
        content: "Txn thẻ Max cho Lâm, back 8%",
        attachments: [{ id: "att-s", url: "https://cdn.discordapp.com/attachments/1/2/stranger.png", content_type: "image/png" }],
      },
      {
        id: "m-stale",
        author: { id: "u-auto", bot: false },
        timestamp: staleIso,
        content: "Txn thẻ Max cho Lâm, back 8%",
        attachments: [{ id: "att-old", url: "https://cdn.discordapp.com/attachments/1/2/stale.png", content_type: "image/png" }],
      },
    ];
    const ignoredReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      application_id: "app-auto",
      token: "tok-ignored",
      channel_id: "ch-submit-txn",
      member: { user: { id: "u-auto" } },
      data: { name: "txn", options: [] },
    });
    const ignoredJson = await (await handler(ignoredReq, {})).json();
    assert.equal(ignoredJson.type, DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE);
    assert.equal(ignoredJson.data.flags, DISCORD_MESSAGE_FLAGS.EPHEMERAL);
    assert.match(ignoredJson.data.embeds[0].description, /Thiếu thông tin hợp lệ/);
  });

  test("Deferred ACK (type 6 DEFERRED_UPDATE_MESSAGE) on confirm, batch confirm, undo, select menus, and modal submit edits original message via ctx.waitUntil", async () => {
    const fixture = await createEd25519Fixture();
    const store = new Map();
    const editedPayloads = [];
    let issueSeq = 0;

    const accounts = [
      { id: "acc-max", name: "Vib Max", type: "credit_card", image_url: "https://cdn.example/vib-max.png" },
      { id: "acc-vcb", name: "Vcb Digi", type: "bank", image_url: "https://cdn.example/vcb-digi.png" },
    ];
    const people = [
      { name: "Lam", label: "Lâm", avatar_url: "https://cdn.example/lam-avatar.png", sheet_url: "https://docs.google.com/spreadsheets/d/lam/edit" },
    ];
    const categories = [
      { id: "c1", name: "Online Shopping", type: "expense" },
      { id: "c2", name: "Food & Dining", type: "expense" },
    ];

    const approvals = {
      issue: async (_env, sessionKey, action) => ({
        id: `appr-def-${++issueSeq}`,
        chat: sessionKey,
        ...action,
        reviewed: { transaction: action.draft || action.args?.transactions?.[0] },
      }),
      inspect: async (_env, sessionKey, id, type) => {
        const pending = store.get(sessionKey);
        if (!pending || pending.id !== id || pending.type !== type) throw new Error("Approval expired");
        return pending;
      },
      replace: async (_env, sessionKey, _oldPending, nextPending) => {
        if (nextPending) store.set(sessionKey, nextPending);
        else store.delete(sessionKey);
      },
      confirm: async (_env, sessionKey, pending) => {
        store.delete(sessionKey);
        if (pending.type === "submit_batch") {
          return {
            count: pending.args.transactions.length,
            inserted_count: pending.args.transactions.length,
            results: pending.args.transactions.map((t, idx) => ({
              index: idx,
              transaction: { id: `uuid-batch-${idx + 1}`, ...t, executed_account: t.account_name, inserted: true },
            })),
            updated_accounts: [{ account_name: "Vib Max", type: "credit_card", available_balance: 200000000, utilized_debt: 200000000, effective_credit_limit: 400000000 }],
          };
        }
        return {
          id: "uuid-single-deferred-1",
          ...pending.draft,
          executed_account: pending.draft.account_name,
          updated_account: { account_name: pending.draft.account_name, type: "credit_card", available_balance: 200000000, utilized_debt: 200000000, effective_credit_limit: 400000000 },
        };
      },
    };
    const ledger = {
      executeOperation: async (_env, op, args) => ({
        status: "deleted",
        deleted_id: args.txn_id,
        updated_account: { account_name: "Vib Max", type: "credit_card", available_balance: 200500000, utilized_debt: 199500000, effective_credit_limit: 400000000 },
      }),
    };
    const discordClient = {
      editInteractionResponse: async (_env, appId, token, payload) => {
        editedPayloads.push({ appId, token, payload });
        return { ok: true };
      },
    };
    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads: {
        listActiveAccounts: async () => accounts,
        listActivePeople: async () => people,
        listCategories: async () => categories,
      },
      approvals,
      ledger,
      discordClient,
    });

    const sessionKey = "discord:ch-def:u-def";
    const baseCtx = { application_id: "app-def", channel_id: "ch-def", member: { user: { id: "u-def" } } };

    // 1. discord_draft_acc: returns type 6 immediately & edits via waitUntil
    store.set(sessionKey, {
      id: "appr-def-1",
      type: "submit_draft",
      draft: { type: "expense", amount: 500000, account_name: "Vcb Digi", person_name: "Lam", notes: "Shopee" },
      imageUrl: "https://cdn.discordapp.com/attachments/1/2/bill.png",
    });
    const wait1 = [];
    const accReq = await signedInteractionRequest(fixture, {
      ...baseCtx,
      token: "tok-acc",
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      data: { component_type: 3, custom_id: "discord_draft_acc:appr-def-1", values: ["Vib Max"] },
    });
    const accRes = await (await handler(accReq, {}, { waitUntil: (p) => wait1.push(p) })).json();
    assert.deepEqual(accRes, { type: DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE });
    assert.equal(wait1.length, 1);
    await Promise.all(wait1);
    assert.equal(editedPayloads.length, 1);
    assert.equal(editedPayloads[0].token, "tok-acc");
    assert.deepEqual(editedPayloads[0].payload.embeds[0].thumbnail, { url: "https://cdn.example/vib-max.png" });
    assert.deepEqual(editedPayloads[0].payload.embeds[0].author, { name: "Lâm (Lam)", icon_url: "https://cdn.example/lam-avatar.png" });
    assert.deepEqual(editedPayloads[0].payload.embeds[0].image, { url: "https://cdn.discordapp.com/attachments/1/2/bill.png" });

    // 2. discord_draft_cat: returns type 6 immediately & edits via waitUntil
    const nextIdAfterAcc = store.get(sessionKey).id;
    const wait2 = [];
    const catReq = await signedInteractionRequest(fixture, {
      ...baseCtx,
      token: "tok-cat",
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      data: { component_type: 3, custom_id: `discord_draft_cat:${nextIdAfterAcc}`, values: ["Online Shopping"] },
    });
    const catRes = await (await handler(catReq, {}, { waitUntil: (p) => wait2.push(p) })).json();
    assert.deepEqual(catRes, { type: DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE });
    await Promise.all(wait2);
    assert.equal(editedPayloads.length, 2);
    assert.equal(editedPayloads[1].token, "tok-cat");

    // 3. Modal submit (type 5) returns type 6 immediately & edits via waitUntil
    const nextIdAfterCat = store.get(sessionKey).id;
    const wait3 = [];
    const modalReq = await signedInteractionRequest(fixture, {
      ...baseCtx,
      token: "tok-modal",
      type: DISCORD_INTERACTION_TYPE.MODAL_SUBMIT,
      data: {
        custom_id: `discord_draft_modal:${nextIdAfterCat}`,
        components: [
          { type: 1, components: [{ type: 4, custom_id: "account", value: "max" }] },
          { type: 1, components: [{ type: 4, custom_id: "person_cb", value: "Lam 8%" }] },
          { type: 1, components: [{ type: 4, custom_id: "notes", value: "Shopee updated" }] },
        ],
      },
    });
    const modalRes = await (await handler(modalReq, {}, { waitUntil: (p) => wait3.push(p) })).json();
    assert.deepEqual(modalRes, { type: DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE });
    await Promise.all(wait3);
    assert.equal(editedPayloads.length, 3);
    assert.equal(editedPayloads[2].token, "tok-modal");

    // 4. discord_draft_ok: returns type 6 immediately & edits with UUID receipt + Undo button
    const nextIdAfterModal = store.get(sessionKey).id;
    const wait4 = [];
    const okReq = await signedInteractionRequest(fixture, {
      ...baseCtx,
      token: "tok-ok",
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      data: { custom_id: `discord_draft_ok:${nextIdAfterModal}` },
    });
    const okRes = await (await handler(okReq, {}, { waitUntil: (p) => wait4.push(p) })).json();
    assert.deepEqual(okRes, { type: DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE });
    await Promise.all(wait4);
    assert.equal(editedPayloads.length, 4);
    assert.equal(editedPayloads[3].token, "tok-ok");
    assert.match(editedPayloads[3].payload.embeds[0].fields[0].value, /uuid-single-deferred-1/);
    assert.equal(editedPayloads[3].payload.components[0].components[0].custom_id, "discord_undo:uuid-single-deferred-1");

    // 5. discord_undo: returns type 6 immediately & edits with undo confirmation
    const wait5 = [];
    const undoReq = await signedInteractionRequest(fixture, {
      ...baseCtx,
      token: "tok-undo",
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      data: { custom_id: "discord_undo:uuid-single-deferred-1" },
    });
    const undoRes = await (await handler(undoReq, {}, { waitUntil: (p) => wait5.push(p) })).json();
    assert.deepEqual(undoRes, { type: DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE });
    await Promise.all(wait5);
    assert.equal(editedPayloads.length, 5);
    assert.equal(editedPayloads[4].token, "tok-undo");
    assert.match(editedPayloads[4].payload.embeds[0].title, /Đã hoàn tác giao dịch uuid-single-deferred-1/);
    assert.deepEqual(editedPayloads[4].payload.components, []);

    // 6. discord_batch_ok: returns type 6 immediately & edits with batch receipt embed
    store.set(sessionKey, {
      id: "appr-batch-def-1",
      type: "submit_batch",
      args: {
        transactions: [
          { type: "expense", amount: 100000, account_name: "Vib Max", person_name: "Lam", notes: "Đơn 1" },
          { type: "expense", amount: 200000, account_name: "Vib Max", person_name: "Lam", notes: "Đơn 2" },
        ],
      },
      imageUrl: "https://cdn.discordapp.com/attachments/1/2/batch-bill.png",
    });
    const wait6 = [];
    const batchOkReq = await signedInteractionRequest(fixture, {
      ...baseCtx,
      token: "tok-batch-ok",
      type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
      data: { custom_id: "discord_batch_ok:appr-batch-def-1" },
    });
    const batchOkRes = await (await handler(batchOkReq, {}, { waitUntil: (p) => wait6.push(p) })).json();
    assert.deepEqual(batchOkRes, { type: DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE });
    await Promise.all(wait6);
    assert.equal(editedPayloads.length, 6);
    assert.equal(editedPayloads[5].token, "tok-batch-ok");
    assert.match(editedPayloads[5].payload.embeds[0].title, /2\/2 giao dịch/);
    assert.deepEqual(editedPayloads[5].payload.embeds[0].thumbnail, { url: "https://cdn.example/vib-max.png" });
    assert.deepEqual(editedPayloads[5].payload.embeds[0].author, { name: "Lâm (Lam)", icon_url: "https://cdn.example/lam-avatar.png" });
    assert.deepEqual(editedPayloads[5].payload.embeds[0].image, { url: "https://cdn.discordapp.com/attachments/1/2/batch-bill.png" });
  });

  test("Regression — prompt directives never leak into notes, and Shopee/TikTok sets shop_source + Online Shopping without ever using Vib Max as shop", async () => {
    const accounts = [
      { id: "a1", name: "Vib Max", type: "credit_card", image_url: "https://cdn.example/vib-max.png" },
      { id: "a2", name: "VPBank", type: "bank" },
    ];
    const categories = [
      { id: "c1", name: "Online Shopping", type: "expense" },
      { id: "c2", name: "Shopping", type: "expense" },
      { id: "c3", name: "Food & Dining", type: "expense" },
    ];
    const people = [{ name: "Lam", label: "Lâm" }];

    // (a) Unit tests for stripPromptDirectives
    assert.equal(stripPromptDirectives("thẻ Max cho Lâm, back 8%", { accountName: "Vib Max", personName: "Lam", accounts, people }), "");
    assert.equal(stripPromptDirectives("Txn thẻ Max cho Lâm, back 8%", { accountName: "Vib Max", personName: "Lam", accounts, people }), "");
    assert.equal(stripPromptDirectives("Shopee thẻ Max cho Lâm, cb 8%", { accountName: "Vib Max", personName: "Lam", accounts, people }), "Shopee");
    assert.equal(stripPromptDirectives("Mua bàn phím thẻ Max cho Lâm, hoàn 8%", { accountName: "Vib Max", personName: "Lam", accounts, people }), "Mua bàn phím");

    // (b) Unit tests for resolveShopSource
    assert.equal(resolveShopSource("Đơn Shopee 12.993.750", "Vib Max", accounts), "Shopee");
    assert.equal(resolveShopSource("Thanh toán TikTok Shop 450k", "Vib Max", accounts), "TikTok");
    assert.equal(resolveShopSource("Giao dịch thẻ Vib Max", "Vib Max", accounts), "");
    assert.equal(resolveShopSource("Mua cho bé", "", accounts), "");
    assert.equal(resolveShopSource("BeFood đặt đồ ăn", "", accounts), "Be");

    // (c) End-to-end /txn image with prompt "thẻ Max cho Lâm, back 8%" & Vision notes "Shopee" + bad shop_source "Vib Max"
    const fixture = await createEd25519Fixture();
    const issuedDrafts = [];
    const reads = {
      listActiveAccounts: async () => accounts,
      listCategories: async () => categories,
      listActivePeople: async () => people,
    };
    const approvals = {
      issue: async (_env, sessionKey, action) => {
        issuedDrafts.push(action.draft || action.args?.transactions);
        return { id: `appr-hygiene-${issuedDrafts.length}`, chat: sessionKey, ...action, reviewed: { transaction: action.draft || {} } };
      },
    };
    const fakeFetch = async () => new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "Content-Type": "image/png" },
    });

    const singleHandler = createDiscordInteractions({
      config: { discordPublicKey: () => fixture.publicKeyHex, sensitiveValues: () => [] },
      reads,
      approvals,
      parseImageDraft: async () => ({
        kind: "transaction",
        type: "expense",
        amount: 12_993_750,
        notes: "Shopee",
        shop_source: "Vib Max",
      }),
      fetch: fakeFetch,
    });

    const singleReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-hyg",
      member: { user: { id: "u-1" } },
      data: {
        name: "txn",
        options: [
          { name: "image", value: "att-hyg-1" },
          { name: "prompt", value: "thẻ Max cho Lâm, back 8%" },
        ],
        resolved: {
          attachments: {
            "att-hyg-1": {
              id: "att-hyg-1",
              filename: "shopee.png",
              content_type: "image/png",
              url: "https://cdn.discordapp.com/attachments/1/2/shopee.png",
            },
          },
        },
      },
    });
    const singleRes = await singleHandler(singleReq, {});
    assert.equal(singleRes.status, 200);
    assert.equal(issuedDrafts[0].notes, "Shopee");
    assert.equal(issuedDrafts[0].shop_source, "Shopee");
    assert.equal(issuedDrafts[0].category_name, "Online Shopping");
    assert.equal(issuedDrafts[0].account_name, "Vib Max");
    assert.equal(issuedDrafts[0].person_name, "Lam");
    assert.equal(issuedDrafts[0].cashback_share_percent, 8);

    // (d) End-to-end /txn text with TikTok + prompt directives
    const textReq = await signedInteractionRequest(fixture, {
      type: DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND,
      channel_id: "ch-hyg",
      member: { user: { id: "u-1" } },
      data: {
        name: "txn",
        options: [
          { name: "amount", value: 450_000 },
          { name: "prompt", value: "TikTok thẻ Max cho Lâm, back 8%" },
        ],
      },
    });
    const textRes = await singleHandler(textReq, {});
    assert.equal(textRes.status, 200);
    assert.equal(issuedDrafts[1].notes, "TikTok");
    assert.equal(issuedDrafts[1].shop_source, "TikTok");
    assert.equal(issuedDrafts[1].category_name, "Online Shopping");
    assert.equal(issuedDrafts[1].account_name, "Vib Max");
    assert.equal(issuedDrafts[1].person_name, "Lam");
    assert.equal(issuedDrafts[1].cashback_share_percent, 8);
  });

  test("UX Upgrades — 🛍️ Cửa hàng with shop icons on Draft & Receipt embeds, and 4-input modal parses 7% / 80k / 0", async () => {
    assert.equal(formatShopWithIcon("Shopee"), "🧡 Shopee");
    assert.equal(formatShopWithIcon("TikTok"), "🎵 TikTok");
    assert.equal(formatShopWithIcon("Lazada"), "💙 Lazada");
    assert.equal(formatShopWithIcon("Tiki"), "🛒 Tiki");
    assert.equal(formatShopWithIcon("Grab"), "💚 Grab");
    assert.equal(formatShopWithIcon("Be"), "💛 Be");
    assert.equal(formatShopWithIcon("Xanh SM"), "🩵 Xanh SM");
    assert.equal(formatShopWithIcon("Highlands Coffee"), "🛍️ Highlands Coffee");

    assert.deepEqual(parseBackInput("7%"), { cashback_share_percent: 7, cashback_share_fixed: 0 });
    assert.deepEqual(parseBackInput("7"), { cashback_share_percent: 7, cashback_share_fixed: 0 });
    assert.deepEqual(parseBackInput("80k"), { cashback_share_percent: 0, cashback_share_fixed: 80000 });
    assert.deepEqual(parseBackInput("80000"), { cashback_share_percent: 0, cashback_share_fixed: 80000 });
    assert.deepEqual(parseBackInput("0"), { cashback_share_percent: 0, cashback_share_fixed: 0 });
    assert.deepEqual(parseBackInput(""), { cashback_share_percent: 0, cashback_share_fixed: 0 });

    const people = [{ name: "Lam", label: "Lâm", sheet_url: "https://docs.google.com/spreadsheets/d/lam/edit" }];
    assert.deepEqual(parseModalPersonAndBack({ person: "Lâm", back: "80k" }, people), {
      cleared: false,
      person_name: "Lam",
      cashback_share_percent: 0,
      cashback_share_fixed: 80000,
      subtype: "lent",
      is_sync_sheet: true,
    });
    assert.deepEqual(parseModalPersonAndBack({ person: "Lam", back: "7%" }, people), {
      cleared: false,
      person_name: "Lam",
      cashback_share_percent: 7,
      cashback_share_fixed: 0,
      subtype: "lent",
      is_sync_sheet: true,
    });

    const singleDraftEmbed = buildTxnDraftEmbed({
      draft: { amount: 12993750, type: "expense", account_name: "Vib Max", category_name: "Online Shopping", shop_source: "Shopee", notes: "Shopee" },
      approvalId: "appr-shop-1",
    });
    assert.deepEqual(
      singleDraftEmbed.fields.find((f) => f.name === "🛍️ Cửa hàng"),
      { name: "🛍️ Cửa hàng", value: "🧡 Shopee", inline: true },
    );

    const batchDraftEmbed = buildBatchDraftEmbed({
      items: [
        { amount: 200000, type: "expense", account_name: "Vib Max", category_name: "Online Shopping", shop_source: "TikTok", notes: "Đơn 1" },
        { amount: 300000, type: "expense", account_name: "Vib Max", category_name: "Online Shopping", shop_source: "TikTok", notes: "Đơn 2" },
      ],
      approvalId: "appr-shop-2",
    });
    assert.deepEqual(
      batchDraftEmbed.fields.find((f) => f.name === "🛍️ Cửa hàng"),
      { name: "🛍️ Cửa hàng", value: "🎵 TikTok", inline: true },
    );

    const singleReceiptEmbed = buildTxnReceiptEmbed(
      { id: "uuid-shop-1", amount: 12993750, type: "expense", executed_account: "Vib Max", category_name: "Online Shopping", shop_source: "Shopee" },
    );
    assert.deepEqual(
      singleReceiptEmbed.fields.find((f) => f.name === "🛍️ Cửa hàng"),
      { name: "🛍️ Cửa hàng", value: "🧡 Shopee", inline: true },
    );

    const batchReceiptEmbed = buildBatchReceiptEmbed(
      {
        count: 2,
        inserted_count: 2,
        results: [
          { transaction: { id: "u1", amount: 200000, shop_source: "Lazada", notes: "Lazada 1" } },
          { transaction: { id: "u2", amount: 300000, shop_source: "Lazada", notes: "Lazada 2" } },
        ],
      },
    );
    assert.deepEqual(
      batchReceiptEmbed.fields.find((f) => f.name === "🛍️ Cửa hàng"),
      { name: "🛍️ Cửa hàng", value: "💙 Lazada", inline: true },
    );
  });
});
