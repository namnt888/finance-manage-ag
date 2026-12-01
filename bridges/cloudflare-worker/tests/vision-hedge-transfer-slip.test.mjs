import test from "node:test";
import assert from "node:assert/strict";
import { createVisionRouter } from "../src/vision/router.mjs";
import { createDraftEnrichment } from "../src/telegram/draft_enrichment.mjs";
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

test("a transfer with only one side known is refused instead of guessed", async () => {
  await assert.rejects(
    () => enrichment.enrichImageDraft({}, { parsed: slip({ target_account_number: "5555555555" }), catalog, text: "" }),
    /chưa đối chiếu được TK nguồn \(…1959\) và TK nhận \(…5555\).*Live DB không thay đổi/,
  );
});

test("a transfer to an unknown third party falls through to the normal expense flow", async () => {
  const reads = { listAccountBalances: async () => [], listAccountCandidates: async () => [{ name: "Vcb Salad", type: "bank" }], suggestCategory: async () => null };
  const view = await createDraftEnrichment({ reads }).enrichImageDraft({}, {
    parsed: slip({ source_account_number: "7777777777", target_account_number: "8888888888", type: "transfer" }), catalog, text: "",
  });
  assert.notEqual(view.draft.type, "transfer");
  assert.equal(view.needsAccountChoice, true);
});
