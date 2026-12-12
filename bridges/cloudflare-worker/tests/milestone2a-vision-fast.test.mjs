import test from "node:test";
import assert from "node:assert/strict";
import { createProviderCatalog } from "../src/telegram/agent/provider_catalog.mjs";
import { createVisionRouter } from "../src/vision/router.mjs";
import { runtimeConfig as config } from "../src/infrastructure/config.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonResponse = (content) => new Response(
  JSON.stringify({ choices: [{ message: { content } }] }),
  { status: 200, headers: { "Content-Type": "application/json" } },
);
const imageMessages = [
  {
    role: "user",
    content: [
      { type: "text", text: "Parse bill" },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,FAKE_IMG_DATA" } },
    ],
  },
];

const FULL_VISION_ENV = {
  GROQ_API_KEY: "gsk-groq-secret",
  AI: { run: async () => ({ response: '{"amount":1000}' }) },
  GEMINI_API_KEY: "gemini-secret",
  OPENROUTER_API_KEY: "or-secret",
  MISTRAL_API_KEY: "mistral-secret",
  GITHUB_TOKEN: "gh-secret",
  DEEPSEEK_API_KEY: "deepseek-secret",
  NVIDIA_API_KEY: "nvidia-secret",
};

test("Vision priority order is groq (when live/configured) -> nvidia -> gemini -> openrouter -> mistral -> github -> cloudflare", async () => {
  const fetchMock = async (url) => {
    const s = String(url);
    if (s.includes("api.groq.com/openai/v1/models")) {
      return new Response(JSON.stringify({
        data: [{ id: "meta-llama/llama-4-scout-17b-16e-instruct" }],
      }), { status: 200 });
    }
    if (s.includes("integrate.api.nvidia.com/v1/models")) {
      return new Response(JSON.stringify({
        data: [
          { id: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
          { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning" },
        ],
      }), { status: 200 });
    }
    if (s.includes("generativelanguage.googleapis.com/v1beta/models")) {
      return new Response(JSON.stringify({
        models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }],
      }), { status: 200 });
    }
    if (s.includes("openrouter.ai/api/v1/models")) {
      return new Response(JSON.stringify({
        data: [
          {
            id: "qwen/qwen2.5-vl-72b-instruct:free",
            pricing: { prompt: "0", completion: "0" },
            supported_parameters: ["tools"],
            architecture: { input_modalities: ["text", "image"] },
          },
        ],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };

  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });

  const providers = await router.selectProviders(FULL_VISION_ENV, { hasImage: true });
  assert.deepEqual(
    [...new Set(providers.map((p) => p.name))],
    ["groq", "nvidia", "gemini", "openrouter", "mistral", "github", "cloudflare"],
  );
  assert.equal(providers[0].model, "meta-llama/llama-4-scout-17b-16e-instruct");
  assert.equal(providers[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(providers[0].key, "gsk-groq-secret");
  assert.deepEqual(providers[0].capabilities, { text: true, vision: true });
  assert.equal(providers[1].name, "nvidia");
  assert.equal(providers[1].model, "nvidia/nemotron-3.5-super-vl-120b-a12b");

  const caps = await router.inspectCapabilities(FULL_VISION_ENV);
  assert.deepEqual(caps.vision_order, ["groq", "nvidia", "gemini", "openrouter", "mistral", "github", "cloudflare"]);
  assert.equal(caps.vision_providers[0].name, "groq");
  assert.equal(caps.vision_providers[0].model, "meta-llama/llama-4-scout-17b-16e-instruct");
});

test("Groq vision is skipped cleanly when live /models has no vision model (prevents groq:404)", async () => {
  const fetchMock = async (url) => {
    const s = String(url);
    if (s.includes("api.groq.com/openai/v1/models")) {
      return new Response(JSON.stringify({
        data: [{ id: "qwen/qwen3.8-27b" }, { id: "openai/gpt-oss-120b" }],
      }), { status: 200 });
    }
    if (s.includes("integrate.api.nvidia.com/v1/models")) {
      return new Response(JSON.stringify({
        data: [{ id: "nvidia/nemotron-3.5-super-vl-120b-a12b" }],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };

  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });

  const providers = await router.selectProviders({ GROQ_API_KEY: "gsk-groq-secret", NVIDIA_API_KEY: "nvapi-secret" }, { hasImage: true });
  assert.deepEqual(providers.map((p) => p.name), ["nvidia"]);
  assert.equal(providers[0].model, "nvidia/nemotron-3.5-super-vl-120b-a12b");
});

test("Groq Vision rank-0 executes first on image requests and sends OpenAI-compatible payload without leaking keys", async () => {
  const requests = [];
  const fetchMock = async (url, init = {}) => {
    const s = String(url);
    if (s.includes("api.groq.com/openai/v1/models")) {
      return new Response(JSON.stringify({ data: [{ id: "meta-llama/llama-4-scout-17b-16e-instruct" }] }), { status: 200 });
    }
    if (s.includes("v1beta/models")) return new Response("err", { status: 503 });
    if (s.includes("openrouter.ai/api/v1/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    requests.push({ url: s, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    if (s === "https://api.groq.com/openai/v1/chat/completions") {
      return jsonResponse('{"kind":"transaction","amount":55000,"type":"expense"}');
    }
    return new Response("unexpected", { status: 500 });
  };

  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });

  const out = await router.callWithFallback(
    { GROQ_API_KEY: "gsk-groq-secret", GEMINI_API_KEY: "gemini-secret" },
    { hasImage: true, messages: imageMessages, responseFormat: { type: "json_object" } },
  );

  assert.equal(out.provider.name, "groq");
  assert.equal(out.provider.model, "meta-llama/llama-4-scout-17b-16e-instruct");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(requests[0].headers.Authorization, "Bearer gsk-groq-secret");
  assert.equal(requests[0].body.model, "meta-llama/llama-4-scout-17b-16e-instruct");
  assert.deepEqual(requests[0].body.response_format, { type: "json_object" });
  assert.equal(requests[0].body.tools, undefined);
  assert.equal(requests[0].body.tool_choice, undefined);
  assert.ok(!JSON.stringify(out.attempts).includes("gsk-groq-secret"));
});

test("default hedgeAfterMs=2500 on image calls hedges to Gemini/OpenRouter when rank-0 Groq stalls", async () => {
  const started = [];
  let groqStartedAt = 0;
  let geminiStartedAt = 0;

  const fetchMock = async (url, init = {}) => {
    const s = String(url);
    if (s.includes("api.groq.com/openai/v1/models")) {
      return new Response(JSON.stringify({ data: [{ id: "meta-llama/llama-4-scout-17b-16e-instruct" }] }), { status: 200 });
    }
    if (s.includes("v1beta/models")) {
      return new Response(JSON.stringify({
        models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }],
      }), { status: 200 });
    }
    if (s.includes("openrouter.ai/api/v1/models")) {
      return new Response(JSON.stringify({
        data: [{
          id: "qwen/qwen2.5-vl-72b-instruct:free",
          pricing: { prompt: "0", completion: "0" },
          supported_parameters: ["tools"],
          architecture: { input_modalities: ["text", "image"] },
        }],
      }), { status: 200 });
    }
    if (s.includes("api.groq.com/openai/v1/chat/completions")) {
      groqStartedAt = Date.now();
      started.push("groq");
      // Stall well past default 2500ms hedge window
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 8000);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          resolve();
        }, { once: true });
      });
      return jsonResponse('{"amount":999999}');
    }
    if (s.includes("generativelanguage.googleapis.com")) {
      geminiStartedAt = Date.now();
      started.push("gemini");
      await delay(20);
      return jsonResponse('{"amount":45000,"type":"expense"}');
    }
    return new Response("unexpected", { status: 500 });
  };

  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });

  const begin = Date.now();
  // Intentionally omit hedgeAfterMs to verify the 2500ms default for hasImage: true
  const out = await router.callWithFallback(
    { GROQ_API_KEY: "gsk-groq-secret", GEMINI_API_KEY: "gemini-secret", OPENROUTER_API_KEY: "or-secret" },
    {
      hasImage: true,
      messages: imageMessages,
      responseFormat: { type: "json_object" },
      perProviderTimeoutMs: 6000,
      totalBudgetMs: 10000,
    },
  );
  const totalElapsed = Date.now() - begin;
  const hedgeDelta = geminiStartedAt - groqStartedAt;

  assert.deepEqual(started, ["groq", "gemini"]);
  assert.equal(out.provider.name, "gemini");
  assert.equal(JSON.parse(out.data.choices[0].message.content).amount, 45000);
  assert.ok(hedgeDelta >= 2300 && hedgeDelta < 3500, `expected hedge around 2500ms, got ${hedgeDelta}ms`);
  assert.ok(totalElapsed < 4500, `expected fast hedged completion < 4500ms, got ${totalElapsed}ms`);
});

