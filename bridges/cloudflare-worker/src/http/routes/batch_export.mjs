/**
 * Purpose: HTTP transport for POST /api/batch-export.
 * Owns: Bridge token authentication and JSON request/response framing.
 * Dependencies: Injected batchExportService and config.
 * Invariants: Zero finance SQL in HTTP transport; fails closed when token is missing/invalid.
 */
export function createBatchExportRoute({ batchExportService, config }) {
  return async function handleBatchExport(request, env, url, cors) {
    const token = url.searchParams.get("token")
      || request.headers.get("X-Bridge-Token")
      || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (!bridgeToken?.trim() || token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    let body = {};
    try { body = await request.json(); } catch {}
    const out = await batchExportService.dispatchBatchExport(env, body);
    return new Response(
      JSON.stringify(out.ok ? out.result : {
        error: out.error,
        message: out.message,
        incomplete: out.incomplete,
        item_count: out.item_count,
        total_amount: out.total_amount,
      }),
      { status: out.status, headers: { ...cors, "Content-Type": "application/json" } },
    );
  };
}
