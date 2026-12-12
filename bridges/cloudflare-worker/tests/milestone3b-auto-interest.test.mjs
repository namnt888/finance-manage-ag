import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_AUTO_POST_AMOUNT,
  createSamsungAutoInterestHandler,
  parseVpbankInterestNotification,
} from "../src/samsung/auto_interest.mjs";
import { DISCORD_COLORS } from "../src/discord/embeds.mjs";

const IMG1_TEXT =
  "Tài khoản 8668668899 +29 271 đ eKash HD WHCVPB079096027558KW60A Tra lai ngay 11.12.2026 da tru thue TNCN";
const VPBANK_LOGO = "https://cdn.example.com/banks/vpbank.png";

function makeConfig({ token = "secret-bridge-token", recurringId = "chan-recurring-1", alertsId = "chan-alerts-1" } = {}) {
  return {
    bridgeToken: () => token,
    discordChannelRecurringId: () => recurringId,
    discordChannelAlertsId: () => alertsId,
  };
}

function makeRequest(body, { token = "secret-bridge-token" } = {}) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token) headers.set("X-Bridge-Token", token);
  return new Request("https://bridge.example.com/webhook/samsung/auto-interest", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

test("parseVpbankInterestNotification parses exact IMG1 notification text", () => {
  const parsed = parseVpbankInterestNotification(IMG1_TEXT);
  assert.ok(parsed);
  assert.equal(parsed.amount, 29271);
  assert.equal(parsed.account_number, "8668668899");
  assert.equal(parsed.interest_date, "2026-12-11");
  assert.equal(parsed.reference, "WHCVPB079096027558KW60A");
});

test("parseVpbankInterestNotification supports accented Vietnamese and comma VND format", () => {
  const text = "TK 8668668899 +1,234,567 VND eKash HD Trả lãi ngày 05/12/2026 đã trừ thuế TNCN";
  const parsed = parseVpbankInterestNotification(text);
  assert.ok(parsed);
  assert.equal(parsed.amount, 1234567);
  assert.equal(parsed.account_number, "8668668899");
  assert.equal(parsed.interest_date, "2026-12-05");
});

test("parseVpbankInterestNotification rejects non-interest, debit, or non-VPBank text", () => {
  assert.equal(parseVpbankInterestNotification("Tài khoản 8668668899 -29 271 đ eKash HD Tra lai ngay 11.12.2026"), null);
  assert.equal(parseVpbankInterestNotification("Tài khoản 8668668899 +500 000 đ Chuyen khoan tu Nguyen Van A"), null);
  assert.equal(parseVpbankInterestNotification("VCB +29,271 VND Tra lai ngay 11.12.2026"), null);
  assert.equal(parseVpbankInterestNotification(""), null);
});

test("handler rejects unauthorized requests with 401", async () => {
  const handler = createSamsungAutoInterestHandler({ config: makeConfig() });
  const res = await handler(makeRequest({ text: IMG1_TEXT }, { token: "wrong-token" }), {}, new URL("https://bridge.example.com/webhook/samsung/auto-interest"));
  assert.equal(res.status, 401);
});

test("handler rejects amount >= 5,000,000 VND with fallback_review without writing DB or notifying Discord", async () => {
  let ledgerCalled = false;
  let discordCalled = false;
  const handler = createSamsungAutoInterestHandler({
    config: makeConfig(),
    ledger: {
      submitTransaction: async () => {
        ledgerCalled = true;
        return {};
      },
    },
    reads: {},
    discordClient: {
      sendChannelMessage: async () => {
        discordCalled = true;
      },
    },
  });

  const hugeText = `Tài khoản 8668668899 +5 000 000 đ eKash HD WHCVPB079096027558KW60A Tra lai ngay 11.12.2026`;
  const res = await handler(makeRequest({ text: hugeText }), {}, new URL("https://bridge.example.com/webhook/samsung/auto-interest"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "fallback_review");
  assert.equal(body.reason, "amount_out_of_auto_post_range");
  assert.equal(body.amount, MAX_AUTO_POST_AMOUNT);
  assert.equal(ledgerCalled, false);
  assert.equal(discordCalled, false);
});

test("handler rejects unrecognized notification with fallback_review without writing DB", async () => {
  let ledgerCalled = false;
  const handler = createSamsungAutoInterestHandler({
    config: makeConfig(),
    ledger: {
      submitTransaction: async () => {
        ledgerCalled = true;
        return {};
      },
    },
  });

  const res = await handler(
    makeRequest({ text: "Tài khoản 8668668899 +150 000 đ Chuyen khoan thanh toan an trua" }),
    {},
    new URL("https://bridge.example.com/webhook/samsung/auto-interest"),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "fallback_review");
  assert.equal(body.reason, "unrecognized_notification");
  assert.equal(ledgerCalled, false);
});

test("handler auto-posts VPBank interest with deterministic idempotency key and sends #auto-recurring Discord embed + Undo button", async () => {
  const ledgerCalls = [];
  const discordCalls = [];
  const txnId = "11111111-2222-3333-4444-555555555555";

  const handler = createSamsungAutoInterestHandler({
    config: makeConfig({ recurringId: "chan-auto-recurring", alertsId: "chan-alerts" }),
    reads: {
      resolveAccountNumbers: async (_env, nums) => [
        {
          number: nums[0],
          accounts: [
            { id: "acc-vpb-card", name: "VPBank Diamond", type: "credit_card", account_number: "8668668899" },
            { id: "acc-vpb-bank", name: "VPBank", type: "bank", account_number: "8668668899" },
          ],
        },
      ],
      getAgentCatalog: async () => ({
        accounts: [
          { id: "acc-vpb-bank", name: "VPBank", type: "bank", account_number: "8668668899", image_url: VPBANK_LOGO },
        ],
        categories: [{ name: "Other Income" }, { name: "Food & Dining" }],
      }),
    },
    ledger: {
      submitTransaction: async (_env, payload) => {
        ledgerCalls.push(payload);
        return {
          id: txnId,
          amount: payload.amount,
          type: payload.type,
          updated_account: {
            account_name: "VPBank",
            own_balance: 12_529_271,
            yield_balance: 100_000_000,
            available_balance: 112_529_271,
            image_url: VPBANK_LOGO,
          },
        };
      },
    },
    discordClient: {
      sendChannelMessage: async (_env, channelId, payload) => {
        discordCalls.push({ channelId, payload });
        return { id: "msg-1" };
      },
    },
  });

  const res = await handler(makeRequest({ text: IMG1_TEXT }), {}, new URL("https://bridge.example.com/webhook/samsung/auto-interest"));
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.status, "posted");
  assert.equal(body.idempotency_key, "vpb_interest_2026-12-11");
  assert.equal(body.discord_notified, true);

  assert.equal(ledgerCalls.length, 1);
  assert.equal(ledgerCalls[0].type, "income");
  assert.equal(ledgerCalls[0].account_name, "VPBank");
  assert.equal(ledgerCalls[0].amount, 29271);
  assert.equal(ledgerCalls[0].category_name, "Other Income");
  assert.equal(ledgerCalls[0].idempotency_key, "vpb_interest_2026-12-11");
  assert.equal(ledgerCalls[0].confirm, true);

  assert.equal(discordCalls.length, 1);
  assert.equal(discordCalls[0].channelId, "chan-auto-recurring");
  const { embeds, components } = discordCalls[0].payload;
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].color, DISCORD_COLORS.success);
  assert.equal(embeds[0].author?.name, "VPBank");
  assert.equal(embeds[0].author?.icon_url, VPBANK_LOGO);
  const fieldsText = embeds[0].fields.map((f) => `${f.name}: ${f.value}`).join("\n");
  assert.match(fieldsText, /\+29\.271 ₫/);
  assert.match(fieldsText, new RegExp(txnId));
  assert.match(fieldsText, /12\.529\.271 ₫/);
  assert.match(fieldsText, /112\.529\.271 ₫/);

  assert.equal(components.length, 1);
  const undoBtn = components[0].components[0];
  assert.equal(undoBtn.custom_id, `discord_undo:${txnId}`);
  assert.equal(undoBtn.label, "Hoàn tác (Undo)");
  assert.equal(undoBtn.emoji?.name, "↩️");
});

