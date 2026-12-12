/**
 * Purpose: Route text and image AI requests across configured providers with capability filtering and fallback.
 * Owns: Capability-based provider selection, ordered vision fallback (Groq -> Cloudflare -> Gemini -> OpenRouter -> Mistral -> GitHub) with default 2500ms hedged starts for images, and bounded timeouts.
 * Dependencies: Injected fetch, buildTelegramProviderList, and core PublicError.
 * Invariants: Image payloads are never sent to text-only providers; logs/attempts never include images, card numbers, or API keys.
 */
import { PublicError } from "../core/errors.mjs";
import { requestTelegramProvider } from "../telegram/agent/provider_client.mjs";

const VISION_PRIORITY = {
  groq: 0,
  nvidia: 1,
  gemini: 2,
  openrouter: 3,
  mistral: 4,
  github: 5,
  cloudflare: 6,
  custom: 7,
};

const DEFAULT_IMAGE_HEDGE_AFTER_MS = 2500;

function visionRank(provider) {
  const name = String(provider?.name || "").toLowerCase();
  return Object.hasOwn(VISION_PRIORITY, name) ? VISION_PRIORITY[name] : 10;
}

function containsJsonObject(content) {
  const text = String(content || "").trim();
  if (!text) return false;
  const candidates = [text];
  const fencedMatches = text.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi);
  for (const match of fencedMatches) {
    if (match?.[1]) candidates.push(match[1].trim());
  }
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  if (candidates.some((candidate) => {
    try {
      const value = JSON.parse(candidate);
      return value !== null && typeof value === "object" && !Array.isArray(value);
    } catch {
      return false;
    }
  })) return true;

  // Balanced-brace fallback when valid JSON is surrounded by prose containing stray braces.
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === "{") depth++;
      else if (char === "}" && --depth === 0) {
        try {
          const value = JSON.parse(text.slice(start, index + 1));
          if (value !== null && typeof value === "object" && !Array.isArray(value)) return true;
        } catch {}
        break;
      }
    }
  }
  return false;
}

export function createVisionRouter({ fetch: fetchApi, buildTelegramProviderList }) {
  async function selectProviders(env, { hasImage = false } = {}) {
    const raw = await buildTelegramProviderList(env, Boolean(hasImage));
    const list = Array.isArray(raw) ? raw : [];
    if (!hasImage) return list;
    return list
      .filter((p) => p?.capabilities?.vision === true)
      .sort((a, b) => visionRank(a) - visionRank(b));
  }

  async function inspectCapabilities(env) {
    const [visionList, textList] = await Promise.all([
      selectProviders(env, { hasImage: true }),
      selectProviders(env, { hasImage: false }),
    ]);
    const summarize = (p) => ({
      name: p.name,
      model: p.model,
      capabilities: p.capabilities || { text: true, vision: false },
    });
    return {
      capability_filter: "vision",
      vision_order: ["groq", "nvidia", "gemini", "openrouter", "mistral", "github", "cloudflare"],
      vision_providers: visionList.map(summarize),
      text_provider_count: textList.length,
    };
  }

  async function callWithFallback(
    env,
    {
      hasImage = false,
      messages,
      tools = null,
      responseFormat = null,
      perProviderTimeoutMs = 12000,
      totalBudgetMs = 25000,
      hedgeAfterMs = undefined,
      onAttempt = null,
    },
  ) {
    const effectiveHedgeAfterMs = hedgeAfterMs === undefined
      ? (hasImage ? DEFAULT_IMAGE_HEDGE_AFTER_MS : null)
      : hedgeAfterMs;
    const providers = await selectProviders(env, { hasImage });
    if (!providers.length) {
      throw new PublicError(
        hasImage
          ? "Không có provider vision nào khả dụng. Hãy kiểm tra GROQ_API_KEY, Workers AI binding AI, GEMINI_API_KEY, OPENROUTER_API_KEY hoặc MISTRAL_API_KEY."
          : "Chưa cấu hình AI provider nào khả dụng.",
      );
    }

    const deadline = Date.now() + totalBudgetMs;
    const attempts = [];

    // Never throws: a failed attempt is recorded and resolves to { ok: false }.
    async function runProvider(provider, timeoutMs) {
      const startedAt = Date.now();
      if (typeof onAttempt === "function") onAttempt(provider);
      const fail = (status) => {
        attempts.push({ name: provider.name, model: provider.model, ok: false, status, latency_ms: Date.now() - startedAt });
        return { ok: false };
      };
      try {
        const response = await requestTelegramProvider(
          { fetch: fetchApi },
          provider,
          messages,
          tools,
          timeoutMs,
          { responseFormat, capMs: perProviderTimeoutMs },
        );
        if (!response.ok) return fail(response.status);
        const rawBody = await response.text();
        let data;
        try {
          data = JSON.parse(rawBody);
        } catch {
          return fail("invalid_json");
        }
        if (responseFormat?.type === "json_object"
            && !containsJsonObject(data?.choices?.[0]?.message?.content)) {
          return fail("invalid_json");
        }
        const latencyMs = Date.now() - startedAt;
        attempts.push({ name: provider.name, model: provider.model, ok: true, status: response.status, latency_ms: latencyMs });
        return { ok: true, provider, response, rawBody, data, latencyMs };
      } catch (err) {
        const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
        return fail(err?.providerStatus || (timedOut ? "timeout" : "network_error"));
      }
    }

    // The next provider starts when the running one fails, or after hedgeAfterMs while it is still pending.
    const running = new Set();
    let next = 0;
    let launchedAt = 0;
    const launch = () => {
      const remainingMs = deadline - Date.now();
      if (next >= providers.length || remainingMs < 1500) return false;
      const task = runProvider(providers[next++], Math.min(perProviderTimeoutMs, remainingMs))
        .then((result) => ({ task, result }));
      running.add(task);
      launchedAt = Date.now();
      return true;
    };

    launch();
    while (running.size) {
      let timer;
      const racers = [...running];
      if (effectiveHedgeAfterMs && next < providers.length) {
        racers.push(new Promise((resolve) => {
          timer = setTimeout(() => resolve({ hedge: true }), Math.max(0, launchedAt + effectiveHedgeAfterMs - Date.now()));
        }));
      }
      const settled = await Promise.race(racers);
      clearTimeout(timer);
      if (settled.hedge) {
        if (!launch()) next = providers.length;
        continue;
      }
      running.delete(settled.task);
      if (settled.result.ok) {
        const { provider, response, rawBody, data, latencyMs } = settled.result;
        return { provider, response, rawBody, data, latencyMs, attempts };
      }
      if (!running.size) launch();
    }

    const tried = attempts.map((a) => `${a.name}:${a.status}`).join(", ") || "none";
    const needsAgreement = attempts.some((attempt) => attempt.name === "cloudflare" && attempt.status === "license_required");
    throw new PublicError(
      hasImage
        ? needsAgreement
          ? `Workers AI chưa sẵn sàng (${tried}). Model Meta yêu cầu bạn submit the prompt 'agree' một lần sau khi đọc License/AUP, rồi gửi lại ảnh; DB chưa thay đổi.`
          : `Không provider vision nào đọc được ảnh lúc này (${tried}). Kiểm tra GROQ_API_KEY / Workers AI binding AI / GEMINI_API_KEY / OPENROUTER_API_KEY / MISTRAL_API_KEY.`
        : `Tất cả AI provider đều lỗi (${tried}).`,
    );
  }

  return { selectProviders, inspectCapabilities, callWithFallback };
}
