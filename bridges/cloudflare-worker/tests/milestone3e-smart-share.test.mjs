import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeSmartShareAdvice,
  formatSmartShareAdviceField,
  smartShareAdvisor,
} from "../src/finance/smart_share.mjs";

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
});
