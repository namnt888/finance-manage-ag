import { MCP_CONTRACT } from "../src/mcp_contract.mjs";

const endpoint = process.env.MCP_ENDPOINT
  || "https://finance-manage-ag-bridge.namnt05.workers.dev/mcp";
const token = process.env.BRIDGE_API_TOKEN;
const minimumVersion = process.env.MINIMUM_BRIDGE_VERSION || "2026.11.23.4";
const requestTimeoutMs = Number.parseInt(process.env.MCP_SMOKE_TIMEOUT_MS || "7000", 10);

if (!token) throw new Error("BRIDGE_API_TOKEN is required for authenticated MCP smoke verification");

let requestId = 0;

async function rpc(method, params = {}) {
  const started = performance.now();
  const response = await fetch(endpoint, {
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
    throw new Error(`${method} returned non-JSON content type: ${contentType}`);
  }
  const body = await response.json();
  if (!response.ok || body.error) {
    throw new Error(`${method} failed: ${JSON.stringify(body.error || body)}`);
  }
  if (response.headers.get("cache-control") !== "no-store") {
    throw new Error(`${method} is missing Cache-Control: no-store`);
  }
  return { result: body.result, duration_ms: Math.round(performance.now() - started), headers: response.headers };
}

async function callTool(name, args = {}) {
  const response = await rpc("tools/call", { name, arguments: args });
  return { ...JSON.parse(response.result.content[0].text), request_duration_ms: response.duration_ms };
}

function assertVersion(version) {
  if (String(version || "") < minimumVersion) {
    throw new Error(`Bridge version ${version || "<missing>"} is older than ${minimumVersion}`);
  }
}

function summarizeHeaders(headers) {
  return {
    bridge_version: headers.get("x-finance-bridge-version"),
    schema_version: headers.get("x-finance-schema-version"),
    tool_count: Number(headers.get("x-finance-tool-count")),
    registry_fingerprint: headers.get("x-finance-registry-fingerprint"),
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
const autopay = await callTool("get_card_autopay_cycles", {});
const previewCard = autopay.clusters?.[0]?.cards?.[0];
if (!previewCard?.card_name) throw new Error("Autopay read did not return a card for preview verification");
const autopayPreview = await callTool("upsert_card_autopay_batch", {
  due_date: autopay.clusters[0].due_date,
  items: [{ card_name: previewCard.card_name, amount: 0 }],
  confirm: false,
});

const facadeEndpoint = endpoint.replace(/\/mcp$/, "/mcp/read");
const readFacadeResponse = await fetch(facadeEndpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Bridge-Token": token },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: "facade-read-smoke",
    method: "tools/call",
    params: {
      name: "finance_read",
      arguments: {
        operations: [
          { name: "get_finance_database_status", arguments: {} },
          { name: "get_finance_health", arguments: {} },
        ],
      },
    },
  }),
  signal: AbortSignal.timeout(requestTimeoutMs),
});
const readFacadeBody = await readFacadeResponse.json();
if (!readFacadeResponse.ok || readFacadeBody.error) {
  throw new Error(`Read MCP facade failed: ${JSON.stringify(readFacadeBody.error || readFacadeBody)}`);
}
const readFacade = JSON.parse(readFacadeBody.result.content[0].text);

const listedNames = listed.result.tools.map((tool) => tool.name);
assertVersion(initialized.result.serverInfo.version);
assertVersion(ping.bridge_version);
if (listedNames.length !== MCP_CONTRACT.toolCount) {
  throw new Error(`tools/list returned ${listedNames.length}, expected ${MCP_CONTRACT.toolCount}`);
}
for (const required of MCP_CONTRACT.requiredToolNames) {
  if (!listedNames.includes(required)) throw new Error(`Missing required MCP tool: ${required}`);
}
if (ping.tool_count !== MCP_CONTRACT.toolCount || ping.tools.length !== MCP_CONTRACT.toolCount) {
  throw new Error(`ping registry mismatch: ${JSON.stringify({ tool_count: ping.tool_count, names: ping.tools?.length })}`);
}
if (status.active_database !== "turso" || status.is_fallback_active || status.connection_status !== "connected") {
  throw new Error(`Turso primary not connected: ${JSON.stringify(status)}`);
}
if (autopayPreview.status !== "confirmation_required") {
  throw new Error(`Autopay preview did not require confirmation: ${JSON.stringify(autopayPreview)}`);
}
if (health.backend !== "turso" || health.fallback_active || health.connection_status !== "connected") {
  throw new Error(`Health does not report connected Turso: ${JSON.stringify(health)}`);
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
    counts: health.counts,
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
