import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeSmartShareAdvice,
  formatSmartShareAdviceField,
  smartShareAdvisor,
} from "../src/finance/smart_share.mjs";
import { createDiscordInteractions, DISCORD_INTERACTION_TYPE, DISCORD_RESPONSE_TYPE } from "../src/discord/interactions.mjs";
import { createDiscordIngestHandler } from "../src/discord/ingest.mjs";
import { resolveDraftSmartShareAdvice } from "../src/discord/image_txn.mjs";
import { createTelegramReads, selectCurrentCycleCashbackRows } from "../src/finance/telegram_reads.mjs";

describe("Milestone 3E: Smart Cashback Share Advisor", () => {
  it("exposes both named functions and single smartShareAdvisor facade", () => {
    assert.equal(smartShareAdvisor.computeSmartShareAdvice, computeSmartShareAdvice);
    assert.equal(smartShareAdvisor.formatSmartShareAdviceField, formatSmartShareAdviceField);
  });

  it("handles uncapped normal case with positive net profit and severity ok", () => {
    const advice = computeSmartShareAdvice({
      amount: 5_000_000,
      sharePercent: 8,
      cardCashbackRow: {
        card_name: "Vib Max",
        remaining_cb_cap: 1_500_000,
        max_cashback_cap: 2_000_000,
        spent_amount: 5_000_000,
        est_cashback: 500_000,
      },
      allCardCashbackRows: [
        { card_name: "Vib Max", remaining_cb_cap: 1_500_000, max_cashback_cap: 2_000_000 },
        { card_name: "VIB Online 2in1", remaining_cb_cap: 600_000, max_cashback_cap: 600_000 },
      ],
    });

    assert.equal(advice.card_rate, 0.1);
    assert.equal(advice.full_cb_if_uncapped, 500_000);
    assert.equal(advice.remaining_cap, 1_500_000);
    assert.equal(advice.bank_cb_earned, 500_000);
    assert.equal(advice.cap_hit, false);
    assert.equal(advice.requested_share, 400_000);
    assert.equal(advice.net_profit, 100_000);
    assert.equal(advice.keep_ratio, 0.2);
    assert.equal(advice.smart_fixed_share, 400_000);
    assert.equal(advice.smart_effective_pct, 8);
    assert.equal(advice.breakeven_fixed_share, 500_000);
    assert.equal(advice.severity, "ok");

    const field = formatSmartShareAdviceField(advice);
    assert.equal(field.name, "💡 Smart Cashback Advisor");
    assert.equal(field.inline, false);
    assert.match(field.value, /an toàn/i);
    assert.match(field.value, /1\.500\.000 ₫/);
    assert.match(field.value, /\+100\.000 ₫/);
  });

  it("handles cap-hit loss case, recommends smart_fixed_share=480,000 and suggests top 2 alternative cards", () => {
    const advice = computeSmartShareAdvice({
      amount: 12_993_750,
      sharePercent: 8,
      cardCashbackRow: {
        card_name: "Vib Max",
        remaining_cb_cap: 600_000,
        max_cashback_cap: 2_000_000,
        spent_amount: 14_000_000,
        est_cashback: 1_400_000,
      },
      allCardCashbackRows: [
        { account_name: "Vib Max", remaining_cb_cap: 600_000, max_cashback_cap: 2_000_000 },
        { account_name: "VIB Super Card", remaining_cb_cap: 1_000_000, max_cashback_cap: 1_000_000 },
        { account_name: "VCB Visa Signature", remaining_cb_cap: 1_800_000, max_cashback_cap: 2_000_000 },
        { account_name: "MSB Visa Online", remaining_cb_cap: 1_500_000, max_cashback_cap: 1_500_000 },
        { account_name: "Inactive Card", remaining_cb_cap: 5_000_000, is_active: false },
        { account_name: "Vcb Salad", type: "bank", remaining_cb_cap: 5_000_000 },
      ],
    });

    assert.equal(advice.full_cb_if_uncapped, 1_299_375);
    assert.equal(advice.remaining_cap, 600_000);
    assert.equal(advice.bank_cb_earned, 600_000);
    assert.equal(advice.cap_hit, true);
    assert.equal(advice.requested_share, 1_039_500);
    assert.equal(advice.net_profit, -439_500);
    assert.equal(advice.keep_ratio, 0.2);
    assert.equal(advice.smart_fixed_share, 480_000);
    assert.equal(advice.smart_effective_pct, 3.69);
    assert.equal(advice.breakeven_fixed_share, 600_000);
    assert.equal(advice.severity, "loss");

    assert.equal(advice.alternative_cards.length, 2);
    assert.equal(advice.alternative_cards[0].card_name, "VCB Visa Signature");
    assert.equal(advice.alternative_cards[0].remaining_cb_cap, 1_800_000);
    assert.equal(advice.alternative_cards[0].can_cover_full, true);
    assert.equal(advice.alternative_cards[1].card_name, "MSB Visa Online");
    assert.equal(advice.alternative_cards[1].remaining_cb_cap, 1_500_000);
    assert.equal(advice.alternative_cards[1].can_cover_full, true);

    const field = formatSmartShareAdviceField(advice);
    assert.equal(field.name, "💡 Smart Cashback Advisor");
    assert.match(field.value, /lỗ CB/i);
    assert.match(field.value, /600\.000 ₫/);
    assert.match(field.value, /1\.039\.500 ₫/);
    assert.match(field.value, /-439\.500 ₫/);
    assert.match(field.value, /480\.000 ₫/);
    assert.match(field.value, /VCB Visa Signature/);
    assert.match(field.value, /MSB Visa Online/);
  });

  it("handles zero remaining cap case with smart_fixed_share=0", () => {
    const advice = computeSmartShareAdvice({
      amount: 3_000_000,
      sharePercent: 8,
      cardCashbackRow: {
        card_name: "vib_max_elite",
        remaining_cb_cap: 0,
        max_cashback_cap: 2_000_000,
        spent_amount: 20_000_000,
        est_cashback: 2_000_000,
      },
      allCardCashbackRows: [
        { card_name: "vib_max_elite", remaining_cb_cap: 0 },
        { card_name: "VPBank Lady", remaining_cb_cap: 250_000 },
      ],
    });

    assert.equal(advice.full_cb_if_uncapped, 300_000);
    assert.equal(advice.remaining_cap, 0);
    assert.equal(advice.bank_cb_earned, 0);
    assert.equal(advice.cap_hit, true);
    assert.equal(advice.requested_share, 240_000);
    assert.equal(advice.net_profit, -240_000);
    assert.equal(advice.smart_fixed_share, 0);
    assert.equal(advice.smart_effective_pct, 0);
    assert.equal(advice.breakeven_fixed_share, 0);
    assert.equal(advice.severity, "loss");
    assert.equal(advice.alternative_cards.length, 1);
    assert.equal(advice.alternative_cards[0].card_name, "VPBank Lady");
    assert.equal(advice.alternative_cards[0].can_cover_full, false);
  });

  it("handles cap_warning when cap is hit but net profit remains non-negative with shareFixed", () => {
    const advice = computeSmartShareAdvice({
      amount: 10_000_000,
      shareFixed: 400_000,
      cardCashbackRow: {
        account_name: "Vib Max",
        remaining_cb_cap: 600_000,
        earn_rate: 0.1,
      },
    });

    assert.equal(advice.cap_hit, true);
    assert.equal(advice.bank_cb_earned, 600_000);
    assert.equal(advice.requested_share, 400_000);
    assert.equal(advice.net_profit, 200_000);
    assert.equal(advice.severity, "cap_warning");

    const field = formatSmartShareAdviceField(advice);
    assert.match(field.value, /Chạm trần CB/);
    assert.match(field.value, /\+200\.000 ₫/);
  });

  it("attaches Smart Cashback Advisor field & Dùng Smart Share button on cap-hit Discord Draft and applies via type 6 DEFERRED_UPDATE_MESSAGE", async () => {
    const issued = [];
    const edits = [];
    let currentPending = null;
    const accounts = [
      { id: "acc-vib-max", name: "Vib Max", type: "credit_card", is_active: 1 },
      { id: "acc-vcb", name: "VCB Visa Signature", type: "credit_card", is_active: 1 },
    ];
    const people = [{ name: "Lam", label: "Lâm", sheet_url: "https://docs.google.com/spreadsheets/d/lam" }];
    const cashbackRows = [
      { account_id: "acc-vib-max", account_name: "Vib Max", remaining_cb_cap: 600_000, max_cashback_cap: 1_000_000, est_cashback: 400_000, spent_amount: 4_000_000, type: "credit_card", is_active: 1 },
      { account_id: "acc-vcb", account_name: "VCB Visa Signature", remaining_cb_cap: 2_000_000, max_cashback_cap: 2_000_000, est_cashback: 0, spent_amount: 0, type: "credit_card", is_active: 1 },
    ];

    const reads = {
      listActiveAccounts: async () => accounts,
      listCategories: async () => [{ name: "Online Shopping", type: "expense" }],
      listActivePeople: async () => people,
      listCardCycleCashback: async () => cashbackRows,
    };
    const approvals = {
      issue: async (_env, _key, payload) => {
        const rec = { id: `appr-${issued.length + 1}`, ...payload };
        issued.push(rec);
        currentPending = rec;
        return rec;
      },
      inspect: async (_env, _key, id, type) => {
        if (!currentPending || currentPending.id !== id || currentPending.type !== type) {
          throw new Error("stale");
        }
        return currentPending;
      },
      replace: async (_env, _key, _orig, next) => {
        currentPending = next;
      },
    };
    const discordClient = {
      editInteractionResponse: async (_env, _appId, _token, payload) => {
        edits.push(payload);
        return { ok: true };
      },
      sendChannelMessage: async () => ({ id: "msg-smart-1" }),
    };

    const ingest = createDiscordIngestHandler({
      config: { bridgeToken: () => "tok", discordChannelTxnId: () => "chan-1", sensitiveValues: () => [] },
      reads,
      approvals,
      discordClient,
    });
    const ingestRes = await ingest.ingestMessage({}, {
      channel_id: "chan-1",
      author_id: "u1",
      content: "thẻ Max cho Lâm, back 8%",
      parsed: {
        kind: "transaction",
        amount: 12_993_750,
        type: "expense",
        account_name: "Vib Max",
        person_name: "Lam",
        cashback_share_percent: 8,
        notes: "Shopee 12.993.750",
      },
    });
    assert.equal(ingestRes.status, 200);
    const embed = ingestRes.body.payload.embeds[0];
    const advisorField = embed.fields.find((f) => f.name === "💡 Smart Cashback Advisor");
    assert.ok(advisorField, "Draft embed should include 💡 Smart Cashback Advisor field");
    assert.match(advisorField.value, /Cảnh báo lỗ CB/);
    assert.match(advisorField.value, /480\.000 ₫/);

    const buttons = ingestRes.body.payload.components[0].components;
    const smartBtn = buttons.find((b) => b.custom_id === "discord_smart_share:appr-1");
    assert.ok(smartBtn, "Draft should include 💡 Dùng Smart Share button");

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => "pub", sensitiveValues: () => [] },
      reads,
      approvals,
      discordClient,
      verifyRequest: async (req) => ({ valid: true, rawBody: await req.text() }),
    });

    const waitTasks = [];
    const ctx = { waitUntil: (p) => waitTasks.push(p) };
    const clickReq = new Request("https://example.com/discord/interactions", {
      method: "POST",
      body: JSON.stringify({
        type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
        application_id: "app-1",
        token: "tok-1",
        channel_id: "chan-1",
        member: { user: { id: "u1" } },
        data: { custom_id: "discord_smart_share:appr-1" },
      }),
    });
    const clickRes = await handler(clickReq, {}, ctx);
    assert.equal(clickRes.status, 200);
    const ackBody = await clickRes.json();
    assert.equal(ackBody.type, DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE);
    await Promise.all(waitTasks);

    assert.equal(edits.length, 1);
    assert.equal(currentPending.draft.cashback_share_fixed, 480_000);
    assert.equal(currentPending.draft.cashback_share_percent, 0);
    const updatedEmbed = edits[0].embeds[0];
    const personField = updatedEmbed.fields.find((f) => f.name === "👤 Người mượn");
    assert.match(personField.value, /480\.000 ₫/);
    const updatedButtons = edits[0].components[0].components;
    assert.equal(updatedButtons.some((b) => b.custom_id.startsWith("discord_smart_share:")), false);
  });

  it("selects Vib Max current cycle 2026-12 cashback cap over stale 2026-11 (both view rows and live-spend fallback)", async () => {
    const nowIso = "2026-12-12T09:31:00.000Z";

    // Case 1: v_card_cycle_cashback has both 2026-11 (higher remaining_cb_cap=1,417,050) and 2026-12 (1,239,905)
    const mixedRows = [
      {
        account_id: "acc-vib-max",
        account_name: "Vib Max",
        billing_day: 27,
        cashback_type: "vib_max_elite",
        cycle_tag: "2026-11",
        spent_amount: 37_348_929,
        est_cashback: 82_950,
        max_cashback_cap: 1_500_000,
        remaining_cb_cap: 1_417_050,
        type: "credit_card",
        is_active: 1,
      },
      {
        account_id: "acc-vib-max",
        account_name: "Vib Max",
        billing_day: 27,
        cashback_type: "vib_max_elite",
        cycle_tag: "2026-12",
        spent_amount: 2_600_952,
        est_cashback: 260_095,
        max_cashback_cap: 1_500_000,
        remaining_cb_cap: 1_239_905,
        type: "credit_card",
        is_active: 1,
      },
    ];
    const selectedMixed = selectCurrentCycleCashbackRows(mixedRows, { nowIso });
    assert.equal(selectedMixed.length, 1);
    assert.equal(selectedMixed[0].cycle_tag, "2026-12");
    assert.equal(selectedMixed[0].remaining_cb_cap, 1_239_905);

    const adviceMixed = await resolveDraftSmartShareAdvice({}, {
      reads: { listCardCycleCashback: async () => mixedRows },
      accounts: [{ id: "acc-vib-max", name: "Vib Max", type: "credit_card" }],
      draft: { account_name: "Vib Max", person_name: "Lam", amount: 12_993_750, cashback_share_percent: 8 },
      nowIso,
    });
    assert.equal(adviceMixed.remaining_cap, 1_239_905);
    assert.equal(adviceMixed.cap_hit, true);

    // Case 2: Live DB only has 2026-11 in cashback_cycles, while transactions has 2,600,952 VND Shopee spend in 2026-12
    const reads = createTelegramReads({
      queryNeon: async () => [],
      queryPrimary: async (_env, sql) => {
        if (/v_card_cycle_cashback/i.test(sql)) {
          return [mixedRows[0]]; // stale 2026-11 only (remaining_cb_cap = 1,417,050)
        }
        return [
          {
            account_id: "acc-vib-max",
            cycle_tag: "2026-12",
            spent_amount: 2_600_952,
            online_spent: 2_600_952,
          },
        ];
      },
    });
    const liveRows = await reads.listCardCycleCashback({}, { nowIso });
    assert.equal(liveRows.length, 1);
    assert.equal(liveRows[0].cycle_tag, "2026-12");
    assert.equal(liveRows[0].spent_amount, 2_600_952);
    assert.equal(liveRows[0].est_cashback, 260_095);
    assert.equal(liveRows[0].remaining_cb_cap, 1_239_905);
  });

  it("renders loss-awareness line + 🤝 Volunteer Share button on loss Draft and marks [volunteer] via type 6 DEFERRED_UPDATE_MESSAGE", async () => {
    const issued = [];
    const edits = [];
    let currentPending = null;
    const accounts = [{ id: "acc-vib-max", name: "Vib Max", type: "credit_card", is_active: 1 }];
    const people = [{ name: "Lam", label: "Lâm", sheet_url: "https://docs.google.com/spreadsheets/d/lam" }];
    const cashbackRows = [
      { account_id: "acc-vib-max", account_name: "Vib Max", remaining_cb_cap: 0, max_cashback_cap: 1_500_000, est_cashback: 1_500_000, spent_amount: 15_000_000, type: "credit_card", is_active: 1 },
    ];
    const reads = {
      listActiveAccounts: async () => accounts,
      listCategories: async () => [{ name: "Online Shopping", type: "expense" }],
      listActivePeople: async () => people,
      listCardCycleCashback: async () => cashbackRows,
    };
    const approvals = {
      issue: async (_env, _key, payload) => {
        const rec = { id: `appr-vol-${issued.length + 1}`, ...payload };
        issued.push(rec);
        currentPending = rec;
        return rec;
      },
      inspect: async (_env, _key, id, type) => {
        if (!currentPending || currentPending.id !== id || currentPending.type !== type) throw new Error("stale");
        return currentPending;
      },
      replace: async (_env, _key, _orig, next) => { currentPending = next; },
    };
    const discordClient = {
      editInteractionResponse: async (_env, _appId, _token, payload) => {
        edits.push(payload);
        return { ok: true };
      },
      sendChannelMessage: async () => ({ id: "msg-vol-1" }),
    };

    const ingest = createDiscordIngestHandler({
      config: { bridgeToken: () => "tok", discordChannelTxnId: () => "chan-1", sensitiveValues: () => [] },
      reads,
      approvals,
      discordClient,
    });
    const ingestRes = await ingest.ingestMessage({}, {
      channel_id: "chan-1",
      author_id: "u1",
      content: "thẻ Max cho Lâm, back 8%",
      parsed: {
        kind: "transaction",
        amount: 12_993_750,
        type: "expense",
        account_name: "Vib Max",
        person_name: "Lam",
        cashback_share_percent: 8,
        shop_source: "Shopee",
        notes: "Shopee",
      },
    });
    assert.equal(ingestRes.status, 200);
    const embed = ingestRes.body.payload.embeds[0];
    assert.deepEqual(
      embed.fields.find((f) => f.name === "🛍️ Cửa hàng"),
      { name: "🛍️ Cửa hàng", value: "🧡 Shopee", inline: true },
    );
    const advisorField = embed.fields.find((f) => f.name === "💡 Smart Cashback Advisor");
    assert.match(advisorField.value, /Chịu lỗ tự nguyện:.*-1\.039\.500 ₫/);
    assert.match(advisorField.value, /Volunteer Share/);

    const buttons = ingestRes.body.payload.components[0].components;
    assert.ok(buttons.length <= 5, "ActionRow must never exceed 5 buttons");
    assert.ok(buttons.some((b) => b.custom_id === "discord_smart_share:appr-vol-1"));
    const volBtn = buttons.find((b) => b.custom_id === "discord_volunteer_share:appr-vol-1");
    assert.ok(volBtn, "Loss draft must render 🤝 Volunteer Share button");
    assert.equal(volBtn.style, 2);

    const handler = createDiscordInteractions({
      config: { discordPublicKey: () => "pub", sensitiveValues: () => [] },
      reads,
      approvals,
      discordClient,
      verifyRequest: async (req) => ({ valid: true, rawBody: await req.text() }),
    });
    const waitTasks = [];
    const clickReq = new Request("https://example.com/discord/interactions", {
      method: "POST",
      body: JSON.stringify({
        type: DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT,
        application_id: "app-1",
        token: "tok-vol",
        channel_id: "chan-1",
        member: { user: { id: "u1" } },
        data: { custom_id: "discord_volunteer_share:appr-vol-1" },
      }),
    });
    const clickRes = await handler(clickReq, {}, { waitUntil: (p) => waitTasks.push(p) });
    assert.equal((await clickRes.json()).type, DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE);
    await Promise.all(waitTasks);

    assert.equal(edits.length, 1);
    assert.equal(currentPending.volunteer_share, true);
    assert.equal(currentPending.draft.volunteer_share, true);
    assert.match(currentPending.draft.notes, /\[volunteer\]$/);
    const updatedAdvisor = edits[0].embeds[0].fields.find((f) => f.name === "💡 Smart Cashback Advisor");
    assert.match(updatedAdvisor.value, /Đã đánh dấu Volunteer Share.*-1\.039\.500 ₫/);
    assert.equal(
      edits[0].components[0].components.some((b) => b.custom_id.startsWith("discord_volunteer_share:")),
      false,
    );
  });
});
