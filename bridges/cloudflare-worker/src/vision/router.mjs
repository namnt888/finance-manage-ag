/**
 * Purpose: Route text and image AI requests across configured providers with capability filtering and fallback.
 * Owns: Capability-based provider selection, ordered vision fallback (Cloudflare -> Gemini -> OpenRouter -> Mistral), and bounded timeouts.
 * Dependencies: Injected fetch, buildTelegramProviderList, and core PublicError.
 * Invariants: Image payloads are never sent to text-only providers; logs/attempts never include images, card numbers, or API keys.
 */
import { PublicError } from "../core/errors.mjs";
import { requestTelegramProvider } from "../telegram/agent/provider_client.mjs";

const VISION_PRIORITY = {
  cloudflare: 0,
  gemini: 1,
  openrouter: 2,
  mistral: 3,
  github: 4,
  custom: 5,
};

function visionRank(provider) {
  const name = String(provider?.name || "").toLowerCase();
  return Object.hasOwn(VISION_PRIORITY, name) ? VISION_PRIORITY[name] : 10;
}

function containsJsonObject(content) {
  const text = String(content || "").trim();
  if (!text) return false;
  const candidates = [text];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  return candidates.some((candidate) => {
    try {
      const value = JSON.parse(candidate);
      return value !== null && typeof value === "object" && !Array.isArray(value);
    } catch {
      return false;
    }
  });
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
      vision_order: ["cloudflare", "gemini", "openrouter", "mistral"],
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
      perProviderTimeoutMs = 10000,
      totalBudgetMs = 20000,
      onAttempt = null,
    },
  ) {
    const providers = await selectProviders(env, { hasImage });
    if (!providers.length) {
      throw new PublicError(
        hasImage
          ? "Không có provider vision nào khả dụng. Hãy kiểm tra Workers AI binding AI, GEMINI_API_KEY, OPENROUTER_API_KEY hoặc MISTRAL_API_KEY."
          : "Chưa cấu hình AI provider nào khả dụng.",
      );
    }

    const deadline = Date.now() + totalBudgetMs;
    const attempts = [];

    for (const provider of providers) {
      const remainingMs = deadline - Date.now();
      if (remainingMs < 1500) break;
      const timeoutMs = Math.min(perProviderTimeoutMs, remainingMs);
      const startedAt = Date.now();
      if (typeof onAttempt === "function") onAttempt(provider);

      try {
        const response = await requestTelegramProvider(
          { fetch: fetchApi },
          provider,
          messages,
          tools,
          timeoutMs,
          { responseFormat },
        );
        const latencyMs = Date.now() - startedAt;
        if (!response.ok) {
          attempts.push({ name: provider.name, model: provider.model, ok: false, status: response.status, latency_ms: latencyMs });
          continue;
        }
        const rawBody = await response.text();
        let data;
        try {
          data = JSON.parse(rawBody);
        } catch {
          attempts.push({ name: provider.name, model: provider.model, ok: false, status: "invalid_json", latency_ms: latencyMs });
          continue;
        }
        if (responseFormat?.type === "json_object"
            && !containsJsonObject(data?.choices?.[0]?.message?.content)) {
          attempts.push({ name: provider.name, model: provider.model, ok: false, status: "invalid_json", latency_ms: latencyMs });
          continue;
        }
        attempts.push({ name: provider.name, model: provider.model, ok: true, status: response.status, latency_ms: latencyMs });
        return { provider, response, rawBody, data, latencyMs, attempts };
      } catch (err) {
        const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
        attempts.push({
          name: provider.name,
          model: provider.model,
          ok: false,
          status: err?.providerStatus || (timedOut ? "timeout" : "network_error"),
          latency_ms: Date.now() - startedAt,
        });
      }
    }

    const tried = attempts.map((a) => `${a.name}:${a.status}`).join(", ") || "none";
    const needsAgreement = attempts.some((attempt) => attempt.name === "cloudflare" && attempt.status === "license_required");
    throw new PublicError(
      hasImage
        ? needsAgreement
          ? `Workers AI chưa sẵn sàng (${tried}). Model Meta yêu cầu bạn submit the prompt 'agree' một lần sau khi đọc License/AUP, rồi gửi lại ảnh; DB chưa thay đổi.`
          : `Không provider vision nào đọc được ảnh lúc này (${tried}). Kiểm tra Workers AI binding AI / GEMINI_API_KEY / OPENROUTER_API_KEY / MISTRAL_API_KEY.`
        : `Tất cả AI provider đều lỗi (${tried}).`,
    );
  }

  return { selectProviders, inspectCapabilities, callWithFallback };
}
