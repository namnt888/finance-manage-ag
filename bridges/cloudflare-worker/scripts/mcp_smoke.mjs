import { MCP_CONTRACT, registryFingerprint, validateMcpToolRegistry } from "../src/mcp_contract.mjs";
import { MIGRATION_VERSION, SCHEMA_VERSION } from "../src/core/version.mjs";

const endpoint = process.env.MCP_ENDPOINT
  || "https://finance-manage-ag-bridge.namnt05.workers.dev/mcp";
const token = process.env.BRIDGE_API_TOKEN;
const minimumVersion = process.env.MINIMUM_BRIDGE_VERSION || "2026.11.26.1";
const expectedBuildId = String(process.env.EXPECTED_BUILD_ID || "").trim();
const requestTimeoutMs = Number.parseInt(process.env.MCP_SMOKE_TIMEOUT_MS || "7000", 10);
const expectedFingerprint = "fnv1a-729ebfd6";
const configuredRolloutWindowMs = Number(process.env.MCP_ROLLOUT_WINDOW_MS || "20000");
const rolloutWindowMs = Number.isFinite(configuredRolloutWindowMs) && configuredRolloutWindowMs >= 0
  ? Math.min(configuredRolloutWindowMs, 60000)
  : 20000;
const rolloutRetryMs = 1500;

if (!token) throw new Error("BRIDGE_API_TOKEN is required for authenticated MCP smoke verification");
let endpointUrl;
try { endpointUrl = new URL(endpoint); }
catch { throw new Error("MCP_ENDPOINT must be a valid HTTP(S) /mcp URL"); }
if (!["http:", "https:"].includes(endpointUrl.protocol) || endpointUrl.pathname !== "/mcp"
    || endpointUrl.username || endpointUrl.password || endpointUrl.search || endpointUrl.hash) {
  throw new Error("MCP_ENDPOINT must be an HTTP(S) /mcp URL without credentials or query parameters");
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(endpointUrl.hostname.toLowerCase())
    && !/^[0-9a-f]{40}$/i.test(expectedBuildId)) {
  throw new Error("EXPECTED_BUILD_ID must be the full 40-character release SHA for a non-loopback MCP smoke");
}

let requestId = 0;

async function safeFetch(target, options) {
  try { return await fetch(target, options); }
  catch { throw new Error("MCP request failed or timed out"); }
}

function assertBuild(headers) {
  if (expectedBuildId && headers.get("x-finance-build-id") !== expectedBuildId) {
    const error = new Error("MCP response build identity does not match the release");
    error.code = "BUILD_IDENTITY_PENDING";
    throw error;
  }
}

function isRolloutRetryable(method, params) {
  if (!expectedBuildId) return false;
  if (method === "initialize" || method === "tools/list") return true;
  if (method !== "tools/call") return false;
  return new Set([
    "ping",
    "get_finance_database_status",
    "get_finance_health",
    "finance_simulate",
    "get_card_autopay_cycles",
    "finance_read",
  ]).has(String(params?.name || ""));
}

async function rpc(method, params = {}, target = endpoint) {
  const rolloutStarted = performance.now();
  const deadline = rolloutStarted + Math.max(0, rolloutWindowMs);
  let response;
  let parsedBody;
  let requestStarted;
  for (;;) {
    requestStarted = performance.now();
    response = await safeFetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bridge-Token": token,
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: `smoke-${++requestId}`, method, params }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.startsWith("application/json")) {
      throw new Error(`${method} returned a non-JSON response`);
    }
    try { parsedBody = await response.json(); }
    catch { throw new Error(`${method} returned invalid JSON`); }
    let pendingBuild = false;
    try { assertBuild(response.headers); }
    catch (error) {
      if (error.code !== "BUILD_IDENTITY_PENDING") throw error;
      pendingBuild = true;
    }
    if (!pendingBuild) {
      break;
    }
    if (!isRolloutRetryable(method, params) || !response.ok || parsedBody.error || performance.now() >= deadline) {
      throw new Error("MCP response build identity does not match the release");
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(rolloutRetryMs, Math.max(0, deadline - performance.now()))));
    if (performance.now() >= deadline) {
      throw new Error("MCP response build identity does not match the release");
    }
  }
  if (!response.ok || parsedBody.error) {
    throw new Error(`${method} failed with HTTP ${response.status} or a JSON-RPC error`);
  }
  if (response.headers.get("cache-control") !== "no-store") {
    throw new Error(`${method} is missing Cache-Control: no-store`);
  }
  return { result: parsedBody.result, duration_ms: Math.round(performance.now() - requestStarted), headers: response.headers };
}

