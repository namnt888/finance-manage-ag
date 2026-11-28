/**
 * Purpose: Report available configured AI provider models.
 * Owns: Model-list HTTP requests and response serialization.
 * Dependencies: Injected fetch and per-request provider configuration.
 * Invariants: No finance or ledger calls; existing authentication and model ordering are preserved.
 */
export function createAiModelsRoute({ fetch: fetchApi, config, visionRouter = null }) {
  const getModels = (url, options = {}) => fetchApi(url, { ...options, signal: AbortSignal.timeout(10000) })
    .then((response) => response.json())
    .catch((error) => ({
      error: error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "Provider request timed out after 10 seconds"
        : "Provider request failed",
    }));
  const safeError = (error) => error === "Provider request timed out after 10 seconds"
    ? error : "Provider request failed";

  /** Applies the existing token policy; each provider request has a 10-second timeout and no ledger side effects. */
  return async function handleAiModels(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (bridgeToken && token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    if (url.searchParams.get("capability") === "vision" && visionRouter) {
      const capabilities = await visionRouter.inspectCapabilities(env);
      return new Response(JSON.stringify(capabilities, null, 2), { headers: { ...cors, "Content-Type": "application/json" } });
    }
    const settings = config.ai(env);
    const out = {};
    if (settings.OPENROUTER_API_KEY) {
      const r = await getModels("https://openrouter.ai/api/v1/models", { headers: { Authorization: `Bearer ${settings.OPENROUTER_API_KEY.trim()}` } });
      out.openrouter_free_with_tools = (r.data || []).filter((m) => m.id.endsWith(":free") && (m.supported_parameters || []).includes("tools")).map((m) => m.id);
      if (r.error) out.openrouter_error = safeError(r.error);
    }
    if (settings.GROQ_API_KEY) {
      const r = await getModels("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${settings.GROQ_API_KEY.trim()}` } });
      out.groq = (r.data || []).map((m) => m.id);
      if (r.error) out.groq_error = safeError(r.error);
    }
    if (settings.MISTRAL_API_KEY) {
      const r = await getModels("https://api.mistral.ai/v1/models", { headers: { Authorization: `Bearer ${settings.MISTRAL_API_KEY.trim()}` } });
      out.mistral = (r.data || []).map((m) => m.id);
      if (r.error) out.mistral_error = safeError(r.error);
    }
    if (settings.GEMINI_API_KEY) {
      const r = await getModels(`https://generativelanguage.googleapis.com/v1beta/models?key=${settings.GEMINI_API_KEY.trim()}`);
      out.gemini = (r.models || []).map((m) => m.name);
      if (r.error) out.gemini_error = safeError(r.error);
    }
    if (settings.NVIDIA_API_KEY) {
      const r = await getModels("https://integrate.api.nvidia.com/v1/models", { headers: { Authorization: `Bearer ${settings.NVIDIA_API_KEY.trim()}` } });
      out.nvidia = (r.data || []).slice(0, 30).map((m) => m.id);
      if (r.error) out.nvidia_error = safeError(r.error);
    }
    return new Response(JSON.stringify(out, null, 2), { headers: { ...cors, "Content-Type": "application/json" } });
  };
}
