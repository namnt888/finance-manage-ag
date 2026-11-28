/**
 * Purpose: Make the bounded Telegram agent provider request.
 * Owns: OpenAI-compatible and Workers AI request serialization with per-round timeouts.
 * Dependencies: Injected fetch, provider bindings and AbortSignal.
 * Invariants: Provider credentials are sent only to the selected provider and never returned to Telegram.
 */
function toWorkersAiInput(messages, tools) {
  let image = null;
  const cleanMessages = messages.map((message) => {
    if (!Array.isArray(message?.content)) return message;
    const text = [];
    for (const part of message.content) {
      if (part?.type === "text" && typeof part.text === "string") text.push(part.text);
      if (!image && part?.type === "image_url") {
        const url = part?.image_url?.url;
        if (typeof url === "string") image = url;
      }
    }
    return { ...message, content: text.join("\n") };
  });
  const input = { messages: cleanMessages, max_tokens: 1024 };
  if (image) input.image = image;
  if (Array.isArray(tools) && tools.length) input.tools = tools;
  return input;
}

async function requestWorkersAi(provider, messages, tools, timeoutMs) {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new DOMException("Workers AI request timed out", "TimeoutError")), timeoutMs);
  });
  let output;
  try {
    output = await Promise.race([
      provider.binding.run(provider.model, toWorkersAiInput(messages, tools)),
      timeout,
    ]);
  } catch (error) {
    const needsAgreement = /model agreement|submit\s+(?:the\s+)?prompt\s+['“]?agree|license.*prior to using/i.test(String(error?.message || ""));
    if (needsAgreement) {
      const agreementError = new Error("Workers AI model agreement required");
      agreementError.providerStatus = "license_required";
      throw agreementError;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
  const content = typeof output === "string" ? output : String(output?.response ?? output?.result ?? "");
  const message = { role: "assistant", content };
  if (Array.isArray(output?.tool_calls) && output.tool_calls.length) message.tool_calls = output.tool_calls;
  return new Response(JSON.stringify({
    choices: [{ index: 0, message, finish_reason: "stop" }],
    usage: output?.usage,
  }), { status: 200, headers: { "Content-Type": "application/json" } });
}

/** One provider call, capped by both the 11s round limit and the remaining agent deadline. */
export async function requestTelegramProvider({ fetch: fetchApi }, provider, messages, tools, remainingMs, { responseFormat = null } = {}) {
  const timeoutMs = Math.min(11000, remainingMs);
  if (provider?.transport === "workers-ai") {
    return requestWorkersAi(provider, messages, tools, timeoutMs);
  }
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${provider.key}`,
  };
  if (provider.name === "openrouter") {
    headers["HTTP-Referer"] = "https://finance-manage-ag-bridge.workers.dev";
    headers["X-Title"] = "finance-manage-ag";
  }
  const body = { model: provider.model, messages, tools, tool_choice: "auto" };
  if (responseFormat) body.response_format = responseFormat;
  return fetchApi(provider.url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}
