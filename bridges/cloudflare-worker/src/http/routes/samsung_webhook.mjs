/**
 * Purpose: Serve signed Samsung transaction preview and confirmation.
 * Owns: Webhook authentication, request validation and signed-draft transport.
 * Dependencies: Injected parser and ledger service; draft signature and date primitives.
 * Invariants: Only a server-signed frozen plan and explicit confirmation can reach a ledger commit.
 */
import { isSamsungDraft, signSamsungDraft, verifySamsungDraft } from "../../samsung/draft.mjs";
import { resolveImageAccount } from "../../samsung/account_resolver.mjs";
import { normalizeOccurredAt } from "../../core/dates.mjs";
import { jsonResponse } from "../../mcp/protocol.mjs";
import { canonicalImageData } from "../../core/image_hash.mjs";

export function createSamsungWebhook({ LEDGER, parseWithMistral, config, pushTelegramImage, pushDiscordDraft = null, reads }) {
  function canMirrorToDiscord(env, body) {
    if (typeof pushDiscordDraft !== "function") return false;
    const channelId = String(body?.channel_id || config?.discordChannelTxnId?.(env) || "").trim();
    const botToken = String(config?.discordBotToken?.(env) || "").trim();
    if (!channelId || !botToken) return false;
    if (String(body?.target || "").trim().toLowerCase() === "discord") return true;
    if (body?.mirror_discord === false) return false;
    return typeof config?.discordSamsungMirror === "function" ? config.discordSamsungMirror(env) : true;
  }

  function buildDiscordMirrorPayload(body, extra = {}) {
    return {
      channel_id: body?.channel_id,
      author_id: body?.author_id || body?.discord_user_id,
      content: String(body?.text || body?.notification_text || body?.content || "").trim(),
      attachment_url: body?.attachment_url,
      attachment_content_type: body?.attachment_content_type,
      image_base64: body?.image_base64,
      image_mime: body?.image_mime,
      ...extra,
    };
  }

  async function mirrorDiscordSafe(env, payload) {
    try {
      const res = await pushDiscordDraft(env, payload);
      return res?.body || res;
    } catch (error) {
      return { status: "error", error: error?.message || "DISCORD_MIRROR_FAILED" };
    }
  }

  /** Requires a matching bridge token; preview calls AI with a 10s timeout, and confirmed signed plans delegate to ledger. */
  return async function handleSamsungWebhook(request, env, url, cors) {
    const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token");
    const bridgeToken = config.bridgeToken(env);
    if (!bridgeToken || token !== bridgeToken) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
    }
    const secret = config.samsungSigningKey(env);
    if (typeof secret !== "string" || secret.trim().length < 32 || secret === bridgeToken) {
      return jsonResponse({ error_code: "DRAFT_SIGNING_UNAVAILABLE" }, 503, cors);
    }
    const body = await request.json();
    if (body.confirm === true) {
      const verified = await verifySamsungDraft(body.confirmation_token, body.parsed, secret);
      if (verified.error_code) return jsonResponse(verified, 400, cors);
      if (Object.keys(body).some((k) => !["confirm", "confirmation_token", "parsed"].includes(k))) {
        return jsonResponse({ error_code: "PREVIEW_MISMATCH" }, 400, cors);
      }
      const parsed = verified.parsed;
      const inserted = await LEDGER.submitBound(env, { ...parsed, confirm: true }, verified.plan);
      return jsonResponse({ status: "ok", parsed, inserted }, 200, cors);
    }
    if (String(body.target || "").trim().toLowerCase() === "discord" && body.push_telegram !== true) {
      if (!canMirrorToDiscord(env, body)) {
        return jsonResponse({ error_code: "DISCORD_NOT_CONFIGURED" }, 503, cors);
      }
      const res = await pushDiscordDraft(env, buildDiscordMirrorPayload(body, { dry_run: body.dry_run === true }));
      return jsonResponse(res?.body || res, res?.status || 200, cors);
    }
    if (body.push_telegram === true) {
      if (canMirrorToDiscord(env, body)) {
        const [result, discordMirror] = await Promise.all([
          pushTelegramImage(env, body),
          mirrorDiscordSafe(env, buildDiscordMirrorPayload(body)),
        ]);
        return jsonResponse({ ...result, discord_mirror: discordMirror }, result.error_code ? 400 : 200, cors);
      }
      const result = await pushTelegramImage(env, body);
      return jsonResponse(result, result.error_code ? 400 : 200, cors);
    }
    if ((body.image_base64 != null && typeof body.image_base64 !== "string") ||
        (body.image_url != null && typeof body.image_url !== "string")) {
      return jsonResponse({ error_code: "INVALID_IMAGE_DATA" }, 400, cors);
    }
    if (body.image_base64 && body.image_url) return jsonResponse({ error_code: "AMBIGUOUS_IMAGE_INPUT" }, 400, cors);
    if (body.image_url && !body.image_url.startsWith("data:")) {
      return jsonResponse({ error_code: "IMAGE_BASE64_REQUIRED" }, 400, cors);
    }
    const inlineImage = body.image_base64
      ? (body.image_base64.startsWith("data:") ? body.image_base64 : `data:image/jpeg;base64,${body.image_base64}`)
      : (typeof body.image_url === "string" && body.image_url.startsWith("data:") ? body.image_url : null);
    let image = null;
    if (inlineImage) {
      try {
        image = await canonicalImageData(inlineImage);
      } catch {
        return jsonResponse({ error_code: "INVALID_IMAGE_DATA" }, 400, cors);
      }
      const previous = await reads.getImageReceipt(env, image.key);
      if (previous?.state === "completed") return jsonResponse({ status: "duplicate", inserted: previous.response }, 200, cors);
      if (previous) return jsonResponse({ error_code: "IDEMPOTENCY_IN_PROGRESS" }, 409, cors);
    }
    const parsed = await parseWithMistral(env, {
      text: body.text || body.notification_text,
      imageBase64: image?.dataUri || body.image_base64,
      imageUrl: image ? null : body.image_url,
    });
    const noteHint = String(body.text || body.notification_text || "").trim();
    const contextText = [parsed?.account_name, parsed?.shop_source, parsed?.notes, parsed?.raw_text, noteHint].filter(Boolean).join(" ");
    const resolvedAcc = await resolveImageAccount(env, {
      reads,
      parsed,
      noteHint,
      type: String(parsed?.type || "expense").toLowerCase(),
      contextText,
    });
    if (resolvedAcc.accountName) {
      parsed.account_name = resolvedAcc.accountName;
    }
    if (Array.isArray(parsed?.transactions) && parsed.transactions.length > 1) {
      const discordMirror = canMirrorToDiscord(env, body)
        ? await mirrorDiscordSafe(env, buildDiscordMirrorPayload(body, { content: noteHint, parsed }))
        : null;
      return jsonResponse({
        status: "ok",
        parsed,
        ...(parsed?._vision ? { vision: parsed._vision } : {}),
        ...(discordMirror ? { discord_mirror: discordMirror } : {}),
      }, 200, cors);
    }
    if (!isSamsungDraft(parsed)) return jsonResponse({ error_code: "INVALID_PARSED_DRAFT" }, 400, cors);
    delete parsed.confirm;
    parsed.occurred_at = normalizeOccurredAt(parsed.occurred_at);
    parsed.idempotency_key = image?.key || `samsung-draft:${crypto.randomUUID()}`;
    const { preview: inserted, plan } = await LEDGER.prepareBoundSubmit(env, parsed);
    if (plan.result.type === "transfer" && (Number(parsed.cashback_share_fixed || 0) !== 0 ||
        Number(parsed.cashback_share_percent || 0) !== 0 || plan.result.final_price !== plan.result.amount)) {
      return jsonResponse({ error_code: "UNSUPPORTED_TRANSFER_ADJUSTMENT" }, 400, cors);
    }
    const signed = await signSamsungDraft(parsed, plan, secret);
    if (signed.error_code) return jsonResponse(signed, 400, cors);
    const discordMirror = canMirrorToDiscord(env, body)
      ? await mirrorDiscordSafe(env, buildDiscordMirrorPayload(body, { content: noteHint, parsed }))
      : null;
    return jsonResponse({
      status: "ok",
      parsed,
      inserted,
      ...(parsed?._vision ? { vision: parsed._vision } : {}),
      ...signed,
      ...(discordMirror ? { discord_mirror: discordMirror } : {}),
    }, 200, cors);
  };
}
