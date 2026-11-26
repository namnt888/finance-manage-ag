/**
 * Purpose: Verify and register the authenticated Telegram webhook without exposing runtime credentials.
 * Owns: Bridge-token authorization, Telegram setWebhook/getWebhookInfo calls and sanitized readiness output.
 * Dependencies: Worker URL/configuration and Telegram Bot API client.
 * Invariants: No secret value is accepted from the request or returned; webhook updates remain chat-allowlisted.
 */
export function createTelegramWebhookAdmin({ tgApi, config }) {
  function authorized(request, env) {
    const supplied = request.headers.get("X-Bridge-Token") || "";
    const expected = config.bridgeToken(env);
    return Boolean(expected) && supplied === expected;
  }

  function readiness(env) {
    return config.telegramStatus(env);
  }

  async function webhookInfo(env) {
    const response = await tgApi(env, "getWebhookInfo", {});
    if (!response?.ok) throw new Error("Telegram getWebhookInfo failed");
    const info = response.result || {};
    return {
      url: info.url || null,
      pending_update_count: Number(info.pending_update_count || 0),
      last_error_message: info.last_error_message || null,
      last_error_date: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
      ip_address: info.ip_address || null,
    };
  }

  function verifiedWebhook(url, configStatus, webhook) {
    const expectedUrl = new URL("/webhook/telegram", url.origin).toString();
    const ok = configStatus.status === "configured"
      && webhook.url === expectedUrl
      && !webhook.last_error_message;
    return { expectedUrl, ok };
  }

  return async function handleTelegramWebhookAdmin(request, env, url, cors) {
    if (!authorized(request, env)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...cors, "Content-Type": "application/json" },
      });
    }
    const configStatus = readiness(env);
    if (configStatus.status !== "configured") {
      return new Response(JSON.stringify({ status: "misconfigured", telegram: configStatus }), {
        status: 503, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
    if (request.method === "GET") {
      try {
        const webhook = await webhookInfo(env);
        const verified = verifiedWebhook(url, configStatus, webhook);
        return new Response(JSON.stringify({
          status: verified.ok ? "ok" : "verification_failed",
          telegram: configStatus,
          expected_url: verified.expectedUrl,
          webhook,
        }), {
          status: verified.ok ? 200 : 502,
          headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      } catch {
        return new Response(JSON.stringify({ status: "error", telegram: configStatus }), {
          status: 502, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
    }
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: cors });

    const webhookUrl = new URL("/webhook/telegram", url.origin).toString();
    const registered = await tgApi(env, "setWebhook", {
      url: webhookUrl,
      secret_token: config.telegramWebhookSecret(env),
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false,
    });
    if (!registered?.ok) {
      return new Response(JSON.stringify({ status: "error", telegram: configStatus, operation: "setWebhook" }), {
        status: 502, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
    try {
      const webhook = await webhookInfo(env);
      const verified = verifiedWebhook(url, configStatus, webhook);
      return new Response(JSON.stringify({
        status: verified.ok ? "ok" : "verification_failed",
        telegram: configStatus,
        expected_url: webhookUrl,
        pending_updates_dropped: false,
        webhook,
      }), {
        status: verified.ok ? 200 : 502,
        headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    } catch {
      return new Response(JSON.stringify({ status: "verification_failed", telegram: configStatus }), {
        status: 502, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
  };
}
