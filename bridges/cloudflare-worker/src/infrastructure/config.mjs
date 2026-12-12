/**
 * Purpose: Project Worker bindings into explicit configuration dependencies.
 * Owns: Runtime credential, provider, Telegram and database-diagnostic accessors.
 * Dependencies: Worker-provided environment only.
 * Invariants: Values are never logged; callers receive only the configuration needed for their operation.
 */
function sensitiveValues(env) {
  const values = Object.entries(env).flatMap(([name, value]) =>
    /(?:TOKEN|SECRET|PASSWORD|API_KEY|DATABASE_URL|WEBHOOK_URL)/i.test(name) && typeof value === "string" ? [value] : []);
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

function telegramStatus(env) {
  const botToken = String(env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const webhookSecret = String(env.TELEGRAM_WEBHOOK_SECRET ?? "").trim();
  const previousWebhookSecret = String(env.TELEGRAM_WEBHOOK_SECRET_PREVIOUS ?? "").trim();
  const configuredChats = [env.TELEGRAM_CHAT_ID, env.TELEGRAM_ALLOWED_CHAT_IDS]
    .flatMap((value) => String(value ?? "").split(","))
    .map((id) => id.trim())
    .filter(Boolean);
  const botTokenConfigured = /^\d{8,12}:[A-Za-z0-9_-]{20,100}$/.test(botToken);
  const validWebhookSecret = /^[A-Za-z0-9_-]{1,256}$/;
  const webhookSecretConfigured = validWebhookSecret.test(webhookSecret)
    && (!previousWebhookSecret || (validWebhookSecret.test(previousWebhookSecret) && previousWebhookSecret !== webhookSecret));
  const chatAllowlistConfigured = configuredChats.length > 0
    && configuredChats.every((id) => /^-?\d{1,20}$/.test(id));
  return {
    status: botTokenConfigured && webhookSecretConfigured && chatAllowlistConfigured ? "configured" : "misconfigured",
    bot_token_configured: botTokenConfigured,
    webhook_secret_configured: webhookSecretConfigured,
    chat_allowlist_configured: chatAllowlistConfigured,
  };
}

export const runtimeConfig = Object.freeze({
  sensitiveValues,
  bridgeToken: (env) => env.BRIDGE_API_TOKEN,
  batchPruneSigningKey: (env) => String(env.BATCH_PRUNE_REVIEW_SIGNING_KEY || env.BRIDGE_API_TOKEN || "").trim(),
  mcpToolTimeoutMs: (env) => {
    const configured = Number.parseInt(String(env?.MCP_TOOL_TIMEOUT_MS || ""), 10);
    return Number.isFinite(configured) ? Math.min(15000, Math.max(25, configured)) : 8500;
  },
  samsungSigningKey: (env) => env.SAMSUNG_DRAFT_SIGNING_KEY,
  // Kill switch for scheduled Telegram reminders (Worker cron only; webhook bot and Bridge unaffected).
  // Set AUTOPAY_CRON_TELEGRAM=off when Hermes cron owns the reminders.
  telegramCronSendsEnabled: (env) => !/^(off|0|false|no)$/i.test(String(env?.AUTOPAY_CRON_TELEGRAM ?? "").trim()),
  telegramCronSilent: (env) => env?.TELEGRAM_CRON_SILENT === "1",
  telegramBotToken: (env, botRole = "txn") => {
    const role = String(botRole || "txn").trim().toLowerCase();
    if (role === "alerts") return String(env?.TELEGRAM_ALERTS_BOT_TOKEN || "").trim() || env?.TELEGRAM_BOT_TOKEN;
    if (role === "tasks") return String(env?.TELEGRAM_TASKS_BOT_TOKEN || "").trim() || env?.TELEGRAM_BOT_TOKEN;
    return env?.TELEGRAM_BOT_TOKEN;
  },
  telegramAlertsBotToken: (env) => String(env?.TELEGRAM_ALERTS_BOT_TOKEN || "").trim(),
  telegramTasksBotToken: (env) => String(env?.TELEGRAM_TASKS_BOT_TOKEN || "").trim(),
  discordPublicKey: (env) => String(env?.DISCORD_PUBLIC_KEY ?? "").trim(),
  discordBotToken: (env) => String(env?.DISCORD_BOT_TOKEN ?? "").trim(),
  discordChannelAlertsId: (env) => String(env?.DISCORD_CHANNEL_ALERTS_ID ?? "").trim(),
  discordChannelRecurringId: (env) => String(env?.DISCORD_CHANNEL_RECURRING_ID ?? "").trim(),
  discordChannelBatchId: (env) => String(env?.DISCORD_CHANNEL_BATCH_ID ?? "").trim(),
  discordChannelButlerId: (env) => String(env?.DISCORD_CHANNEL_BUTLER_ID ?? "").trim(),
  discordChannelTasksId: (env) => String(env?.DISCORD_CHANNEL_TASKS_ID ?? "").trim(),
  discordChannelTxnId: (env) => String(env?.DISCORD_CHANNEL_TXN_ID ?? "").trim(),
  discordSamsungMirror: (env) => !/^(off|0|false|no)$/i.test(String(env?.DISCORD_SAMSUNG_MIRROR ?? "").trim()),
  discordApplicationId: (env) => String(env?.DISCORD_APPLICATION_ID ?? "").trim(),
  discordGuildId: (env) => String(env?.DISCORD_GUILD_ID ?? "").trim(),
  discordTasksWebhookUrl: (env) => String(env?.DISCORD_TASKS_WEBHOOK_URL || "").trim(),
  telegramWebhookSecret: (env) => String(env?.TELEGRAM_WEBHOOK_SECRET ?? "").trim(),
  telegramWebhookSecrets: (env) => [
    env?.TELEGRAM_WEBHOOK_SECRET,
    env?.TELEGRAM_WEBHOOK_SECRET_PREVIOUS,
  ].map((secret) => String(secret ?? "").trim()).filter(Boolean),
  telegramChatId: (env) => env?.TELEGRAM_CHAT_ID,
  telegramAllowedChatIds: (env) => env.TELEGRAM_ALLOWED_CHAT_IDS,
  telegramStatus,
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
  }),
  ai: (env) => ({
    WORKERS_AI: env.AI,
    AI_PROVIDERS_JSON: env.AI_PROVIDERS_JSON,
    AI_API_KEY: env.AI_API_KEY,
    AI_BASE_URL: env.AI_BASE_URL,
    AI_MODEL: env.AI_MODEL,
    GROQ_API_KEY: env.GROQ_API_KEY,
    GROQ_MODEL: env.GROQ_MODEL,
    GROQ_VISION_MODEL: env.GROQ_VISION_MODEL,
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
    NVIDIA_VISION_MODEL: env.NVIDIA_VISION_MODEL,
  }),
});
