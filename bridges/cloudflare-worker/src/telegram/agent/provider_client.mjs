/**
 * Purpose: Make the bounded Telegram agent provider request.
 * Owns: OpenAI-compatible request serialization and its per-round timeout.
 * Dependencies: Injected fetch and AbortSignal.
 * Invariants: Provider credentials are sent only to the selected provider and never returned to Telegram.
 */
/** One provider call, capped by both the 11s round limit and the remaining agent deadline. */
export function requestTelegramProvider({ fetch: fetchApi }, provider, messages, tools, remainingMs) {
  return fetchApi(provider.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${provider.key}`,
    },
    body: JSON.stringify({ model: provider.model, messages, tools, tool_choice: "auto" }),
    signal: AbortSignal.timeout(Math.min(11000, remainingMs)),
  });
}