async function callTool(name, args = {}, target = endpoint) {
  const response = await rpc("tools/call", { name, arguments: args }, target);
  let payload;
  try { payload = JSON.parse(response.result.content[0].text); }
  catch { throw new Error(`${name} returned invalid tool content`); }
  return { ...payload, request_duration_ms: response.duration_ms };
}

function assertVersion(version) {
  const format = /^\d{4}\.\d{2}\.\d{2}\.\d+$/;
  if (!format.test(String(version || "")) || !format.test(minimumVersion)) {
    throw new Error("Bridge version or minimum version is invalid");
  }
  const current = version.split(".").map(Number);
  const minimum = minimumVersion.split(".").map(Number);
  for (let i = 0; i < current.length; i++) {
    if (current[i] > minimum[i]) return;
    if (current[i] < minimum[i]) throw new Error("Bridge version is older than the release minimum");
  }
}

function summarizeHeaders(headers) {
  return {
    bridge_version: headers.get("x-finance-bridge-version"),
    schema_version: headers.get("x-finance-schema-version"),
    tool_count: Number(headers.get("x-finance-tool-count")),
    registry_fingerprint: headers.get("x-finance-registry-fingerprint"),
    build_id: headers.get("x-finance-build-id"),
  };
}

const initialized = await rpc("initialize", {
  protocolVersion: MCP_CONTRACT.protocolVersion,
  capabilities: {},
  clientInfo: { name: "finance-deploy-smoke", version: "1.0.0" },
});
const listed = await rpc("tools/list", {});
const ping = await callTool("ping");
const status = await callTool("get_finance_database_status");
const health = await callTool("get_finance_health");
const simulated = await callTool("finance_simulate", { scenario: "all" }, `${endpoint}/simulate`);
const simulatedAutopay = await callTool("finance_simulate", { scenario: "autopay_batch" }, `${endpoint}/simulate`);
const simulatedPrunePreview = await callTool("finance_simulate", { scenario: "batch_sheet_prune", bank: "VIB" }, `${endpoint}/simulate`);
const simulatedPruneConfirm = await callTool("finance_simulate", {
  scenario: "batch_sheet_prune",
  bank: "VIB",
  confirm: true,
  review_token: simulatedPrunePreview.result?.result?.review_token,
}, `${endpoint}/simulate`);
const autopay = await callTool("get_card_autopay_cycles", {});
const previewCard = autopay.clusters?.[0]?.cards?.[0];
if (!previewCard?.card_name) throw new Error("Autopay read did not return a card for preview verification");
const autopayPreview = await callTool("upsert_card_autopay_batch", {
  due_date: autopay.clusters[0].due_date,
  items: [{ card_name: previewCard.card_name, amount: 0 }],
  confirm: false,
});

const facadeEndpoint = endpoint.replace(/\/mcp$/, "/mcp/read");
const readFacadeResponse = await rpc("tools/call", {
  name: "finance_read",
  arguments: {
    operations: [
      { name: "get_finance_database_status", arguments: {} },
      { name: "get_finance_health", arguments: {} },
    ],
  },
}, facadeEndpoint);
let readFacade;
try {
  readFacade = JSON.parse(readFacadeResponse.result.content[0].text);
} catch { throw new Error("Read MCP facade returned invalid tool content"); }

