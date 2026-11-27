/**
 * Purpose: Serve MCP JSON-RPC profiles and guarded facade operations.
 * Owns: Profile schemas, transport headers, request authentication and simulator responses.
 * Dependencies: Injected registry/dispatcher and pure MCP protocol primitives.
 * Invariants: Tool names, schemas, fingerprints and confirmation gates remain unchanged; no finance SQL.
 */
import { BridgeError, publicErrorCode, publicErrorMessage, redactErrorText } from "../../core/errors.mjs";
import { BRIDGE_VERSION, SCHEMA_VERSION } from "../../core/version.mjs";
import { isValidBridgeToken, mcpJsonResponse } from "../../mcp/protocol.mjs";
import { MCP_RESOURCE_URL, MCP_OS_RESOURCE_URL, MCP_READ_RESOURCE_URL, MCP_WRITE_RESOURCE_URL,
  MCP_SIMULATE_RESOURCE_URL } from "../../mcp/resources.mjs";
import { MCP_CONTRACT, registryFingerprint } from "../../mcp_contract.mjs";

export function createMcpRoute({ BRIDGE_TOOLS, executeBridgeTool, config, observer }) {
  const READ_FACADE_OPERATIONS = Object.freeze(BRIDGE_TOOLS.map((tool) => tool.name).filter((name) => (
    name === "ping"
    || name === "get_finance_health"
    || name === "get_finance_database_status"
    || name.startsWith("get_")
  )));

  const WRITE_FACADE_OPERATIONS = Object.freeze([
    "seal_account_reconciliation",
    "set_account_opening_balance",
    "update_finance_account",
    "update_finance_cashback_rule",
    "update_finance_person",
    "update_finance_deploy_config",
    "submit_finance_transaction",
    "submit_finance_transactions_batch",
    "update_finance_transaction",
    "delete_finance_transaction",
    "sync_person_sheet",
    "save_learned_alias",
    "create_finance_account",
    "create_finance_person",
    "create_finance_category",
    "create_finance_cashback_rule",
    "create_finance_shop",
    "delete_finance_account",
    "upsert_card_autopay_batch",
    "upsert_obsidian_markdown_page",
  ]);

  const MCP_READ_TOOLS = [{
    name: "finance_read",
    description: "One consolidated read-only action for Finance OS. Pass operations=[{name, arguments}] to run several read tools in one Gemini permission/action. DB balance, debt and cashback values always come from Turso. This action cannot write or sync Sheet.",
    annotations: {
      title: "Finance read-only facade",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["operations"],
      properties: {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name"],
            properties: {
              name: { type: "string", enum: READ_FACADE_OPERATIONS },
              arguments: { type: "object", default: {} },
            },
          },
        },
      },
    },
  }];

  const ASYNC_SHEET_LEDGER_OPS = new Set([
    "submit_finance_transaction",
    "submit_finance_transactions_batch",
    "update_finance_transaction",
    "delete_finance_transaction",
  ]);

  const MCP_WRITE_TOOLS = [{
    name: "finance_write",
    description: "One guarded Finance OS mutation action. ONLY for explicit Finance OS mutations (transactions, accounts, people, categories, cashback rules, autopay batches, sheet sync, reconciliation seal, Obsidian vault markdown). NEVER call for read-only checks, health/status, GitHub/CI/PR, or Telegram webhook/sendMessage tests. Use updates[] on update_finance_transaction for multi-txn edits. confirm=false is forced by default and returns a preview; confirm=true is required only after explicit user approval. Transaction writes must return Live DB UUID receipts.",
    annotations: {
      title: "Finance guarded mutation facade",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["operation"],
      properties: {
        operation: { type: "string", enum: WRITE_FACADE_OPERATIONS },
        arguments: { type: "object", default: {} },
        confirm: { type: "boolean", default: false, description: "false=preview only; true=execute after explicit approval" },
      },
    },
  }];

  const MCP_SIMULATE_TOOLS = [{
    name: "finance_simulate",
    description: "Read-only Gemini UI/MCP simulator. Returns deterministic fake receipts and never opens Turso, D1, GAS, or any write path. Use before enabling the production Write connector or to test anti-hang timeout/guard behavior.",
    annotations: {
      title: "Finance simulator",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["scenario"],
      properties: {
        scenario: {
          type: "string",
          enum: ["health", "read_batch", "write_preview", "autopay_batch", "account_crud", "transaction_pair", "all", "slow_timeout", "write_guard_reject"],
        },
        delay_ms: { type: "integer", minimum: 0, maximum: 1500, default: 0 },
      },
    },
  }];

  const MCP_OS_TOOLS = [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS];

  function mcpProfileForPath(pathname) {
    if (pathname === "/mcp/os") return { kind: "os", tools: MCP_OS_TOOLS, resource: MCP_OS_RESOURCE_URL };
    if (pathname === "/mcp/read") return { kind: "read", tools: MCP_READ_TOOLS, resource: MCP_READ_RESOURCE_URL };
    if (pathname === "/mcp/write") return { kind: "write", tools: MCP_WRITE_TOOLS, resource: MCP_WRITE_RESOURCE_URL };
    if (pathname === "/mcp/simulate") return { kind: "simulate", tools: MCP_SIMULATE_TOOLS, resource: MCP_SIMULATE_RESOURCE_URL };
    return { kind: "full", tools: BRIDGE_TOOLS, resource: MCP_RESOURCE_URL };
  }

  function mcpToolTimeoutMs(env) {
    return typeof config.mcpToolTimeoutMs === "function" ? config.mcpToolTimeoutMs(env) : 8500;
  }

  async function raceMcpDeadline(promise, timeoutMs, toolName) {
    let timer;
    const operation = Promise.resolve(promise);
    operation.catch(() => {});
    try {
      return await Promise.race([
        operation,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new BridgeError(
            "MCP_TOOL_TIMEOUT",
            `Tool ${toolName || "mcp"} exceeded the ${timeoutMs}ms server MCP deadline. Stop waiting and do not retry in a loop.`,
          )), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function executeMcpFacadeTool(env, profile, toolName, args = {}, { toolTimeoutMs = mcpToolTimeoutMs(env), ctx = null } = {}) {
    if (profile.kind === "simulate" && toolName === "finance_simulate") {
      const scenario = String(args.scenario || "").trim();
      const allowedScenarios = new Set([
        "health", "read_batch", "write_preview", "autopay_batch", "account_crud", "transaction_pair", "all",
        "slow_timeout", "write_guard_reject",
      ]);
      if (!allowedScenarios.has(scenario)) {
        throw new BridgeError("VALIDATION_ERROR", `Unsupported simulator scenario: ${scenario || "<missing>"}`);
      }
      if (scenario === "slow_timeout") {
        await new Promise((resolve) => setTimeout(resolve, toolTimeoutMs + 100));
        return { simulated: true, scenario, database_touched: false, status: "unexpected_completion" };
      }
      const delayMs = Math.min(1500, Math.max(0, Number.parseInt(String(args.delay_ms || 0), 10) || 0));
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const scenarios = {
        health: {
          status: "ok",
          simulated: true,
          connector: "simulate",
          bridge_version: BRIDGE_VERSION,
          active_database: "simulated-turso",
          tool_count: 1,
          database_touched: false,
        },
        read_batch: {
          simulated: true,
          operation_count: 3,
          results: [
            { name: "get_finance_context", result: { accounts: 58, people: 16, categories: 40 } },
            { name: "get_finance_database_status", result: { active_database: "simulated-turso", connection_status: "connected" } },
            { name: "get_card_autopay_cycles", result: { cycle_month: "2026-11", cluster_name: "Cụm 4 thẻ VIB", due_date: "2026-11-21", status: "completed" } },
          ],
        },
        write_preview: {
          simulated: true,
          operation: "submit_finance_transaction",
          preview_only: true,
          database_touched: false,
          result: { status: "confirmation_required", fake_uuid: "simulated-no-live-id" },
        },
        autopay_batch: {
          simulated: true,
          operation: "upsert_card_autopay_batch",
          preview_only: true,
          database_touched: false,
          result: {
            status: "confirmation_required",
            cycle_month: "2026-12",
            due_date: "2026-12-15",
            cluster_name: "VCB Visa Signature",
            source_bank_name: "Vcb Salad",
            total_amount: 8608133,
            items: [{
              card_account_id: "7543fea2-abf8-421b-8419-cdd5056aa1f6",
              card_name: "VCB Visa Signature",
              statement_amount: 8608133,
            }],
          },
        },
        account_crud: {
          simulated: true,
          database_touched: false,
          lifecycle: [
            { action: "create", status: "simulated_created", fake_account_id: "sim-account-001" },
            { action: "update", status: "simulated_updated", fake_account_id: "sim-account-001" },
            { action: "delete", status: "simulated_deleted", fake_account_id: "sim-account-001" },
          ],
        },
        transaction_pair: {
          simulated: true,
          database_touched: false,
          transfer: {
            amount: 4200000,
            source: "VPBank",
            target: "VIB",
            fake_source_id: "sim-txn-source",
            fake_target_id: "sim-txn-target",
          },
        },
      };
      if (scenario === "write_guard_reject") {
        return {
          simulated: true,
          scenario,
          delay_ms: delayMs,
          result: {
            simulated: true,
            allowed: false,
            database_touched: false,
            recommended_connector: "finance_read or outside MCP",
            reason: "Read-only diagnostics, GitHub/CI checks, and Telegram webhook/sendMessage checks must not call finance_write.",
          },
          warning: "No Live DB, Turso, D1, GAS, account or transaction was touched.",
        };
      }
      const selected = scenario === "all"
        ? Object.fromEntries(Object.entries(scenarios).map(([name, value]) => [name, value]))
        : scenarios[scenario];
      return { simulated: true, scenario, delay_ms: delayMs, result: selected, warning: "No Live DB, Turso, D1, GAS, account or transaction was touched." };
    }
    if ((profile.kind === "read" || profile.kind === "os") && toolName === "finance_read") {
      const operations = Array.isArray(args.operations) ? args.operations : [];
      if (!operations.length || operations.length > 12) {
        throw new BridgeError("VALIDATION_ERROR", "finance_read.operations must contain 1-12 operations");
      }
      const deadlineAt = performance.now() + toolTimeoutMs;
      const results = [];
      for (const operation of operations) {
        const name = String(operation?.name || "").trim();
        if (!READ_FACADE_OPERATIONS.includes(name)) {
          throw new BridgeError("VALIDATION_ERROR", `Read connector does not allow operation: ${name || "<missing>"}`);
        }
        const remainingMs = Math.floor(deadlineAt - performance.now());
        if (remainingMs <= 0) {
          results.push({
            name,
            error: {
              code: "MCP_TOOL_TIMEOUT",
              message: `MCP_TOOL_TIMEOUT: finance_read exceeded the ${toolTimeoutMs}ms server MCP deadline before running ${name}.`,
            },
            duration_ms: 0,
          });
          continue;
        }
        const started = performance.now();
        try {
          results.push({
            name,
            result: await raceMcpDeadline(executeBridgeTool(env, name, operation?.arguments || {}, ctx), remainingMs, name),
            duration_ms: Math.round(performance.now() - started),
          });
        } catch (error) {
          observer.failure({ route: "mcp", operation: name, phase: "finance_read_operation", error, startedAt: started });
          results.push({
            name,
            error: {
              code: publicErrorCode(error),
              message: publicErrorMessage(error, config.sensitiveValues(env)),
            },
            duration_ms: Math.round(performance.now() - started),
          });
        }
      }
      const errorCount = results.filter((result) => result.error).length;
      return {
        status: errorCount === 0 ? "ok" : errorCount === results.length ? "error" : "partial",
        read_only: true,
        operation_count: results.length,
        results,
      };
    }
    if ((profile.kind === "write" || profile.kind === "os") && toolName === "finance_write") {
      const operation = String(args.operation || "").trim();
      if (!WRITE_FACADE_OPERATIONS.includes(operation)) {
        throw new BridgeError("VALIDATION_ERROR", `Write connector does not allow operation: ${operation || "<missing>"}`);
      }
      const operationArgs = { ...(args.arguments && typeof args.arguments === "object" ? args.arguments : {}) };
      if (args.confirm === true) operationArgs.confirm = true;
      else operationArgs.confirm = false;
      if (ASYNC_SHEET_LEDGER_OPS.has(operation) && operationArgs.async_sheet_sync === undefined && ctx && typeof ctx.waitUntil === "function") {
        operationArgs.async_sheet_sync = true;
      }
      return {
        operation,
        preview_only: operationArgs.confirm !== true,
        result: await executeBridgeTool(env, operation, operationArgs, ctx),
      };
    }
    if (profile.kind !== "full") {
      throw new BridgeError("UNKNOWN_TOOL", `Tool not available on ${profile.kind} connector: ${toolName}`);
    }
    return await executeBridgeTool(env, toolName, args, ctx);
  }

  async function handleMcpRequest(request, env, cors, ctx = null) {
    const profile = mcpProfileForPath(new URL(request.url).pathname);
    const token = new URL(request.url).searchParams.get("token")
      || request.headers.get("X-Bridge-Token")
      || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (bridgeToken && !await isValidBridgeToken(token, bridgeToken)) {
      return mcpJsonResponse({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized: invalid BRIDGE_API_TOKEN" }, id: null }, {
        status: 401,
        cors,
        tools: profile.tools,
        headers: {
          "WWW-Authenticate": `Bearer resource_metadata="${profile.resource.replace(MCP_RESOURCE_URL, `${MCP_RESOURCE_URL.replace("/mcp", "/.well-known/oauth-protected-resource/mcp")}`)}"`,
        },
      });
    }

    let rpc;
    try {
      rpc = await request.json();
    } catch {
      return mcpJsonResponse({
        jsonrpc: "2.0",
        error: { code: -32700, message: "Parse error" },
        id: null,
      }, { cors, tools: profile.tools });
    }
    const id = rpc.id ?? null;
    const method = rpc.method;
    const params = rpc.params || {};

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return new Response(null, {
        status: 202,
        headers: { ...cors, "Cache-Control": "no-store" },
      });
    }

    let result;
    if (method === "initialize") {
      result = {
        protocolVersion: MCP_CONTRACT.protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: `finance-manage-ag-${profile.kind}`, version: BRIDGE_VERSION },
        instructions: profile.kind === "simulate"
          ? "Use the single finance_simulate action only. Every response is fake and no database/GAS operation occurs."
          : profile.kind === "read"
          ? "Use the single finance_read action with operations[] for all read-only queries. Batch up to 12 reads in one permission action."
          : profile.kind === "write"
            ? "Use the single finance_write action. Omit confirm or set confirm=false for preview; execute only after explicit user approval."
            : "Stateless Streamable HTTP endpoint. Reconnect and refresh tools/list after a bridge_version or registry_fingerprint change.",
        _meta: {
          bridge_version: BRIDGE_VERSION,
          schema_version: SCHEMA_VERSION,
          connector: profile.kind,
          tool_count: profile.tools.length,
          registry_fingerprint: registryFingerprint(profile.tools),
        },
      };
    } else if (method === "ping") {
      result = {
        status: "ok",
        bridge_version: BRIDGE_VERSION,
        schema_version: SCHEMA_VERSION,
        connector: profile.kind,
        tool_count: profile.tools.length,
        registry_fingerprint: registryFingerprint(profile.tools),
        server_time: new Date().toISOString(),
        database_independent: true,
      };
    } else if (method === "tools/list") {
      result = {
        tools: profile.tools,
        _meta: {
          bridge_version: BRIDGE_VERSION,
          schema_version: SCHEMA_VERSION,
          connector: profile.kind,
          tool_count: profile.tools.length,
          registry_fingerprint: registryFingerprint(profile.tools),
        },
      };
    } else if (method === "tools/call") {
      const toolName = params.name;
      const args = params.arguments || {};
      const startedAt = performance.now();
      const toolTimeoutMs = mcpToolTimeoutMs(env);
      let payload;
      try {
        payload = await raceMcpDeadline(
          executeMcpFacadeTool(env, profile, toolName, args, { toolTimeoutMs, ctx }),
          toolTimeoutMs,
          toolName,
        );
      } catch (err) {
        const secrets = config.sensitiveValues(env);
        const message = publicErrorMessage(err, secrets);
        const errorCode = publicErrorCode(err);
        observer.failure({ route: "mcp", operation: toolName, phase: "tool", error: err, startedAt });
        const rpcCode = errorCode === "UNKNOWN_TOOL" ? -32601 : errorCode === "VALIDATION_ERROR" ? -32602 : -32000;
        const isMcpTimeout = errorCode === "MCP_TOOL_TIMEOUT";
        return mcpJsonResponse({
          jsonrpc: "2.0",
          error: {
            code: rpcCode,
            message,
            data: {
              error_code: errorCode,
              tool: typeof toolName === "string" ? redactErrorText(toolName, secrets) : "",
              bridge_version: BRIDGE_VERSION,
              registry_fingerprint: registryFingerprint(profile.tools),
              reconnect_required: errorCode === "UNKNOWN_TOOL",
              ...(isMcpTimeout ? { retryable: false, timeout_ms: toolTimeoutMs } : {}),
              hint: errorCode === "UNKNOWN_TOOL"
                ? "Refresh the MCP connector so the client reloads tools/list; this server is stateless."
                : isMcpTimeout
                  ? "Server aborted the MCP tool call before client timeout. Stop waiting; do not retry in a loop (reuse idempotency_key if retrying a write after verifying DB)."
                  : undefined,
            },
          },
          id,
        }, { cors, tools: profile.tools });
      }
      result = {
        content: [{ type: "text", text: JSON.stringify(payload) }],
      };
    } else {
      return mcpJsonResponse({
        jsonrpc: "2.0",
        error: { code: -32601, message: `Method not found: ${redactErrorText(method, config.sensitiveValues(env))}` },
        id,
      }, { cors, tools: profile.tools });
    }

    return mcpJsonResponse({ jsonrpc: "2.0", id, result }, { cors, tools: profile.tools });
  }

  /** Validates MCP bearer tokens and JSON-RPC; mutations/timeouts are delegated to guarded services. */
  return async function handleMcpRoute(request, env, cors, ctx = null) {
    if (request.method === "POST") {
      return await handleMcpRequest(request, env, cors, ctx);
    }
    if (request.method === "DELETE") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method === "GET" && (request.headers.get("Accept") || "").includes("text/html")) {
      return new Response(`<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Finance Manage Ag Bridge</title></head>
<body style="font-family:system-ui;max-width:720px;margin:4rem auto;padding:0 1rem;line-height:1.55">
<h1>Finance Manage Ag Bridge đang hoạt động</h1>
<p>URL này là endpoint MCP Streamable HTTP, không phải trang web thao tác.</p>
<p>Connector phải cấu hình URL dưới dạng:</p>
<pre style="padding:1rem;background:#f3f4f6;overflow:auto">${MCP_RESOURCE_URL}</pre>
<p>Nếu connector yêu cầu xác thực, hệ thống sẽ tự mở OAuth hoặc yêu cầu nhập <code>BRIDGE_API_TOKEN</code>.</p>
<p>Phiên bản: <strong>${BRIDGE_VERSION}</strong> · Backend chính: <strong>Turso/libSQL</strong></p>
</body></html>`, {
        status: 200,
        headers: { ...cors, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    return new Response(JSON.stringify({ error: "Method Not Allowed: use POST /mcp" }), {
      status: 405,
      headers: { ...cors, Allow: "POST, DELETE, OPTIONS", "Content-Type": "application/json" },
    });
  };
}
