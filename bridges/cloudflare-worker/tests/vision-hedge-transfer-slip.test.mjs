import test from "node:test";
import assert from "node:assert/strict";
import { createVisionRouter } from "../src/vision/router.mjs";
import { createDraftEnrichment } from "../src/telegram/draft_enrichment.mjs";
import { createTelegramReads } from "../src/finance/telegram_reads.mjs";
import { createTelegramDecisions } from "../src/telegram/callbacks.mjs";
import { findAccountByNumber } from "../src/telegram/draft_rules.mjs";
import { buildDraftPreviewResult } from "../src/telegram/drafts.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonResponse = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const image = [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,FAKE" } }] }];

function routerFor(providers, fetchImpl) {
  return createVisionRouter({ fetch: fetchImpl, buildTelegramProviderList: async () => providers });
}
const provider = (name, extra = {}) => ({ name, model: `${name}-m`, url: `https://${name}.test/v1`, key: "k", capabilities: { text: true, vision: true }, ...extra });

test("a slow first provider is hedged: the second starts after hedgeAfterMs and wins without waiting for the timeout", async () => {
  const started = [];
  const fetchImpl = async (url) => {
    started.push(String(url));
    if (String(url).includes("slow.test")) { await delay(400); return jsonResponse('{"amount":1}'); }
    return jsonResponse('{"amount":700000}');
  };
  const router = routerFor([provider("cloudflare", { url: "https://slow.test/v1" }), provider("gemini", { url: "https://fast.test/v1" })], fetchImpl);
  const begin = Date.now();
  const out = await router.callWithFallback({}, { hasImage: true, messages: image, responseFormat: { type: "json_object" }, perProviderTimeoutMs: 2000, totalBudgetMs: 4000, hedgeAfterMs: 50 });
  assert.equal(out.provider.name, "gemini");
  assert.ok(Date.now() - begin < 300, "did not wait for the slow provider");
  assert.equal(started.length, 2);
});

test("without hedgeAfterMs providers stay strictly sequential", async () => {
  let concurrent = 0;
  let peak = 0;
  const fetchImpl = async (url) => {
    concurrent++; peak = Math.max(peak, concurrent);
    await delay(30);
    concurrent--;
    return String(url).includes("one.test") ? new Response("no", { status: 503 }) : jsonResponse('{"amount":5}');
  };
  const router = routerFor([provider("cloudflare", { url: "https://one.test" }), provider("gemini", { url: "https://two.test" })], fetchImpl);
  const out = await router.callWithFallback({}, { hasImage: true, messages: image, perProviderTimeoutMs: 1000, totalBudgetMs: 3000 });
  assert.equal(out.provider.name, "gemini");
  assert.equal(peak, 1);
  assert.deepEqual(out.attempts.map((attempt) => attempt.status), [503, 200]);
});

test("a failing hedged provider does not hide the winner and all failures are reported together", async () => {
  const fetchImpl = async () => { await delay(20); return new Response("no", { status: 500 }); };
  const router = routerFor([provider("cloudflare"), provider("gemini")], fetchImpl);
  await assert.rejects(
    () => router.callWithFallback({}, { hasImage: true, messages: image, perProviderTimeoutMs: 1000, totalBudgetMs: 3000, hedgeAfterMs: 5 }),
    /cloudflare:500.*gemini:500|gemini:500.*cloudflare:500/,
  );
});

test("account numbers match by full value or a masked tail and never when ambiguous", () => {
  const accounts = [
    { id: "1", name: "Vcb Salad", account_number: "9389191959" },
    { id: "2", name: "Vcb Digi", account_number: "0441 000 804 422" },
    { id: "3", name: "Dup A", account_number: "1111222233" },
    { id: "4", name: "Dup B", account_number: "9991222233" },
  ];
  assert.equal(findAccountByNumber(accounts, "9389191959").name, "Vcb Salad");
  assert.equal(findAccountByNumber(accounts, "0441000804422").name, "Vcb Digi");
  assert.equal(findAccountByNumber(accounts, "**** 4422").name, "Vcb Digi");
  assert.equal(findAccountByNumber(accounts, "2233"), null);
  assert.equal(findAccountByNumber(accounts, "123"), null);
  assert.equal(findAccountByNumber(accounts, null), null);
});

test("Live DB resolver reads account_number and bank_number without exposing them to the model prompt", async () => {
  const reads = createTelegramReads({
    queryNeon: async (_env, sql) => {
      assert.match(sql, /account_number, bank_number/);
      return [
        { id: "a1", name: "Vcb Salad", type: "bank", account_number: "9389191959", bank_number: null },
        { id: "a2", name: "Vcb Digi", type: "bank", account_number: "0441000804422", bank_number: null },
        { id: "a3", name: "Fallback Bank", type: "bank", account_number: null, bank_number: "0012-3456" },
      ];
    },
    queryPrimary: async () => [],
  });
  const matches = await reads.resolveAccountNumbers({}, ["9389191959", "**** 4422", "3456"]);
  assert.deepEqual(matches.map((row) => row.accounts.map((account) => account.name)), [["Vcb Salad"], ["Vcb Digi"], ["Fallback Bank"]]);
});

