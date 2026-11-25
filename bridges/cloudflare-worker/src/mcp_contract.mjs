/** Purpose: Define the MCP registry contract; Owns: tool-count validation and name fingerprint.
 * Dependencies: None; Invariants: deterministic metadata, no I/O or provider calls.
 */
export const MCP_CONTRACT = Object.freeze({
  toolCount: 47,
  protocolVersion: "2024-11-05",
  requiredToolNames: Object.freeze([
    "ping",
    "get_finance_context",
    "get_finance_snapshot",
    "get_finance_health",
    "get_finance_database_status",
    "get_card_autopay_cycles",
    "seal_account_reconciliation",
    "upsert_card_autopay_batch",
    "upsert_obsidian_markdown_page",
    "submit_finance_transaction",
    "submit_finance_transactions_batch",
  ]),
});

export function validateMcpToolRegistry(tools) {
  const names = Array.isArray(tools) ? tools.map((tool) => tool?.name).filter(Boolean) : [];
  const duplicateNames = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))].sort();
  const missingNames = MCP_CONTRACT.requiredToolNames.filter((name) => !names.includes(name));
  const invalidTools = Array.isArray(tools)
    ? tools.filter((tool) => !tool?.name
      || tool?.inputSchema?.type !== "object"
      || typeof tool?.description !== "string"
      || tool.description.trim().length < 20)
      .map((tool) => tool?.name || "<missing-name>")
    : ["<registry-not-array>"];
  const problems = [];
  if (names.length !== MCP_CONTRACT.toolCount) {
    problems.push(`expected ${MCP_CONTRACT.toolCount} tools, received ${names.length}`);
  }
  if (duplicateNames.length) problems.push(`duplicate tools: ${duplicateNames.join(", ")}`);
  if (missingNames.length) problems.push(`missing required tools: ${missingNames.join(", ")}`);
  if (invalidTools.length) problems.push(`invalid tool definitions: ${invalidTools.join(", ")}`);
  return {
    ok: problems.length === 0,
    tool_count: names.length,
    required_tool_count: MCP_CONTRACT.toolCount,
    missing_names: missingNames,
    duplicate_names: duplicateNames,
    invalid_tools: invalidTools,
    problems,
  };
}

export function assertMcpToolRegistry(tools) {
  const report = validateMcpToolRegistry(tools);
  if (!report.ok) throw new Error(`MCP registry contract failed: ${report.problems.join("; ")}`);
  return report;
}

export function registryFingerprint(tools) {
  const text = Array.isArray(tools) ? tools.map((tool) => tool?.name).filter(Boolean).sort().join("|") : "";
  let hash = 2166136261;
  for (const char of text) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
