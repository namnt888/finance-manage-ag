/**
 * Purpose: Serve direct ledger submissions.
 * Owns: REST token validation and response serialization.
 * Dependencies: Injected ledger service.
 * Invariants: An absent token fails closed; only explicit confirmation may create a ledger write.
 */
export function createLedgerRestRoute({ LEDGER, config }) {
  /** Requires a configured matching token; ledger owns confirmation, atomicity and timeouts. */
  return async function handleLedgerRest(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const bridgeToken = config.bridgeToken(env);
    if (!bridgeToken?.trim() || token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    const body = await request.json();
    const inserted = await LEDGER.submit(env, body);
    return new Response(JSON.stringify({ status: "ok", result: inserted }), {
      headers: { ...cors, "Content-Type": "application/json" },
    });
  };
}
