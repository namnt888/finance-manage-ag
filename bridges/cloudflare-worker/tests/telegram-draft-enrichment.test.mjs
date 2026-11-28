import test from "node:test";
import assert from "node:assert/strict";
import { createDraftEnrichment } from "../src/telegram/draft_enrichment.mjs";

const catalog = {
  accounts: [{ id: "a1", name: "Vib Max", type: "credit_card" }, { id: "a2", name: "Vcb Digi", type: "bank" }],
  categories: [{ name: "Uncategorized" }, { name: "Food & Dining" }, { name: "Repayment" }, { name: "Shopping" }],
};
const baseReads = (over = {}) => ({
  listAccountBalances: async () => [{ account_name: "Vib Max", type: "credit_card", available_balance: 29495413 }],
  listAccountCandidates: async () => [{ name: "Vcb Digi", type: "bank" }, { name: "Vib Max", type: "credit_card" }],
  suggestCategory: async () => null,
  listRecentCategories: async () => [{ name: "Food & Dining" }, { name: "Shopping" }],
  listRecentPeople: async () => [{ name: "Tuấn", label: "Tuấn" }, { name: "Mom", label: null }],
  getAgentCatalog: async () => catalog,
  ...over,
});
const parsed = (over = {}) => ({
  kind: "transaction", amount: 18000, type: "expense", account_name: null, matched_account_id: null,
  shop_source: "7ELEVEN_1163", notes: "GIAO DICH TAI 7ELEVEN_1163, VNM", balance_after: 29477413, confidence: 0.9, ...over,
});

test("a single balance match selects the account automatically and says why", async () => {
  const { enrichImageDraft } = createDraftEnrichment({ reads: baseReads() });
  const view = await enrichImageDraft({}, { parsed: parsed(), catalog, text: "" });
  assert.equal(view.draft.account_name, "Vib Max");
  assert.equal(view.needsAccountChoice, false);
  assert.equal(view.hints.accountReason, "balance");
  assert.equal(view.draft.balance_after, undefined, "balance_after is evidence, not a ledger field");
});

test("shared-limit cards that all match are offered as starred choices instead of guessing", async () => {
  const reads = baseReads({ listAccountBalances: async () => [
    { account_name: "Vib Max", type: "credit_card", available_balance: 29495413 },
    { account_name: "VIB Online 2in1", type: "credit_card", available_balance: 29495413 },
  ] });
  const { enrichImageDraft } = createDraftEnrichment({ reads });
  const view = await enrichImageDraft({}, { parsed: parsed(), catalog, text: "" });
  assert.equal(view.needsAccountChoice, true);
  assert.deepEqual(view.candidates.filter((c) => c.matched).map((c) => c.name), ["Vib Max", "VIB Online 2in1"]);
});

test("no evidence falls back to recently used accounts and keeps the account unset", async () => {
  const { enrichImageDraft } = createDraftEnrichment({ reads: baseReads({ listAccountBalances: async () => [] }) });
  const view = await enrichImageDraft({}, { parsed: parsed({ balance_after: null }), catalog, text: "" });
  assert.equal(view.draft.account_name, null);
  assert.equal(view.needsAccountChoice, true);
  assert.deepEqual(view.candidates.map((c) => c.name), ["Vcb Digi", "Vib Max"]);
});

test("the model type is overridden when the balance moved the other way, and the user is told", async () => {
  const { enrichImageDraft } = createDraftEnrichment({ reads: baseReads() });
  const view = await enrichImageDraft({}, { parsed: parsed({ type: "income" }), catalog, text: "" });
  assert.equal(view.draft.type, "expense");
  assert.equal(view.hints.typeCorrected, true);
});

test("an unknown direction is defaulted to expense but flagged as unsure", async () => {
  const { enrichImageDraft } = createDraftEnrichment({ reads: baseReads({ listAccountBalances: async () => [] }) });
  const view = await enrichImageDraft({}, { parsed: parsed({ type: null, balance_after: null }), catalog, text: "" });
  assert.equal(view.draft.type, "expense");
  assert.equal(view.hints.typeUnsure, true);
});

test("category follows the merchant history first, then a valid AI guess, then Uncategorized", async () => {
  const history = createDraftEnrichment({ reads: baseReads({ suggestCategory: async () => ({ name: "Shopping", uses: 4 }) }) });
  const fromHistory = await history.enrichImageDraft({}, { parsed: parsed({ category_name: "Food & Dining" }), catalog, text: "" });
  assert.deepEqual([fromHistory.draft.category_name, fromHistory.hints.categorySource], ["Shopping", "history"]);

  const ai = createDraftEnrichment({ reads: baseReads() });
  const fromAi = await ai.enrichImageDraft({}, { parsed: parsed({ category_name: "Food & Dining" }), catalog, text: "" });
  assert.deepEqual([fromAi.draft.category_name, fromAi.hints.categorySource], ["Food & Dining", "ai"]);

  const invented = await ai.enrichImageDraft({}, { parsed: parsed({ category_name: "Not A Real One" }), catalog, text: "" });
  assert.deepEqual([invented.draft.category_name, invented.hints.categorySource], ["Uncategorized", "none"]);
});

