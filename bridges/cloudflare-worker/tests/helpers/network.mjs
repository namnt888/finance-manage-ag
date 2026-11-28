/**
 * Test-only outbound network recorder. Replaces `globalThis.fetch` with a router that answers only the
 * hosts a test explicitly allows and fails loudly on anything else, so a test can prove that a code
 * path never reaches an AI provider, Google Apps Script, GitHub or the live Turso database.
 */
export function installFetchRecorder(routes = []) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : null;
    const url = String(request ? request.url : input);
    const method = String(init.method || request?.method || "GET").toUpperCase();
    const body = typeof init.body === "string" ? init.body : request ? await request.clone().text() : undefined;
    const call = { url, method, body, host: new URL(url).host, redirect: init.redirect };
    calls.push(call);
    for (const route of routes) {
      if (route.match(call)) return await route.respond(call, calls.length, init);
    }
    throw new Error(`Unexpected outbound fetch during test: ${method} ${url}`);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

export const AI_PROVIDER_HOSTS = [
  "api.groq.com",
  "api.mistral.ai",
  "api.deepseek.com",
  "models.github.ai",
  "generativelanguage.googleapis.com",
  "openrouter.ai",
  "integrate.api.nvidia.com",
];

export const isTelegramCall = (call) => call.host === "api.telegram.org";
export const isProviderCall = (call) => AI_PROVIDER_HOSTS.includes(call.host);

/** Telegram Bot API double: records the payload and returns incrementing message ids. */
export function telegramRoute() {
  let messageId = 1000;
  return {
    match: isTelegramCall,
    respond: () => Response.json({ ok: true, result: { message_id: ++messageId } }),
  };
}
