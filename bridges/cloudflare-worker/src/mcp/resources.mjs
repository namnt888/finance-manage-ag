/**
 * Purpose: Define canonical MCP protected resource URLs.
 * Owns: Full, read, write and simulation resource identifiers.
 * Dependencies: None.
 * Invariants: OAuth discovery and MCP challenges use the same stable identifiers.
 */
export const MCP_RESOURCE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev/mcp";
export const MCP_OS_RESOURCE_URL = `${MCP_RESOURCE_URL}/os`;
export const MCP_READ_RESOURCE_URL = `${MCP_RESOURCE_URL}/read`;
export const MCP_WRITE_RESOURCE_URL = `${MCP_RESOURCE_URL}/write`;
export const MCP_SIMULATE_RESOURCE_URL = `${MCP_RESOURCE_URL}/simulate`;
