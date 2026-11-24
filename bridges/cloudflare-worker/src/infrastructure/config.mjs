/**
 * Purpose: Project Worker bindings into explicit configuration dependencies.
 * Owns: Runtime credential, provider, Telegram and database-diagnostic accessors.
 * Dependencies: Worker-provided environment only.
 * Invariants: Values are never logged; callers receive only the configuration needed for their operation.
 */
function sensitiveValues(env) {
  const values = Object.entries(env).flatMap(([name, value]) =>
    /(?:TOKEN|SECRET|PASSWORD|API_KEY|DATABASE_URL)/i.test(name) && typeof value === "string" ? [value] : []);
  if (typeof env.AI_PROVIDERS_JSON === "string") {
    values.push(env.AI_PROVIDERS_JSON);
    try {
      const providers = JSON.parse(env.AI_PROVIDERS_JSON);
      if (Array.isArray(providers)) {
        for (const provider of providers) if (typeof provider?.key === "string") values.push(provider.key);
      }
    } catch {
      // Invalid provider configuration is ignored by provider discovery; the whole value remains redacted.
    }
  }
  return values;
}

export const runtimeConfig = Object.freeze({
  sensitiveValues,
  bridgeToken: (env) => env.BRIDGE_API_TOKEN,
  samsungSigningKey: (env) => env.SAMSUNG_DRAFT_SIGNING_KEY,
  telegramBotToken: (env) => env.TELEGRAM_BOT_TOKEN,
  telegramWebhookSecret: (env) => env.TELEGRAM_WEBHOOK_SECRET,
  telegramChatId: (env) => env?.TELEGRAM_CHAT_ID,
  telegramAllowedChatIds: (env) => env.TELEGRAM_ALLOWED_CHAT_IDS,
  mistralApiKey: (env) => env.MISTRAL_API_KEY,
  github: (env) => ({
    token: env?.FINANCE_GITHUB_TOKEN || env?.GITHUB_REPO_TOKEN || env?.GITHUB_TOKEN,
    repo: env?.GITHUB_REPO,
    branch: env?.GITHUB_BRANCH,
  }),
  databaseStatus: (env) => ({
    hasD1: Boolean(env.DB),
    readFallbackEnabled: String(env.DB_READ_FALLBACK_ENABLED || "true").toLowerCase() !== "false",
    hasTurso: Boolean(env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN),
    hasPostgres: Boolean(env.NEON_DATABASE_URL),
  }),
  ai: (env) => ({
    AI_PROVIDERS_JSON: env.AI_PROVIDERS_JSON,
    AI_API_KEY: env.AI_API_KEY,
    AI_BASE_URL: env.AI_BASE_URL,
    AI_MODEL: env.AI_MODEL,
    GROQ_API_KEY: env.GROQ_API_KEY,
    GROQ_MODEL: env.GROQ_MODEL,
    MISTRAL_API_KEY: env.MISTRAL_API_KEY,
    MISTRAL_MODEL: env.MISTRAL_MODEL,
    DEEPSEEK_API_KEY: env.DEEPSEEK_API_KEY,
    DEEPSEEK_MODEL: env.DEEPSEEK_MODEL,
    GITHUB_TOKEN: env.GITHUB_TOKEN,
    GITHUB_MODEL: env.GITHUB_MODEL,
    GEMINI_API_KEY: env.GEMINI_API_KEY,
    GEMINI_MODEL: env.GEMINI_MODEL,
    OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
    NVIDIA_API_KEY: env.NVIDIA_API_KEY,
    NVIDIA_MODEL: env.NVIDIA_MODEL,
  }),
});
