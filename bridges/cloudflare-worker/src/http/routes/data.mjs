/**
 * Purpose: Serve the existing SQL and backup HTTP endpoints.
 * Owns: Authentication and response serialization for database administration.
 * Dependencies: Injected database service.
 * Invariants: SQL execution and backend timeout/routing policy remain in the database layer.
 */
export function createDataRoutes({ httpReads, config }) {
  /** Enforces the configured token when present; executes supplied SQL with timeout/routing delegated to the adapter. */
  async function handleSql(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (bridgeToken && token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    const body = await request.json();
    const rows = await httpReads.executeSql(env, body.query || "", Array.isArray(body.params) ? body.params : []);
    return new Response(JSON.stringify({ backend: httpReads.getDbBackend(env), rows }), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  /** Enforces the configured token when present; exports through timeout-bounded, read-only database calls. */
  async function handleBackup(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (bridgeToken && token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    const dump = await httpReads.exportBackup(env);
    return new Response(JSON.stringify(dump, null, 2), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  return { handleSql, handleBackup };
}
