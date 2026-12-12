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
  const input = { messages: cleanMessages, max_tokens: 1024, temperature: 0 };
  if (image) input.image = image;
  if (Array.isArray(tools) && tools.length) input.tools = tools;
  return input;
}

const OCR_PROMPT = "Read all text in this image exactly as written, line by line. Output only the original text. Do not translate, explain or add notes.";
// Llama 3.2 Vision drops the image when a system message is present, so OCR must use a bare prompt.
// Workers AI retires models without notice (error 5028), so the JSON step tries each model in turn.
const JSON_TEXT_MODELS = ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-3.1-8b-instruct-fast"];

function aiErrorCode(error) {
  return /^(\d{4}):/.exec(String(error?.message || ""))?.[1] || null;
}

function outputText(output) {
  if (typeof output === "string") return output;
  // With response_format Workers AI returns both `choices` and a pre-parsed object in `response`.
  const choice = output?.choices?.[0]?.message?.content;
  if (typeof choice === "string" && choice.trim()) return choice;
  const value = output?.response ?? output?.result;
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "");
}

async function requestWorkersAi(provider, messages, tools, timeoutMs, responseFormat) {
  const deadline = Date.now() + timeoutMs;
  async function run(model, input) {
    const remaining = Math.max(1, deadline - Date.now());
    let timeoutId;
    try {
      return await Promise.race([
        provider.binding.run(model, input),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new DOMException("Workers AI request timed out", "TimeoutError")), remaining);
        }),
      ]);
    } finally {
      clearTimeout(timeoutId);
    }
  }
  try {
    const requiresJson = responseFormat?.type === "json_object";
    const input = toWorkersAiInput(messages, tools);
    if (!requiresJson || !input.image) {
      const output = await run(provider.model, input);
      return { output, content: outputText(output) };
    }

    const userText = input.messages.filter((message) => message.role === "user").map((message) => message.content).filter(Boolean).join("\n");
    const ocr = await run(provider.model, { prompt: OCR_PROMPT, image: input.image, max_tokens: 450, temperature: 0 });
    const transcript = outputText(ocr).trim();
    const conversion = [
      ...input.messages.filter((message) => message.role === "system"),
      { role: "user", content: `${userText ? `Ghi chú người dùng: ${userText}\n` : ""}Văn bản OCR từ ảnh:\n${transcript}` },
    ];
    let lastError = null;
    for (const model of JSON_TEXT_MODELS) {
      try {
        const output = await run(model, { messages: conversion, max_tokens: 1024, temperature: 0, response_format: responseFormat });
        const json = extractJsonObject(outputText(output));
        if (json) return { output, content: json };
      } catch (error) {
        if (error?.name === "TimeoutError" || /model agreement/i.test(String(error?.message))) throw error;
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    return { output: ocr, content: transcript };
  } catch (error) {
    const needsAgreement = /model agreement|submit\s+(?:the\s+)?prompt\s+['“]?agree|license.*prior to using/i.test(String(error?.message || ""));
    if (needsAgreement) {
      const agreementError = new Error("Workers AI model agreement required");
      agreementError.providerStatus = "license_required";
      throw agreementError;
    }
    const code = aiErrorCode(error);
    if (code) {
      const aiError = new Error("Workers AI request failed");
      aiError.providerStatus = `ai_error_${code}`;
      throw aiError;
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

/** One provider call, capped by both the round limit (11s unless capMs is given) and the remaining deadline. */
export async function requestTelegramProvider({ fetch: fetchApi }, provider, messages, tools, remainingMs, { responseFormat = null, capMs = 11000 } = {}) {
  const timeoutMs = Math.min(capMs, remainingMs);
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
  const body = { model: provider.model, messages };
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }
  const skipResponseFormat = provider.name === "nvidia" && /gemma-3/i.test(String(provider.model || ""));
  if (responseFormat && !skipResponseFormat) body.response_format = responseFormat;
  if (provider.name === "nvidia" && responseFormat?.type === "json_object" && /nemotron-3/i.test(String(provider.model || ""))) {
    body.chat_template_kwargs = { enable_thinking: false };
    body.temperature = 0;
  }
  if (provider.name === "gemini" && responseFormat?.type === "json_object" && /gemini-2\.5/i.test(String(provider.model || ""))) {
    body.reasoning_effort = "none";
  }
  return fetchApi(provider.url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}
