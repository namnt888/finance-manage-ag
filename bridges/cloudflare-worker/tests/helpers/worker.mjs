/**
 * Test-only helpers for driving the Worker entry point in-process (no wrangler, no network, no live database).
 * The Worker module is imported once; every request gets an isolated ExecutionContext so background
 * work (`ctx.waitUntil`) can be awaited deterministically.
 */
export const TEST_TOKEN = "phase1-test-token";
export const TEST_ORIGIN = "https://bridge.test";

let cachedWorker;

/** Imports the production Worker module (`src/index.js`) once per test process. */
export async function loadWorker() {
  cachedWorker ??= (await import("../../src/index.js")).default;
  return cachedWorker;
}

/** Minimal ExecutionContext: `settle()` waits for every promise registered through `waitUntil`. */
export function createContext() {
  const pending = [];
  return {
    waitUntil(promise) {
      pending.push(Promise.resolve(promise).catch(() => {}));
    },
    passThroughOnException() {},
    async settle() {
      while (pending.length) await Promise.all(pending.splice(0));
    },
  };
}

/** Sends one JSON-RPC request to an MCP profile path (`/mcp`, `/mcp/read`, `/mcp/write`, `/mcp/simulate`). */
export async function mcpRequest(worker, env, { path = "/mcp", method, params = {}, id = 1, token = TEST_TOKEN, headers = {} } = {}) {
  const request = new Request(`${TEST_ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { "X-Bridge-Token": token } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const ctx = createContext();
  const response = await worker.fetch(request, env, ctx);
  await ctx.settle();
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, body: text ? JSON.parse(text) : null };
}

/** Calls an MCP tool and returns its parsed JSON payload; throws the JSON-RPC error message on failure. */
export async function callTool(worker, env, name, args = {}, options = {}) {
  const response = await mcpRequest(worker, env, { ...options, method: "tools/call", params: { name, arguments: args } });
  if (response.body?.error) {
    const error = new Error(response.body.error.message);
    error.rpc = response.body.error;
    throw error;
  }
  return JSON.parse(response.body.result.content[0].text);
}

/** Plain HTTP request helper for non-MCP routes (OAuth discovery, webhooks). */
export async function httpRequest(worker, env, path, init = {}) {
  const ctx = createContext();
  const response = await worker.fetch(new Request(`${TEST_ORIGIN}${path}`, init), env, ctx);
  await ctx.settle();
  const text = await response.text();
  return { status: response.status, headers: response.headers, text };
}

/** Header names that form the externally visible MCP contract. */
export const CONTRACT_HEADERS = [
  "cache-control",
  "content-type",
  "x-finance-bridge-version",
  "x-finance-schema-version",
  "x-finance-tool-count",
  "x-finance-registry-fingerprint",
];

export function pickHeaders(headers, names = CONTRACT_HEADERS) {
  return Object.fromEntries(names.map((name) => [name, headers.get(name)]));
}