test("backwards compatibility when GROQ_API_KEY is absent: keeps gemini -> openrouter -> mistral -> github -> cloudflare order", async () => {
  const fetchMock = async (url) => {
    const s = String(url);
    if (s.includes("v1beta/models")) {
      return new Response(JSON.stringify({
        models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }],
      }), { status: 200 });
    }
    if (s.includes("openrouter.ai/api/v1/models")) {
      return new Response(JSON.stringify({
        data: [{
          id: "qwen/qwen2.5-vl-72b-instruct:free",
          pricing: { prompt: "0", completion: "0" },
          supported_parameters: ["tools"],
          architecture: { input_modalities: ["text", "image"] },
        }],
      }), { status: 200 });
    }
    if (s.includes("generativelanguage.googleapis.com")) {
      return jsonResponse('{"amount":120000,"type":"expense"}');
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };

  const envWithoutGroq = {
    AI: { run: async () => ({ response: '{"amount":1000}' }) },
    GEMINI_API_KEY: "gemini-secret",
    OPENROUTER_API_KEY: "or-secret",
    MISTRAL_API_KEY: "mistral-secret",
    GITHUB_TOKEN: "gh-secret",
  };

  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const router = createVisionRouter({ fetch: fetchMock, buildTelegramProviderList });

  const providers = await router.selectProviders(envWithoutGroq, { hasImage: true });
  assert.deepEqual(
    providers.map((p) => p.name),
    ["gemini", "openrouter", "mistral", "github", "cloudflare"],
  );
  assert.ok(!providers.some((p) => p.name === "groq"));

  const out = await router.callWithFallback(
    { GEMINI_API_KEY: "gemini-secret", OPENROUTER_API_KEY: "or-secret" },
    { hasImage: true, messages: imageMessages, responseFormat: { type: "json_object" } },
  );
  assert.equal(out.provider.name, "gemini");
  assert.equal(JSON.parse(out.data.choices[0].message.content).amount, 120000);
});

test("text-only calls (hasImage: false) keep Groq text models and do not trigger image vision model", async () => {
  const fetchMock = async (url) => {
    if (String(url).includes("api.groq.com/openai/v1/models")) {
      return new Response(JSON.stringify({
        data: [{ id: "llama-3.3-70b-versatile" }],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };

  const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchMock, config });
  const textProviders = await buildTelegramProviderList({ GROQ_API_KEY: "gsk-groq-secret" }, false);
  assert.equal(textProviders.length, 1);
  assert.equal(textProviders[0].name, "groq");
  assert.equal(textProviders[0].model, "llama-3.3-70b-versatile");
  assert.deepEqual(textProviders[0].capabilities, { text: true, vision: false });
});