const listedNames = listed.result.tools.map((tool) => tool.name);
assertVersion(initialized.result.serverInfo.version);
assertVersion(ping.bridge_version);
const bridgeVersion = initialized.result.serverInfo.version;
if ([initialized.result._meta?.bridge_version, listed.result._meta?.bridge_version,
  initialized.headers.get("x-finance-bridge-version"), listed.headers.get("x-finance-bridge-version"),
  ping.bridge_version, status.bridge_version, health.bridge_version,
  readFacade.results?.find((item) => item.name === "get_finance_database_status")?.result?.bridge_version,
  readFacade.results?.find((item) => item.name === "get_finance_health")?.result?.bridge_version]
  .some((value) => value !== bridgeVersion)) {
  throw new Error("MCP bridge version metadata is inconsistent");
}
if ([initialized.result._meta?.schema_version, listed.result._meta?.schema_version,
  initialized.headers.get("x-finance-schema-version"), listed.headers.get("x-finance-schema-version"),
  status.schema_version, health.schema_version,
  readFacade.results?.find((item) => item.name === "get_finance_database_status")?.result?.schema_version,
  readFacade.results?.find((item) => item.name === "get_finance_health")?.result?.schema_version]
  .some((value) => value !== SCHEMA_VERSION)
    || status.migration_target !== MIGRATION_VERSION || status.migration_version !== MIGRATION_VERSION) {
  throw new Error("MCP schema or migration metadata does not match the release");
}
if (listedNames.length !== MCP_CONTRACT.toolCount) {
  throw new Error(`tools/list returned ${listedNames.length}, expected ${MCP_CONTRACT.toolCount}`);
}
const registry = validateMcpToolRegistry(listed.result.tools);
const fingerprint = registryFingerprint(listed.result.tools);
if (!registry.ok || fingerprint !== expectedFingerprint || initialized.result._meta?.registry_fingerprint !== fingerprint
    || listed.result._meta?.registry_fingerprint !== fingerprint
    || initialized.headers.get("x-finance-registry-fingerprint") !== fingerprint
    || listed.headers.get("x-finance-registry-fingerprint") !== fingerprint) {
  throw new Error("MCP registry or fingerprint does not match the release contract");
}
for (const required of MCP_CONTRACT.requiredToolNames) {
  if (!listedNames.includes(required)) throw new Error(`Missing required MCP tool: ${required}`);
}
if (ping.tool_count !== MCP_CONTRACT.toolCount || ping.tools.length !== MCP_CONTRACT.toolCount) {
  throw new Error("ping registry count mismatch");
}
if (status.active_database !== "turso" || status.is_primary_connected !== true
    || status.is_fallback_active !== false || status.connection_status !== "connected") {
  throw new Error("Turso primary is not connected or fallback is active");
}
if (autopayPreview.status !== "confirmation_required") {
  throw new Error("Autopay preview did not require confirmation");
}
if (health.backend !== "turso" || health.status !== "ok" || health.fallback_active !== false || health.connection_status !== "connected") {
  throw new Error("Health does not report connected Turso");
}
if (health.release_ready !== true || health.integrations?.telegram?.status !== "configured") {
  throw new Error("Health does not report a production-ready Telegram webhook configuration");
}
const telegramStarted = performance.now();
const telegramAdminEndpoint = endpoint.replace(/\/mcp$/, "/api/telegram-webhook");
let telegramAdminResponse = await safeFetch(telegramAdminEndpoint, {
  method: "GET",
  headers: { "X-Bridge-Token": token },
  signal: AbortSignal.timeout(requestTimeoutMs),
});
let telegramAdmin;
try { telegramAdmin = await telegramAdminResponse.json(); }
catch { throw new Error("Telegram webhook readiness returned invalid JSON"); }
const expectedTelegramWebhook = new URL("/webhook/telegram", endpointUrl.origin).toString();
const pendingTelegramUpdates = Number(telegramAdmin.webhook?.pending_update_count || 0);
if (telegramAdmin.webhook?.url === expectedTelegramWebhook
    && telegramAdmin.webhook?.last_error_message && pendingTelegramUpdates > 0) {
  telegramAdminResponse = await safeFetch(telegramAdminEndpoint, {
    method: "POST",
    headers: { "X-Bridge-Token": token },
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  try { telegramAdmin = await telegramAdminResponse.json(); }
  catch { throw new Error("Telegram webhook refresh returned invalid JSON"); }
}
const telegramConfigured = !telegramAdmin?.telegram || telegramAdmin.telegram.status === "configured";
const webhookUrlMatches = telegramAdmin?.expected_url === expectedTelegramWebhook
  && telegramAdmin?.webhook?.url === expectedTelegramWebhook
  && telegramConfigured;
const pendingUpdates = Number(telegramAdmin?.webhook?.pending_update_count || 0);
if (!webhookUrlMatches || (telegramAdmin?.webhook?.last_error_message && pendingUpdates > 0)) {
  const detail = telegramAdmin?.webhook?.last_error_message || telegramAdmin?.status || `HTTP ${telegramAdminResponse.status}`;
  throw new Error(`Telegram webhook is not registered and healthy at the expected Worker URL (${detail}; pending=${pendingUpdates})`);
}
if (telegramAdmin?.webhook?.last_error_message) {
  console.warn(`[mcp_smoke] Ignoring historical Telegram last_error_message (pending_update_count=0): ${telegramAdmin.webhook.last_error_message}`);
}
const telegramDurationMs = Math.round(performance.now() - telegramStarted);
if (simulated.simulated !== true || simulated.scenario !== "all" || simulated.result?.health?.database_touched !== false
    || simulated.result?.autopay_batch?.preview_only !== true || simulated.result?.autopay_batch?.database_touched !== false
    || simulatedAutopay.simulated !== true || simulatedAutopay.scenario !== "autopay_batch" || simulatedAutopay.result?.preview_only !== true
    || simulatedAutopay.result?.database_touched !== false
    || simulatedPrunePreview.result?.result?.status !== "confirmation_required"
    || simulatedPrunePreview.result?.database_touched !== false
    || simulatedPruneConfirm.result?.result?.status !== "completed"
    || simulatedPruneConfirm.result?.database_touched !== false) {
  throw new Error("Read-only simulator did not return the expected safe scenarios");
}
const facadeStatus = readFacade.results?.find((item) => item.name === "get_finance_database_status")?.result;
const facadeHealth = readFacade.results?.find((item) => item.name === "get_finance_health")?.result;
if (readFacade.status !== "ok" || readFacade.operation_count !== 2
    || facadeStatus?.active_database !== "turso" || facadeStatus?.is_primary_connected !== true
    || facadeStatus?.is_fallback_active !== false
    || facadeStatus?.connection_status !== "connected" || facadeHealth?.backend !== "turso"
    || facadeHealth?.status !== "ok" || facadeHealth?.fallback_active !== false || facadeHealth?.connection_status !== "connected") {
  throw new Error("Read MCP facade did not confirm healthy primary Turso");
}
if (initialized.duration_ms > 1500 || listed.duration_ms > 1500 || ping.request_duration_ms > 1500) {
  throw new Error("initialize/tools/list/ping exceeded the 1500ms handshake budget");
}
if (status.request_duration_ms > requestTimeoutMs || health.request_duration_ms > requestTimeoutMs) {
  throw new Error("Database health tools exceeded the MCP smoke timeout budget");
}

console.log(JSON.stringify({
  endpoint,
  initialize: {
    bridge_version: initialized.result.serverInfo.version,
    duration_ms: initialized.duration_ms,
    meta: initialized.result._meta,
    headers: summarizeHeaders(initialized.headers),
  },
  tools_list: {
    tool_count: listedNames.length,
    required_tools_present: MCP_CONTRACT.requiredToolNames,
    duration_ms: listed.duration_ms,
    meta: listed.result._meta,
  },
  ping: {
    bridge_version: ping.bridge_version,
    tool_count: ping.tool_count,
    duration_ms: ping.duration_ms,
    request_duration_ms: ping.request_duration_ms,
  },
  database_status: {
    active_database: status.active_database,
    is_primary_connected: status.is_primary_connected,
    is_fallback_active: status.is_fallback_active,
    connection_status: status.connection_status,
    bridge_version: status.bridge_version,
    schema_version: status.schema_version,
    duration_ms: status.duration_ms,
  },
  health: {
    backend: health.backend,
    status: health.status,
    connection_status: health.connection_status,
    fallback_active: health.fallback_active,
    bridge_version: health.bridge_version,
    schema_version: health.schema_version,
    tool_count: health.tool_count,
    duration_ms: health.duration_ms,
  },
  telegram: {
    status: telegramAdmin.status,
    webhook_url: telegramAdmin.webhook.url,
    pending_update_count: telegramAdmin.webhook.pending_update_count,
    duration_ms: telegramDurationMs,
  },
  simulator: {
    scenarios: [simulated.scenario, simulatedAutopay.scenario, "autopay_sheet_prune"],
    prune_preview_confirm: `${simulatedPrunePreview.result.result.status}->${simulatedPruneConfirm.result.result.status}`,
    database_touched: false,
  },
  autopay: {
    cycle_month: autopay.cycle_month,
    cluster_count: autopay.cluster_count,
    write_tool_present: listedNames.includes("upsert_card_autopay_batch"),
    request_duration_ms: autopay.request_duration_ms,
    preview_status: autopayPreview.status,
    preview_request_duration_ms: autopayPreview.request_duration_ms,
  },
  connectors: {
    legacy_tool_count: MCP_CONTRACT.toolCount,
    read_action_count: 1,
    read_operation_count: readFacade.operation_count,
    write_action_count: 1,
  },
}, null, 2));
