/**
 * Purpose: Serve the existing full, compact and transaction snapshot endpoints.
 * Owns: HTTP authentication, query parameters, serialization and cache headers.
 * Dependencies: Injected finance read services.
 * Invariants: No financial SQL or writes in the transport layer; response shapes remain unchanged.
 */
export function createSnapshotRoutes({ httpReads, getFinanceTransactions, config }) {
  /** Enforces the configured token when present; read-only service calls use adapter DB timeouts. */
  async function handleFullSnapshot(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (bridgeToken && token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    const payload = await httpReads.getFullSnapshot(env);
    return new Response(JSON.stringify(payload), {
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  }
  /** Enforces the configured token when present; compact snapshot is read-only and uses adapter DB timeouts. */
  async function handleSnapshot(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (bridgeToken && token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    const payload = await httpReads.getSnapshot(env);
    return new Response(JSON.stringify(payload), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  /** Enforces the configured token when present; validates filters and uses read-only, DB-timeout-bounded queries. */
  async function handleTransactions(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (bridgeToken && token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    const payload = await getFinanceTransactions(env, {
      account_name: url.searchParams.get("account_name"),
      account_id: url.searchParams.get("account_id"),
      exact_match: url.searchParams.get("exact_match") === "true",
      offset: url.searchParams.get("offset"),
      order: url.searchParams.get("order"),
      person_name: url.searchParams.get("person_name"),
      from_date: url.searchParams.get("from_date"),
      to_date: url.searchParams.get("to_date"),
      cycle_tag: url.searchParams.get("cycle_tag"),
      limit: url.searchParams.get("limit"),
    });
    return new Response(JSON.stringify(payload), {
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  return { handleFullSnapshot, handleSnapshot, handleTransactions };
}
