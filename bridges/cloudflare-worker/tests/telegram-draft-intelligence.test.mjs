import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeTelegramMarkdown, merchantToken, matchBalances, rankAccountCandidates, resolveType,
} from "../src/telegram/draft_rules.mjs";

test("escapeTelegramMarkdown keeps merchant ids like 7ELEVEN_1163 from breaking Markdown", () => {
  assert.equal(escapeTelegramMarkdown("GIAO DICH TAI 7ELEVEN_1163, VNM"), "GIAO DICH TAI 7ELEVEN\\_1163, VNM");
  assert.equal(escapeTelegramMarkdown("a*b`c[d"), "a\\*b\\`c\\[d");
  assert.equal(escapeTelegramMarkdown(null), "");
});

test("merchantToken takes the readable merchant name and drops store numbers", () => {
  assert.equal(merchantToken({ shop_source: "7ELEVEN_1163" }), "7eleven");
  assert.equal(merchantToken({ notes: "Giao dich tai HIGHLANDS COFFEE 22" }), "highlands");
  assert.equal(merchantToken({ shop_source: "VN", notes: "" }), null);
});

const balances = [
  { account_name: "Vib Max", type: "credit_card", available_balance: 29495413 },
  { account_name: "VIB Online 2in1", type: "credit_card", available_balance: 29495413 },
  { account_name: "Vcb Digi", type: "bank", available_balance: 5000000 },
];

test("matchBalances finds accounts whose balance explains the remaining balance, before the entry is recorded", () => {
  const out = matchBalances(balances, { balanceAfter: 29477413, amount: 18000, type: "expense" });
  assert.deepEqual(out.map((m) => [m.name, m.direction, m.recorded]), [["Vib Max", "expense", false], ["VIB Online 2in1", "expense", false]]);
});

test("matchBalances recognises an entry that is already in the ledger", () => {
  const out = matchBalances([{ account_name: "Vcb Digi", type: "bank", available_balance: 4982000 }], { balanceAfter: 4982000, amount: 18000, type: "expense" });
  assert.deepEqual(out.map((m) => [m.name, m.recorded]), [["Vcb Digi", true]]);
});

test("matchBalances infers income when the balance went up by the amount and type is unknown", () => {
  const out = matchBalances([{ account_name: "Vcb Digi", type: "bank", available_balance: 5000000 }], { balanceAfter: 5001000, amount: 1000, type: null });
  assert.deepEqual(out.map((m) => [m.name, m.direction]), [["Vcb Digi", "income"]]);
});

test("matchBalances finds the evidence even when the model gave the wrong direction", () => {
  const out = matchBalances([{ account_name: "Vib Max", type: "credit_card", available_balance: 29495413 }], { balanceAfter: 29477413, amount: 18000, type: "income" });
  assert.deepEqual(out.map((m) => [m.name, m.direction]), [["Vib Max", "expense"]]);
});

test("matchBalances never matches on a missing or non-finite balance", () => {
  assert.deepEqual(matchBalances(balances, { balanceAfter: null, amount: 18000, type: "expense" }), []);
  assert.deepEqual(matchBalances(balances, { balanceAfter: Number.NaN, amount: 18000, type: "expense" }), []);
});

test("resolveType trusts the balance direction over a conflicting model answer and flags the correction", () => {
  assert.deepEqual(resolveType("income", [{ direction: "expense" }]), { type: "expense", corrected: true, unsure: false });
  assert.deepEqual(resolveType("expense", [{ direction: "expense" }]), { type: "expense", corrected: false, unsure: false });
  assert.deepEqual(resolveType(null, []), { type: "expense", corrected: false, unsure: true });
  assert.deepEqual(resolveType("income", []), { type: "income", corrected: false, unsure: false });
});

test("rankAccountCandidates puts balance matches first, then recent, without duplicates", () => {
  const out = rankAccountCandidates({
    matches: [{ name: "Vib Max", type: "credit_card" }],
    recent: [{ name: "Vcb Digi", type: "bank" }, { name: "vib max", type: "credit_card" }, { name: "Shinhan", type: "credit_card" }],
    limit: 3,
  });
  assert.deepEqual(out.map((a) => [a.name, a.matched === true]), [["Vib Max", true], ["Vcb Digi", false], ["Shinhan", false]]);
});
