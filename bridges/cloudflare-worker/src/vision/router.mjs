/**
 * Purpose: Route text and image AI requests across configured providers with capability filtering and fallback.
 * Owns: Capability-based provider selection, ordered vision fallback (Gemini -> OpenRouter -> Mistral), and bounded timeouts.
 * Dependencies: Injected fetch, buildTelegramProviderList, and core PublicError.
 * Invariants: Image payloads are never sent to text-only providers; logs/attempts never include images, card numbers, or API keys.
 */
import { PublicError } from "../core/errors.mjs";

const VISION_PRIORITY = {
  gemini: 0,
  openrouter: 1,
  mistral: 2,
  github: 3,
  custom: 4,
};

function visionRank(provider) {
  const name = String(provider?.name || "").toLowerCase();
  return Object.hasOwn(VISION_PRIORITY, name) ? VISION_PRIORITY[name] : 10;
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
      vision_order: ["gemini", "openrouter", "mistral"],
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
          ? "Không có provider vision nào khả dụng. Hãy kiểm tra GEMINI_API_KEY, OPENROUTER_API_KEY hoặc MISTRAL_API_KEY."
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

      const body = { model: provider.model, messages };
      if (Array.isArray(tools) && tools.length) {
        body.tools = tools;
        body.tool_choice = "auto";
      }
      if (responseFormat) body.response_format = responseFormat;

      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${provider.key}`,
      };
      if (provider.name === "openrouter") {
        headers["HTTP-Referer"] = "https://finance-manage-ag-bridge.workers.dev";
        headers["X-Title"] = "finance-manage-ag";
      }

      try {
        const response = await fetchApi(provider.url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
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
        attempts.push({ name: provider.name, model: provider.model, ok: true, status: response.status, latency_ms: latencyMs });
        return { provider, response, rawBody, data, latencyMs, attempts };
      } catch (err) {
        const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
        attempts.push({
          name: provider.name,
          model: provider.model,
          ok: false,
          status: timedOut ? "timeout" : "network_error",
          latency_ms: Date.now() - startedAt,
        });
      }
    }

    const tried = attempts.map((a) => `${a.name}:${a.status}`).join(", ") || "none";
    throw new PublicError(
      hasImage
        ? `Không provider vision nào đọc được ảnh lúc này (${tried}). Kiểm tra GEMINI_API_KEY / OPENROUTER_API_KEY / MISTRAL_API_KEY.`
        : `Tất cả AI provider đều lỗi (${tried}).`,
    );
  }

  return { selectProviders, inspectCapabilities, callWithFallback };
}
