import test from "node:test";
import assert from "node:assert/strict";
import { createProviderCatalog } from "../src/telegram/agent/provider_catalog.mjs";
import { createVisionRouter } from "../src/vision/router.mjs";
import { createAiModelsRoute } from "../src/http/routes/ai_models.mjs";
import { createSamsungParser } from "../src/samsung/parser.mjs";
import { runtimeConfig as config } from "../src/infrastructure/config.mjs";
import { PublicError } from "../src/core/errors.mjs";

const ALL_KEYS_ENV = {
  BRIDGE_API_TOKEN: "test-bridge-token",
  DEEPSEEK_API_KEY: "sk-deepseek-secret",
  GROQ_API_KEY: "gsk-groq-secret",
  NVIDIA_API_KEY: "nvapi-secret",
  MISTRAL_API_KEY: "mistral-secret",
  OPENROUTER_API_KEY: "or-secret",
  GEMINI_API_KEY: "gemini-secret",
};

test("provider_catalog keeps groq vision rank 0 (when live) + nvidia vision + gemini-2.5-flash/2.0-flash, filters out text-only providers for images, and orders Groq -> NVIDIA -> Gemini -> OpenRouter -> Mistral", async () => {
  const fetchMock = async (url) => {
    if (String(url).includes("api.groq.com/openai/v1/models")) {
      return new Response(JSON.stringify({
        data: [{ id: "meta-llama/llama-4-scout-17b-16e-instruct" }],
      }), { status: 200 });
    }
    if (String(url).includes("integrate.api.nvidia.com/v1/models")) {
      return new Response(JSON.stringify({
        data: [
          { id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
          { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning" },
        ],
      }), { status: 200 });
    }
    if (String(url).includes("generativelanguage.googleapis.com")) {
      return new Response(JSON.stringify({
        models: [
          { name: "models/gemini-2.0-flash", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-2.5-flash-tts", supportedGenerationMethods: ["generateContent"] },
        ],
      }), { status: 200 });
    }
    if (String(url).includes("openrouter.ai")) {
      return new Response(JSON.stringify({
        data: [
          { id: "deepseek/deepseek-chat:free", pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], architecture: { input_modalities: ["text"] } },
          { id: "qwen/qwen2.5-vl-72b-instruct:free", pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image"] } },
        ],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };

  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const visionList = await buildTelegramProviderList(ALL_KEYS_ENV, true);

  assert.ok(visionList.length >= 6);
  const names = visionList.map((p) => p.name);
  assert.ok(!names.includes("deepseek"), "deepseek must never receive images");
  assert.deepEqual([...new Set(names)], ["groq", "nvidia", "gemini", "openrouter", "mistral"]);
  assert.equal(visionList[0].name, "groq");
  assert.equal(visionList[0].model, "meta-llama/llama-4-scout-17b-16e-instruct");
  assert.equal(visionList[1].name, "nvidia");
  assert.equal(visionList[1].model, "nvidia/nemotron-3.5-super-vl-120b-a12b");
  assert.equal(visionList[2].model, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning");
  assert.equal(visionList[3].name, "gemini");
  assert.equal(visionList[3].model, "gemini-2.5-flash");
  assert.equal(visionList[4].model, "gemini-2.0-flash");
  assert.equal(visionList.find((p) => p.name === "openrouter").model, "qwen/qwen2.5-vl-72b-instruct:free");
  assert.equal(visionList.find((p) => p.name === "mistral").model, "pixtral-12b-2409");
});

test("provider_catalog falls back to real Gemini flash models when discovery fails", async () => {
  const fetchMock = async () => new Response("error", { status: 503 });
  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const visionList = await buildTelegramProviderList({ GEMINI_API_KEY: "gemini-secret" }, true);
  assert.deepEqual(visionList.map((p) => p.model), ["gemini-2.5-flash", "gemini-2.0-flash"]);
});

test("visionRouter falls back Gemini -> OpenRouter on HTTP 429 and never leaks keys or images in attempts", async () => {
  const calledUrls = [];
  const fetchMock = async (url) => {
    const s = String(url);
    if (s.includes("api.groq.com/openai/v1/models")) {
      return new Response(JSON.stringify({ data: [{ id: "meta-llama/llama-4-scout-17b-16e-instruct" }] }), { status: 200 });
    }
    if (s.includes("v1beta/models?")) return new Response("err", { status: 500 });
    if (s.includes("openrouter.ai/api/v1/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    calledUrls.push(s);
    if (s.includes("api.groq.com/openai/v1/chat/completions")) {
      return new Response(JSON.stringify({ error: "rate limited" }), { status: 429 });
    }
    if (s.includes("generativelanguage.googleapis.com")) {
      return new Response(JSON.stringify({ error: "quota exceeded" }), { status: 429 });
    }
    if (s.includes("openrouter.ai/api/v1/chat/completions")) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: "{\"amount\":45000}" } }],
      }), { status: 200 });
    }
    return new Response("unexpected", { status: 500 });
  };

  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });

  const out = await router.callWithFallback(
    {
      DEEPSEEK_API_KEY: "sk-deepseek-secret",
      GROQ_API_KEY: "gsk-groq-secret",
      GEMINI_API_KEY: "gemini-secret",
      OPENROUTER_API_KEY: "or-secret",
      MISTRAL_API_KEY: "mistral-secret",
    },
    {
      hasImage: true,
      messages: [
        { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,FAKE_IMG_DATA" } }] },
      ],
    },
  );

  assert.equal(out.provider.name, "openrouter");
  assert.ok(calledUrls.every((u) => !u.includes("deepseek")));
  assert.ok(calledUrls[0].includes("api.groq.com/openai/v1/chat/completions"));
  const attemptsJson = JSON.stringify(out.attempts);
  assert.ok(!attemptsJson.includes("FAKE_IMG_DATA"));
  assert.ok(!attemptsJson.includes("gsk-groq-secret"));
  assert.ok(!attemptsJson.includes("gemini-secret"));
  assert.ok(!attemptsJson.includes("or-secret"));
  assert.equal(out.attempts.at(-1).ok, true);
});

test("visionRouter falls through when a vision provider returns prose instead of requested JSON", async () => {
  const calls = [];
  const fetchMock = async (url) => {
    calls.push(String(url));
    if (String(url).includes("openrouter.ai/api/v1/models")) {
      return new Response(JSON.stringify({ data: [{ id: "qwen/qwen2.5-vl-72b-instruct:free", pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image"] } }] }), { status: 200 });
    }
    if (String(url).includes("generativelanguage.googleapis.com/v1beta/models")) return new Response("error", { status: 503 });
    if (String(url).includes("generativelanguage.googleapis.com")) return new Response(JSON.stringify({ choices: [{ message: { content: "Đây là ảnh hóa đơn." } }] }), { status: 200 });
    if (String(url).includes("openrouter.ai/api/v1/chat/completions")) return new Response(JSON.stringify({ choices: [{ message: { content: '{"amount":45000}' } }] }), { status: 200 });
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });
  const out = await router.callWithFallback(
    { GEMINI_API_KEY: "gemini-secret", OPENROUTER_API_KEY: "openrouter-secret" },
    { hasImage: true, responseFormat: { type: "json_object" }, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,FAKE" } }] }] },
  );
  assert.equal(out.provider.name, "openrouter");
  assert.deepEqual(out.attempts.map((attempt) => attempt.status), ["invalid_json", "invalid_json", 200]);
  assert.ok(calls.some((url) => url.includes("openrouter.ai/api/v1/chat/completions")));
});

test("visionRouter throws clear PublicError when only text-only providers are configured for an image", async () => {
  const fetchMock = async () => new Response(JSON.stringify({ data: [] }), { status: 200 });
  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });

  await assert.rejects(
    () => router.callWithFallback(
      { DEEPSEEK_API_KEY: "sk-deepseek" },
      { hasImage: true, messages: [{ role: "user", content: "hi" }] },
    ),
    (err) => err instanceof PublicError && /Không có provider vision nào khả dụng/i.test(err.message),
  );
});

test("GET /api/ai-models?capability=vision returns ordered vision providers without leaking keys", async () => {
  const fetchMock = async () => new Response(JSON.stringify({ data: [], models: [] }), { status: 200 });
  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const visionRouter = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });
  const handleAiModels = createAiModelsRoute({ fetch: fetchMock, config, visionRouter });

  const url = new URL("https://bridge.test/api/ai-models?capability=vision");
  const req = new Request(url, { headers: { "X-Bridge-Token": "test-bridge-token" } });
  const res = await handleAiModels(req, ALL_KEYS_ENV, url, {});
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.ok(!raw.includes("gsk-groq-secret"));
  assert.ok(!raw.includes("gemini-secret"));
  assert.ok(!raw.includes("or-secret"));
  assert.ok(!raw.includes("mistral-secret"));
  const body = JSON.parse(raw);
  assert.equal(body.capability_filter, "vision");
  assert.deepEqual([...new Set(body.vision_providers.map((p) => p.name))], ["nvidia", "gemini", "openrouter", "mistral"]);
});

test("Workers AI binding is exposed as a keyless vision provider and returns an OpenAI-compatible response", async () => {
  const bindingCalls = [];
  const env = {
    AI: {
      run: async (model, input) => {
        bindingCalls.push({ model, input });
        return { response: '{"amount":45000}', tool_calls: [] };
      },
    },
  };
  const fetchMock = async () => {
    throw new Error("Workers AI must not use fetch");
  };
  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const providers = await buildTelegramProviderList(env, true);
  const provider = providers.find((item) => item.name === "cloudflare");
  assert.equal(providers[0]?.name, "cloudflare");
  assert.equal(provider?.model, "@cf/meta/llama-3.2-11b-vision-instruct");
  assert.deepEqual(provider?.capabilities, { text: true, vision: true });

  const { requestTelegramProvider } = await import("../src/telegram/agent/provider_client.mjs");
  const response = await requestTelegramProvider({ fetch: fetchMock }, provider, [
    { role: "system", content: "Parse the image as JSON." },
    { role: "user", content: [{ type: "text", text: "Receipt" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,FAKE_IMG_DATA" } }] },
  ], [], 10000);
  const data = await response.json();

  assert.equal(bindingCalls.length, 1);
  assert.equal(bindingCalls[0].input.image, "data:image/jpeg;base64,FAKE_IMG_DATA");
  assert.equal(data.choices[0].message.content, '{"amount":45000}');
});

test("Workers AI structured vision reads the image without a system prompt, then converts the transcript with a text model", async () => {
  const calls = [];
  const provider = {
    name: "cloudflare",
    model: "@cf/meta/llama-3.2-11b-vision-instruct",
    transport: "workers-ai",
    capabilities: { text: true, vision: true },
    binding: {
      run: async (model, input) => {
        calls.push({ model, input });
        // Llama 3.2 Vision ignores the image whenever a system message is present.
        if (input.image) {
          return input.messages?.some((message) => message.role === "system")
            ? { response: "Tôi không thể phân tích ảnh vì ảnh không được cung cấp." }
            : { response: "PS: -18,000 VND\nND: GIAO DICH TAI 7ELEVEN_1163, VNM\nHM CON LAI: 29,477,413 VND" };
        }
        const draft = { kind: "transaction", amount: 18000, type: "expense", account_name: null, matched_account_id: null, shop_source: "7ELEVEN", confidence: 0.8 };
        // Real JSON-mode results carry both the OpenAI-style choices and a pre-parsed `response` object.
        return { choices: [{ message: { role: "assistant", content: JSON.stringify(draft) } }], response: draft };
      },
    },
  };
  const { requestTelegramProvider } = await import("../src/telegram/agent/provider_client.mjs");
  const response = await requestTelegramProvider({ fetch: async () => { throw new Error("unexpected fetch"); } }, provider, [
    { role: "system", content: "Return only JSON. Catalog: Vcb Digi" },
    { role: "user", content: [{ type: "text", text: "Bill" }, { type: "image_url", image_url: { url: "data:image/png;base64,FAKE" } }] },
  ], [], 10000, { responseFormat: { type: "json_object" } });
  const data = await response.json();

  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, "@cf/meta/llama-3.2-11b-vision-instruct");
  assert.equal(calls[0].input.image, "data:image/png;base64,FAKE");
  assert.ok(!calls[0].input.messages, "the vision step must use a plain prompt, not chat messages");
  assert.equal(typeof calls[0].input.prompt, "string");
  assert.notEqual(calls[1].model, calls[0].model, "JSON conversion must use a text model");
  assert.equal(calls[1].model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  assert.equal(calls[1].input.image, undefined);
  assert.equal(calls[1].input.messages[0].role, "system");
  assert.match(calls[1].input.messages[0].content, /Catalog: Vcb Digi/);
  assert.match(calls[1].input.messages.at(-1).content, /HM CON LAI: 29,477,413 VND/);
  assert.equal(JSON.parse(data.choices[0].message.content).amount, 18000);
});

test("Workers AI skips a retired JSON model and reports a safe error code when every model fails", async () => {
  const retired = "5028: @cf/meta/llama-3.3-70b-instruct-fp8-fast was deprecated on 2026-05-30. PRIVATE_DETAIL";
  const draft = { kind: "transaction", amount: 18000, type: "expense" };
  const makeProvider = (textBehaviour) => ({
    name: "cloudflare",
    model: "@cf/meta/llama-3.2-11b-vision-instruct",
    transport: "workers-ai",
    capabilities: { text: true, vision: true },
    binding: {
      run: async (model, input) => {
        if (input.image) return { response: "PS: -18,000 VND" };
        return textBehaviour(model);
      },
    },
  });
  const messages = [
    { role: "system", content: "Return JSON." },
    { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,FAKE" } }] },
  ];
  const { requestTelegramProvider } = await import("../src/telegram/agent/provider_client.mjs");
  const noFetch = async () => { throw new Error("unexpected fetch"); };

  const recovered = await requestTelegramProvider({ fetch: noFetch }, makeProvider((model) => {
    if (model.includes("70b")) throw new Error(retired);
    return { choices: [{ message: { content: JSON.stringify(draft) } }] };
  }), messages, null, 10000, { responseFormat: { type: "json_object" } });
  assert.equal(JSON.parse((await recovered.json()).choices[0].message.content).amount, 18000);

  await assert.rejects(
    () => requestTelegramProvider({ fetch: noFetch }, makeProvider(() => { throw new Error(retired); }), messages, null, 10000, { responseFormat: { type: "json_object" } }),
    (error) => error.providerStatus === "ai_error_5028" && !error.message.includes("PRIVATE_DETAIL"),
  );
});

test("Workers AI is fallback after Gemini and reports model agreement failures without exposing provider details", async () => {
  const agreementText = "Model Agreement: Prior to using this model, you must submit the prompt 'agree'. PRIVATE_ACCOUNT_DETAIL";
  const env = {
    GEMINI_API_KEY: "gemini-secret",
    AI: {
      run: async () => { throw new Error(agreementText); },
    },
  };
  const fetchMock = async (url) => {
    if (String(url).includes("generativelanguage.googleapis.com")) {
      return new Response(JSON.stringify({ models: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });
  const providers = await router.selectProviders(env, { hasImage: true });
  assert.equal(providers[0].name, "gemini");
  assert.equal(providers.at(-1).name, "cloudflare");

  await assert.rejects(
    () => router.callWithFallback({ AI: env.AI }, {
      hasImage: true,
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,FAKE" } }] }],
    }),
    (err) => err instanceof PublicError
      && /cloudflare:license_required/.test(err.message)
      && /submit the prompt/i.test(err.message)
      && !err.message.includes("PRIVATE_ACCOUNT_DETAIL"),
  );
});

test("Samsung parser uses Vision Router with live account IDs and emits classification metadata", async () => {
  const calls = [];
  const visionRouter = {
    callWithFallback: async (env, input) => {
      calls.push({ env, input });
      return {
        provider: { name: "cloudflare", model: "@cf/meta/llama-3.2-11b-vision-instruct" },
        data: { choices: [{ message: { content: JSON.stringify({
          kind: "transaction",
          amount: 45000,
          type: "expense",
          account_name: "Vcb Digi",
          confidence: 0.96,
          matched_account_id: "acc-vcb-digi",
          notes: "Cafe",
        }) } }] },
      };
    },
  };
  const parser = createSamsungParser({
    visionRouter,
    loadContext: async () => ({
      accounts: [{ id: "acc-vcb-digi", name: "Vcb Digi", type: "bank" }],
      aliases: [{ alias: "vd", target_type: "account", target_name: "Vcb Digi" }],
    }),
  });

  const env = { AI: {} };
  const draft = await parser(env, { text: "cafe", imageBase64: "FAKE_IMG_DATA" });
  assert.equal(draft.kind, "transaction");
  assert.equal(draft.confidence, 0.96);
  assert.equal(draft.matched_account_id, "acc-vcb-digi");
  assert.equal(calls[0].env, env);
  assert.equal(calls[0].input.hasImage, true);
  const systemPrompt = calls[0].input.messages[0].content;
  assert.match(systemPrompt, /acc-vcb-digi/);
  assert.match(systemPrompt, /Vcb Digi/);
  assert.match(systemPrompt, /"vd" -> "Vcb Digi"/);
});

test("Samsung parser extracts one valid JSON object from provider commentary and code fences", async () => {
  const parser = createSamsungParser({
    loadContext: async () => ({ accounts: [], aliases: [] }),
    visionRouter: {
      callWithFallback: async () => ({
        data: { choices: [{ message: { content: 'Kết quả OCR:\n```json\n{"kind":"transaction","amount":18000,"confidence":0.92,"account_name":null}\n```' } }] },
      }),
    },
  });
  const draft = await parser({}, { text: "bill", imageBase64: "FAKE" });
  assert.equal(draft.amount, 18000);
  assert.equal(draft.confidence, 0.92);
});