test("a garbage timestamp from the model is dropped instead of reaching the ledger", async () => {
  const { enrichImageDraft } = createDraftEnrichment({ reads: baseReads() });
  const bad = await enrichImageDraft({}, { parsed: parsed({ occurred_at: "hôm qua lúc nào đó" }), catalog, text: "" });
  assert.equal(bad.draft.occurred_at, undefined);
  const good = await enrichImageDraft({}, { parsed: parsed({ occurred_at: "2026-11-28T14:32:00+07:00" }), catalog, text: "" });
  assert.equal(good.draft.occurred_at, "2026-11-28T14:32:00+07:00");
});

const pending = (over = {}) => ({
  draft: { amount: 18000, type: "expense", account_name: "Vib Max", category_name: "Food & Dining", shop_source: "7ELEVEN_1163", notes: "x" },
  candidates: [], accountCandidates: [{ name: "Vcb Digi", type: "bank" }], hints: { categorySource: "history" }, ...over,
});

test("choosing a person on an income marks it as a repayment with the Repayment category", async () => {
  const { applyDraftAction } = createDraftEnrichment({ reads: baseReads() });
  const picker = await applyDraftAction({}, pending({ draft: { ...pending().draft, type: "income" } }), "pick_ppl");
  assert.equal(picker.pickKind, "person");
  assert.deepEqual(picker.candidates.map((p) => p.name), ["Tuấn", "Mom"]);
  const chosen = await applyDraftAction({}, pending({ draft: { ...pending().draft, type: "income" }, candidates: picker.candidates, pickKind: "person" }), "ppl", "0");
  assert.deepEqual([chosen.draft.person_name, chosen.draft.subtype, chosen.draft.category_name], ["Tuấn", "repayment", "Repayment"]);
  assert.equal(chosen.pickKind, null);
});

test("choosing a person on an expense records a shared spend and offers the lent toggle", async () => {
  const { applyDraftAction } = createDraftEnrichment({ reads: baseReads() });
  const chosen = await applyDraftAction({}, pending({ candidates: [{ name: "Mom" }], pickKind: "person" }), "ppl", "0");
  assert.deepEqual([chosen.draft.person_name, chosen.draft.subtype], ["Mom", undefined]);
  const lent = await applyDraftAction({}, pending({ draft: { ...chosen.draft } }), "sub", "lent");
  assert.equal(lent.draft.subtype, "lent");
  const back = await applyDraftAction({}, pending({ draft: { ...lent.draft } }), "sub", "none");
  assert.equal(back.draft.subtype, undefined);
});

test("clearing the person removes the debt subtype but not an unrelated field", async () => {
  const { applyDraftAction } = createDraftEnrichment({ reads: baseReads() });
  const cleared = await applyDraftAction({}, pending({ draft: { ...pending().draft, person_name: "Tuấn", subtype: "lent" }, candidates: [{ name: "Tuấn" }], pickKind: "person" }), "ppl", "x");
  assert.deepEqual([cleared.draft.person_name, cleared.draft.subtype, cleared.draft.notes], [undefined, undefined, "x"]);
});

test("toggling the direction re-derives the category unless the user picked one", async () => {
  const reads = baseReads({ suggestCategory: async (_env, { type }) => (type === "income" ? { name: "Repayment", uses: 2 } : null) });
  const { applyDraftAction } = createDraftEnrichment({ reads });
  const auto = await applyDraftAction({}, pending({ hints: { categorySource: "history" } }), "typ", "income");
  assert.deepEqual([auto.draft.type, auto.draft.category_name], ["income", "Repayment"]);
  const locked = await applyDraftAction({}, pending({ hints: { categorySource: "user" } }), "typ", "income");
  assert.deepEqual([locked.draft.type, locked.draft.category_name], ["income", "Food & Dining"]);
});

test("choosing a category locks it against later automatic changes", async () => {
  const { applyDraftAction } = createDraftEnrichment({ reads: baseReads() });
  const picker = await applyDraftAction({}, pending(), "pick_cat");
  assert.equal(picker.pickKind, "category");
  const chosen = await applyDraftAction({}, pending({ candidates: picker.candidates, pickKind: "category" }), "cat", "1");
  assert.deepEqual([chosen.draft.category_name, chosen.hints.categorySource], [picker.candidates[1].name, "user"]);
});

test("the full account list is offered on request and a pick returns to the normal card", async () => {
  const { applyDraftAction } = createDraftEnrichment({ reads: baseReads() });
  const full = await applyDraftAction({}, pending({ draft: { ...pending().draft, account_name: null } }), "pick_acc");
  assert.equal(full.pickKind, "account");
  assert.equal(full.hints.fullList, true);
  const chosen = await applyDraftAction({}, pending({ draft: { ...pending().draft, account_name: null }, candidates: [{ name: "Vcb Digi", type: "bank" }], pickKind: "account" }), "acc", "0");
  assert.equal(chosen.draft.account_name, "Vcb Digi");
  assert.equal(chosen.pickKind, null);
});

test("out-of-range and unexpected choices are rejected instead of guessed", async () => {
  const { applyDraftAction } = createDraftEnrichment({ reads: baseReads() });
  await assert.rejects(() => applyDraftAction({}, pending({ candidates: [{ name: "Vcb Digi" }], pickKind: "account" }), "acc", "9"), /không hợp lệ/i);
  await assert.rejects(() => applyDraftAction({}, pending(), "acc", "0"), /không hợp lệ/i);
  await assert.rejects(() => applyDraftAction({}, pending(), "typ", "transfer"), /không hợp lệ/i);
  await assert.rejects(() => applyDraftAction({}, pending(), "nope", "0"), /không hợp lệ/i);
});
