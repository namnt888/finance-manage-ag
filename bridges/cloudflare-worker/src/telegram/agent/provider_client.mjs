/**
 * Purpose: Make the bounded Telegram agent provider request.
 * Owns: OpenAI-compatible and Workers AI request serialization with per-round timeouts.
 * Dependencies: Injected fetch, provider bindings and AbortSignal.
 * Invariants: Provider credentials are sent only to the selected provider and never returned to Telegram.
 */
function extractJsonObject(content) {
  const text = String(content || "").trim();
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? JSON.stringify(parsed) : null;
  } catch {}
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
        const candidate = text.slice(start, index + 1);
        try {
          const parsed = JSON.parse(candidate);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return JSON.stringify(parsed);
        } catch {}
        break;
      }
    }
  }
  return null;
}

function toWorkersAiInput(messages, tools, { includeImage = true } = {}) {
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
  const input = { messages: cleanMessages, max_tokens: 1024, temperature: 0 };
  if (includeImage && image) input.image = image;
  if (Array.isArray(tools) && tools.length) input.tools = tools;
  return input;
}

async function requestWorkersAi(provider, messages, tools, timeoutMs, responseFormat) {
  const deadline = Date.now() + timeoutMs;
  async function run(input) {
    const remaining = Math.max(1, deadline - Date.now());
    let timeoutId;
    try {
      return await Promise.race([
        provider.binding.run(provider.model, input),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new DOMException("Workers AI request timed out", "TimeoutError")), remaining);
        }),
      ]);
    } finally {
      clearTimeout(timeoutId);
    }
  }
  let output;
  try {
    output = await run(toWorkersAiInput(messages, tools));
    let content = typeof output === "string" ? output : String(output?.response ?? output?.result ?? "");
    const requiresJson = responseFormat?.type === "json_object";
    let repaired = extractJsonObject(content);
    if (requiresJson && !repaired) {
      const repairMessages = [
        { role: "system", content: "Convert the provided transcription into exactly one valid JSON object. Preserve only evidence from the transcription. Output JSON only, with no Markdown or commentary." },
        ...messages.filter((message) => message.role === "system"),
        { role: "user", content: `Transcription to convert:\n${content}` },
      ];
      output = await run(toWorkersAiInput(repairMessages, null, { includeImage: false }));
      content = typeof output === "string" ? output : String(output?.response ?? output?.result ?? "");
      repaired = extractJsonObject(content);
    }
    if (requiresJson) content = repaired || content;
    return { output, content };
  } catch (error) {
    const needsAgreement = /model agreement|submit\s+(?:the\s+)?prompt\s+['“]?agree|license.*prior to using/i.test(String(error?.message || ""));
    if (needsAgreement) {
      const agreementError = new Error("Workers AI model agreement required");
      agreementError.providerStatus = "license_required";
      throw agreementError;
    }
    throw error;
  }
}

async function workersAiResponse(provider, messages, tools, timeoutMs, responseFormat) {
  const { output, content } = await requestWorkersAi(provider, messages, tools, timeoutMs, responseFormat);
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
    return workersAiResponse(provider, messages, tools, timeoutMs, responseFormat);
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