const catalog = {
  accounts: [
    { id: "a1", name: "Vcb Salad", type: "bank", account_number: "9389191959" },
    { id: "a2", name: "Vcb Digi", type: "bank", account_number: "0441000804422" },
  ],
  categories: [{ name: "Uncategorized" }, { name: "Internal Transfer" }],
};
const slip = (over = {}) => ({
  kind: "transaction", amount: 700000, type: "transfer", source_account_number: "9389191959",
  target_account_number: "0441000804422", notes: "NGUYEN THANH NAM chuyen tien", confidence: 0.9, ...over,
});
const enrichment = createDraftEnrichment({ reads: { listAccountBalances: async () => { throw new Error("transfer must not need balances"); } } });

test("a transfer slip between two own accounts becomes an Internal Transfer draft resolved by account numbers", async () => {
  const view = await enrichment.enrichImageDraft({}, { parsed: slip(), catalog, text: "" });
  assert.equal(view.needsAccountChoice, false);
  assert.deepEqual(
    { type: view.draft.type, from: view.draft.account_name, to: view.draft.target_account_name, category: view.draft.category_name, amount: view.draft.amount },
    { type: "transfer", from: "Vcb Salad", to: "Vcb Digi", category: "Internal Transfer", amount: 700000 },
  );
  const card = buildDraftPreviewResult({ ...view, footer: "f" });
  assert.match(card.text, /Chuyển: \*Vcb Salad\* → \*Vcb Digi\*/);
  assert.match(card.text, /Khớp số tài khoản/);
  const buttons = card.replyMarkup.inline_keyboard.flat().map((button) => button.text);
  assert.deepEqual(buttons, ["✅ Ghi DB", "❌ Huỷ"]);
});

test("the model type is not needed when both account numbers resolve", async () => {
  const view = await enrichment.enrichImageDraft({}, { parsed: slip({ type: null }), catalog, text: "" });
  assert.equal(view.draft.type, "transfer");
});

test("fresh Live DB number lookup resolves accounts even when the AI catalog omitted account_number", async () => {
  const sparseCatalog = { ...catalog, accounts: catalog.accounts.map(({ id, name, type }) => ({ id, name, type })) };
  const reads = {
    resolveAccountNumbers: async (_env, numbers) => numbers.map((number) => ({
      number,
      accounts: [catalog.accounts.find((account) => account.account_number === number)],
    })),
  };
  const view = await createDraftEnrichment({ reads }).enrichImageDraft({}, { parsed: slip(), catalog: sparseCatalog, text: "" });
  assert.equal(view.draft.account_name, "Vcb Salad");
  assert.equal(view.draft.target_account_name, "Vcb Digi");
  assert.equal(view.needsAccountChoice, false);
});

test("a transfer with one unresolved side opens a destination picker and offers a copy command", async () => {
  const reads = {
    listAccountCandidates: async () => catalog.accounts,
  };
  const flow = createDraftEnrichment({ reads });
  const view = await flow.enrichImageDraft({}, { parsed: slip({ target_account_number: "5555555555" }), catalog, text: "" });
  assert.equal(view.pickKind, "account");
  assert.equal(view.hints.transferSide, "target");
  assert.equal(view.needsAccountChoice, true);
  const card = buildDraftPreviewResult(view);
  assert.match(card.text, /Chọn tài khoản nhận/);
  assert.match(card.text, /Vcb Salad/);
  assert.ok(card.replyMarkup.inline_keyboard.flat().some((button) => button.text === "📋 Copy lệnh"));
  assert.deepEqual(card.pendingAction.hints.transferNumbers, { source: "9389191959", target: "5555555555" });
});

test("a transfer to an unknown third party falls through to the normal expense flow", async () => {
  const reads = { listAccountBalances: async () => [], listAccountCandidates: async () => [{ name: "Vcb Salad", type: "bank" }], suggestCategory: async () => null };
  const view = await createDraftEnrichment({ reads }).enrichImageDraft({}, {
    parsed: slip({ source_account_number: "7777777777", target_account_number: "8888888888", type: "transfer" }), catalog, text: "",
  });
  assert.notEqual(view.draft.type, "transfer");
  assert.equal(view.needsAccountChoice, true);
});

test("copy command sends a separate copyable message and leaves the pending transfer untouched", async () => {
  const pending = {
    type: "submit_draft",
    draft: { amount: 700000, type: "transfer", account_name: null, target_account_name: null },
    hints: { transferNumbers: { source: "9389191959", target: "0441000804422" } },
  };
  const sent = [];
  let confirmed = false;
  const decisions = createTelegramDecisions({
    TG_APPROVAL: {
      inspect: async () => pending,
      confirm: async () => { confirmed = true; },
    },
    reads: {},
    loadTgSession: async () => ({}),
    saveTgSession: async () => {},
    sendTgText: async (_env, chatId, text) => sent.push({ chatId, text }),
    editTgText: async () => {},
    observer: { failure: () => {} },
    config: { sensitiveValues: () => [] },
  });
  await decisions.applyTelegramDecision({}, 123, 456, "draft_copy:transfer-id");
  assert.equal(confirmed, false);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /chuyển 700000 từ 9389191959 sang 0441000804422/);
  assert.match(sent[0].text, /Live DB chưa thay đổi/);
});
