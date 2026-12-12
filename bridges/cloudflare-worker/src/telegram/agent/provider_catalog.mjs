/**
 * Purpose: Build the existing ordered Telegram provider catalog.
 * Owns: Provider discovery, model selection and discovery cache.
 * Dependencies: Injected fetch, Worker clock and AbortSignal.
 * Invariants: Discovery is cached and bounded; no model is called on deterministic command paths.
 */
export function createProviderCatalog({ fetch: fetchApi, config }) {
  const _modelDiscoveryCache = new Map();

  async function fetchJsonCached(cacheKey, url, headers = {}, ttlMs = 300000) {
    const cached = _modelDiscoveryCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < ttlMs) return cached.data;
    try {
      const res = await fetchApi(url, { headers, signal: AbortSignal.timeout(3500) });
      if (!res.ok) return null;
      const data = await res.json();
      _modelDiscoveryCache.set(cacheKey, { ts: Date.now(), data });
      return data;
    } catch (e) {
      return null;
    }
  }

  async function discoverGeminiModels(apiKey) {
    const data = await fetchJsonCached(
      "gemini_models",
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
    );
    const list = Array.isArray(data?.models) ? data.models : [];
    const flash = list
      .filter((m) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes("generateContent") &&
        /flash/i.test(m.name || "") &&
        !/(tts|image|audio|lite|8b|exp|preview-0|omni|robotics|computer-use)/i.test(m.name || "")
      )
      .map((m) => String(m.name).replace(/^models\//, ""))
      .sort((a, b) => {
        const score = (id) => (
          /^gemini-3\.\d+-flash$/i.test(id) ? 6
            : /gemini-3.*flash/i.test(id) ? 5
              : /^gemini-2\.5-flash$/i.test(id) ? 4
                : /2\.5-flash|flash-latest/i.test(id) ? 3
                  : /2\.0-flash/i.test(id) ? 2
                    : 1
        );
        return score(b) - score(a) || b.localeCompare(a);
      });
    return flash.slice(0, 2);
  }

  async function discoverGroqModels(apiKey) {
    const data = await fetchJsonCached(
      "groq_models",
      "https://api.groq.com/openai/v1/models",
      { Authorization: `Bearer ${apiKey}` }
    );
    const list = Array.isArray(data?.data) ? data.data : [];
    const chat = list
      .filter((m) => m.id && !/(whisper|guard|safeguard|tts|distil|playai|orpheus)/i.test(m.id))
      .map((m) => m.id)
      .sort((a, b) => {
        const score = (id) => (/llama-3\.3-70b/i.test(id) ? 4 : /llama-3\.1-8b|llama-4/i.test(id) ? 3 : /qwen|gpt-oss-120b/i.test(id) ? 2 : 1);
        return score(b) - score(a);
      });
    return chat.slice(0, 2);
  }

  async function discoverNvidiaModels(apiKey) {
    const data = await fetchJsonCached(
      "nvidia_models",
      "https://integrate.api.nvidia.com/v1/models",
      { Authorization: `Bearer ${apiKey}` }
    );
    const list = Array.isArray(data?.data) ? data.data : [];
    const chat = list
      .filter((m) => m.id && !/(embed|rerank|guard|safety|parse|ocr|flux|sdxl|cosmos|audio|riva|ultra|550b|405b)/i.test(m.id))
      .map((m) => m.id)
      .sort((a, b) => {
        const score = (id) => {
          if (/llama-3\.3-70b|qwen.*(32b|72b|3\.5)|deepseek-v3/i.test(id)) return 3;
          if (/llama-3\.1-70b|mistral/i.test(id)) return 2;
          return 1;
        };
        return score(b) - score(a);
      });
    return chat.slice(0, 2);
  }

  async function discoverOpenRouterFreeModels(hasImage) {
    const data = await fetchJsonCached("openrouter_free_models", "https://openrouter.ai/api/v1/models");
    const list = Array.isArray(data?.data) ? data.data : [];
    const freeTool = list.filter((m) => {
      const p = m?.pricing;
      if (!p || String(p.prompt) !== "0" || String(p.completion) !== "0") return false;
      const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
      if (!params.includes("tools")) return false;
      if (hasImage) {
        const mods = m?.architecture?.input_modalities || [];
        if (!mods.includes("image")) return false;
      }
      return true;
    });
    freeTool.sort((a, b) => {
      const score = (id) => {
        if (/gemini|qwen.*(vl|72b|32b|coder|3)|llama-3\.3|mistral|deepseek/i.test(id)) return 3;
        if (/llama|gemma|stepfun|arcee/i.test(id)) return 2;
        return 1;
      };
      return score(b.id) - score(a.id);
    });
    const picked = hasImage ? [] : ["openrouter/free"];
    for (const m of freeTool) {
      if (m.id && !picked.includes(m.id) && !/gemma-4|ling-3/i.test(m.id)) {
        picked.push(m.id);
        if (picked.length >= 2) break;
      }
    }
    if (hasImage && !picked.length) {
      return ["google/gemini-2.0-flash-exp:free", "meta-llama/llama-3.2-11b-vision-instruct:free"];
    }
    return picked;
  }

  async function discoverGroqVisionModels(apiKey) {
    const data = await fetchJsonCached(
      "groq_models",
      "https://api.groq.com/openai/v1/models",
      { Authorization: `Bearer ${apiKey}` }
    );
    const list = Array.isArray(data?.data) ? data.data : [];
    return list
      .filter((m) =>
        m.id
        && /(llama-4|vision|vl|pixtral|llava)/i.test(m.id)
        && !/(whisper|guard|safeguard|tts|distil|playai|orpheus)/i.test(m.id)
      )
      .map((m) => m.id)
      .sort((a, b) => {
        const score = (id) => (
          /llama-4-scout/i.test(id) ? 5
            : /llama-4-maverick/i.test(id) ? 4
              : /llama-4/i.test(id) ? 3
                : /vision|vl/i.test(id) ? 2 : 1
        );
        return score(b) - score(a);
      })
      .slice(0, 2);
  }

  async function discoverNvidiaVisionModels(apiKey) {
    const data = await fetchJsonCached(
      "nvidia_models",
      "https://integrate.api.nvidia.com/v1/models",
      { Authorization: `Bearer ${apiKey}` }
    );
    const list = Array.isArray(data?.data) ? data.data : [];
    const vision = list
      .filter((m) =>
        m.id
        && /(super-vl|nano-omni|qwen.*vl|llama-4|llama-3\.2.*vision|pixtral|phi-4-multimodal|vision-instruct)/i.test(m.id)
        && !/(embed|rerank|guard|safety|nvclip|video-detector|parse|ocr|flux|sdxl|cosmos|audio|riva|translate)/i.test(m.id)
      )
      .map((m) => m.id)
      .sort((a, b) => {
        const score = (id) => {
          if (/super-vl/i.test(id)) return 5;
          if (/nano-omni/i.test(id)) return 4;
          if (/qwen.*vl|llama-4|pixtral/i.test(id)) return 3;
          return 1;
        };
        return score(b) - score(a);
      });
    return vision.slice(0, 2);
  }
  const CLOUDFLARE_VISION_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
  const VISION_ORDER = { groq: 0, nvidia: 1, gemini: 2, openrouter: 3, mistral: 4, github: 5, cloudflare: 6, custom: 7 };

  async function buildTelegramProviderList(env, hasImage) {
    const providers = [];
    const settings = config.ai(env);
    if (hasImage && typeof settings.WORKERS_AI?.run === "function") {
      providers.push({
        name: "cloudflare",
        model: CLOUDFLARE_VISION_MODEL,
        transport: "workers-ai",
        binding: settings.WORKERS_AI,
        capabilities: { text: true, vision: true },
      });
    }
    if (settings.AI_PROVIDERS_JSON) {
      try {
        const parsed = JSON.parse(settings.AI_PROVIDERS_JSON);
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            if (p && p.key && p.url && p.model) {
              const vision = Boolean(p.capabilities?.vision ?? p.vision);
              providers.push({ ...p, capabilities: { text: true, vision } });
            }
          }
        }
      } catch (e) {}
    }
    if (settings.AI_API_KEY && settings.AI_BASE_URL && settings.AI_MODEL) {
      providers.push({
        name: "custom",
        url: settings.AI_BASE_URL.trim(),
        key: settings.AI_API_KEY.trim(),
        model: settings.AI_MODEL.trim(),
        capabilities: { text: true, vision: /vision|vl|pixtral|gemini|gpt-4o|claude/i.test(settings.AI_MODEL) },
      });
    }
    if (settings.GROQ_API_KEY) {
      const key = String(settings.GROQ_API_KEY).trim();
      if (key) {
        if (hasImage) {
          const models = settings.GROQ_VISION_MODEL
            ? [settings.GROQ_VISION_MODEL.trim()]
            : await discoverGroqVisionModels(key);
          for (const model of models) {
            providers.push({
              name: "groq",
              url: "https://api.groq.com/openai/v1/chat/completions",
              key,
              model,
              capabilities: { text: true, vision: true },
            });
          }
        } else {
          const models = settings.GROQ_MODEL
            ? [settings.GROQ_MODEL.trim()]
            : await discoverGroqModels(key);
          for (const m of (models.length ? models : ["llama-3.3-70b-versatile"])) {
            providers.push({ name: "groq", url: "https://api.groq.com/openai/v1/chat/completions", key, model: m, capabilities: { text: true, vision: false } });
          }
        }
      }
    }
    if (settings.MISTRAL_API_KEY) {
      const model = (settings.MISTRAL_MODEL || (hasImage ? "pixtral-12b-2409" : "mistral-small-latest")).trim();
      providers.push({
        name: "mistral",
        url: "https://api.mistral.ai/v1/chat/completions",
        key: settings.MISTRAL_API_KEY.trim(),
        model,
        capabilities: { text: true, vision: true },
      });
    }
    if (!hasImage && settings.DEEPSEEK_API_KEY) {
      providers.push({
        name: "deepseek",
        url: "https://api.deepseek.com/chat/completions",
        key: settings.DEEPSEEK_API_KEY.trim(),
        model: (settings.DEEPSEEK_MODEL || "deepseek-chat").trim(),
        capabilities: { text: true, vision: false },
      });
    }
    if (settings.GITHUB_TOKEN) {
      const model = (settings.GITHUB_MODEL || "openai/gpt-4o-mini").trim();
      providers.push({
        name: "github",
        url: "https://models.github.ai/inference/chat/completions",
        key: settings.GITHUB_TOKEN.trim(),
        model,
        capabilities: { text: true, vision: /gpt-4o|gpt-4\.1|gemini|claude/i.test(model) },
      });
    }
    if (settings.GEMINI_API_KEY) {
      const key = settings.GEMINI_API_KEY.trim();
      const models = settings.GEMINI_MODEL
        ? [settings.GEMINI_MODEL.trim()]
        : await discoverGeminiModels(key);
      for (const m of (models.length ? models : ["gemini-2.5-flash", "gemini-2.0-flash"])) {
        providers.push({
          name: "gemini",
          url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
          key,
          model: m,
          capabilities: { text: true, vision: true },
        });
      }
    }
    if (settings.OPENROUTER_API_KEY) {
      const orKey = settings.OPENROUTER_API_KEY.trim();
      const liveFree = await discoverOpenRouterFreeModels(hasImage);
      for (const m of liveFree) {
        providers.push({
          name: "openrouter",
          url: "https://openrouter.ai/api/v1/chat/completions",
          key: orKey,
          model: m,
          capabilities: { text: true, vision: Boolean(hasImage) },
        });
      }
    }
    if (settings.NVIDIA_API_KEY) {
      const key = settings.NVIDIA_API_KEY.trim();
      if (hasImage) {
        const models = settings.NVIDIA_VISION_MODEL
          ? [settings.NVIDIA_VISION_MODEL.trim()]
          : await discoverNvidiaVisionModels(key);
        for (const m of (models.length ? models : ["nvidia/nemotron-3.5-super-vl-120b-a12b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"])) {
          providers.push({
            name: "nvidia",
            url: "https://integrate.api.nvidia.com/v1/chat/completions",
            key,
            model: m,
            capabilities: { text: true, vision: true },
          });
        }
      } else {
        const models = settings.NVIDIA_MODEL
          ? [settings.NVIDIA_MODEL.trim()]
          : await discoverNvidiaModels(key);
        for (const m of (models.length ? models : ["meta/llama-3.3-70b-instruct"])) {
          providers.push({
            name: "nvidia",
            url: "https://integrate.api.nvidia.com/v1/chat/completions",
            key,
            model: m,
            capabilities: { text: true, vision: false },
          });
        }
      }
    }
    if (hasImage) {
      return providers
        .filter((p) => p.capabilities?.vision === true)
        .sort((a, b) => (VISION_ORDER[a.name] ?? 10) - (VISION_ORDER[b.name] ?? 10));
    }
    return providers;
  }
  return { buildTelegramProviderList };
}