test("handler falls back to DISCORD_CHANNEL_ALERTS_ID and suppresses Discord on duplicate replay", async () => {
  const discordCalls = [];
  let callCount = 0;

  const handler = createSamsungAutoInterestHandler({
    config: makeConfig({ recurringId: "", alertsId: "chan-alerts-fallback" }),
    reads: {
      listActiveAccounts: async () => [{ id: "acc-1", name: "VPBank", type: "bank", image_url: VPBANK_LOGO }],
      listCategories: async () => [{ name: "Other Income" }],
    },
    ledger: {
      submitTransaction: async () => {
        callCount += 1;
        return {
          id: "22222222-2222-3333-4444-555555555555",
          duplicate_skipped: callCount > 1,
        };
      },
    },
    discordClient: {
      sendChannelMessage: async (_env, channelId, payload) => {
        discordCalls.push({ channelId, payload });
        return { id: "msg-2" };
      },
    },
  });

  const first = await handler(makeRequest({ text: IMG1_TEXT }), {}, new URL("https://bridge.example.com/webhook/samsung/auto-interest"));
  assert.equal((await first.json()).status, "posted");
  assert.equal(discordCalls.length, 1);
  assert.equal(discordCalls[0].channelId, "chan-alerts-fallback");

  const second = await handler(makeRequest({ text: IMG1_TEXT }), {}, new URL("https://bridge.example.com/webhook/samsung/auto-interest"));
  const secondBody = await second.json();
  assert.equal(secondBody.status, "duplicate");
  assert.equal(secondBody.discord_notified, false);
  assert.equal(discordCalls.length, 1);
});
