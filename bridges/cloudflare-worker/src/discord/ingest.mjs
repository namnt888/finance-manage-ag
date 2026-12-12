/**
 * Purpose: Ingest Discord #submit-txn messages and Samsung mirror pushes into interactive Discord Draft Cards.
 * Owns: POST /api/discord/ingest-message authentication, image normalization, dry-run preview and channel posting.
 * Dependencies: Injected config, finance reads, approval service, Vision parser/router, Discord client and image_txn processor.
 * Invariants: Read-only draft issuance only (never commits to Live DB); zero direct env.* reads; never logs secrets.
 */
import { jsonResponse } from "../mcp/protocol.mjs";
import { publicErrorMessage } from "../core/errors.mjs";
import { createSamsungParser } from "../samsung/parser.mjs";
import {
  createDiscordImageTxnProcessor,
  renderBatchDraftMessage,
  renderDraftMessage,
  resolveDraftSmartShareAdvice,
} from "./image_txn.mjs";

const INLINE_IMAGE_SENTINEL = "https://inline.finance-os.local/image";

function base64ToBytes(rawBase64) {
  const clean = String(rawBase64 || "").replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (!clean) throw new Error("Empty image_base64 payload");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function parseInlineImage(imageBase64, imageMime) {
  const raw = String(imageBase64 || "").trim();
  const match = raw.match(/^data:([^;]+);base64,/i);
  const mime = String(imageMime || match?.[1] || "image/jpeg").split(";")[0].trim() || "image/jpeg";
  return { mime, bytes: base64ToBytes(raw) };
}

function makeCatalogLoaders(reads) {
  return {
    async loadActiveAccounts(env) {
      if (typeof reads?.listActiveAccounts === "function") return (await reads.listActiveAccounts(env).catch(() => [])) || [];
      if (typeof reads?.getAgentCatalog === "function") return (await reads.getAgentCatalog(env).catch(() => null))?.accounts || [];
      return [];
    },
    async loadCategories(env) {
      if (typeof reads?.listCategories === "function") return (await reads.listCategories(env).catch(() => [])) || [];
      if (typeof reads?.getAgentCatalog === "function") return (await reads.getAgentCatalog(env).catch(() => null))?.categories || [];
      return [];
    },
    async loadActivePeople(env) {
      for (const method of ["listActivePeople", "listPeople", "listRecentPeople"]) {
        if (typeof reads?.[method] === "function") {
          const rows = await reads[method](env, 16).catch(() => null);
          if (Array.isArray(rows) && rows.length) return rows;
        }
      }
      if (typeof reads?.getAgentCatalog === "function") {
        const catalog = await reads.getAgentCatalog(env).catch(() => null);
        if (Array.isArray(catalog?.people) && catalog.people.length) return catalog.people;
      }
      return [];
    },
  };
}

export function createDiscordIngestHandler({
  config,
  reads,
  approvals,
  visionRouter = null,
  parseImageDraft = null,
  discordClient,
  sessions = null,
  queryPrimary = null,
  getVnDateParts = null,
  observer = null,
  fetch: fetchApi = globalThis.fetch,
} = {}) {
  const loaders = makeCatalogLoaders(reads);
  const defaultParser = typeof parseImageDraft === "function"
    ? parseImageDraft
    : (visionRouter ? createSamsungParser({ visionRouter, loadContext: (env) => reads?.getAgentCatalog?.(env) }) : null);

  async function persistPending(env, sessionKey, pending) {
    if (typeof sessions?.saveTgSession === "function") {
      const existing = typeof sessions.loadTgSession === "function"
        ? await sessions.loadTgSession(env, sessionKey).catch(() => ({ history: [] }))
        : { history: [] };
      await sessions.saveTgSession(env, sessionKey, existing?.history || [], pending);
    }
  }

  async function ingestMessage(env, body = {}) {
    const dryRun = body?.dry_run === true;
    const channelId = String(body?.channel_id || config?.discordChannelTxnId?.(env) || "").trim();
    const messageId = String(body?.message_id || "").trim();
    const authorId = String(body?.author_id || "anon").trim() || "anon";
    const content = String(body?.content || "").trim();
    const attachmentUrl = String(body?.attachment_url || "").trim();
    const attachmentContentType = String(body?.attachment_content_type || "").trim();
    const hasInlineBase64 = typeof body?.image_base64 === "string" && body.image_base64.trim().length > 0;
    const preParsed = body?.parsed && typeof body.parsed === "object" ? body.parsed : null;
    const messageReference = messageId ? { message_id: messageId } : undefined;

    if (!dryRun && !channelId) {
      return { status: 400, body: { error_code: "DISCORD_CHANNEL_REQUIRED", error: "channel_id or DISCORD_CHANNEL_TXN_ID is required" } };
    }
    if (!attachmentUrl && !hasInlineBase64 && !preParsed) {
      if (dryRun) {
        return {
          status: 200,
          body: { status: "dry_run", dry_run: true, channel_id: channelId || null, message_reference: messageReference || null, payload: { embeds: [], components: [] } },
        };
      }
      return { status: 400, body: { error_code: "IMAGE_REQUIRED", error: "attachment_url or image_base64 is required" } };
    }
    if (attachmentUrl && !/^https:\/\//i.test(attachmentUrl)) {
      return { status: 400, body: { error_code: "INVALID_ATTACHMENT_URL", error: "attachment_url must start with https://" } };
    }

    const activeParser = preParsed ? (async () => preParsed) : defaultParser;
    if (typeof activeParser !== "function") {
      return { status: 503, body: { error_code: "VISION_UNAVAILABLE", error: "Vision parser is not configured" } };
    }

    let attachment;
    let effectiveFetch = fetchApi;
    if (attachmentUrl) {
      attachment = { url: attachmentUrl, content_type: attachmentContentType || undefined };
    } else {
      let inlineData;
      try {
        inlineData = hasInlineBase64
          ? parseInlineImage(body.image_base64, body.image_mime)
          : { mime: "image/jpeg", bytes: new Uint8Array([0]) };
      } catch {
        return { status: 400, body: { error_code: "INVALID_IMAGE_DATA", error: "Invalid image_base64 payload" } };
      }
      attachment = { url: INLINE_IMAGE_SENTINEL, content_type: inlineData.mime };
      effectiveFetch = async (url, init) => {
        if (url === INLINE_IMAGE_SENTINEL) {
          return new Response(inlineData.bytes, { status: 200, headers: { "content-type": inlineData.mime } });
        }
        return fetchApi(url, init);
      };
    }

    const sessionKey = `discord:${channelId || "dm"}:${authorId}`;
    const interaction = { channel_id: channelId || "dm", user: { id: authorId }, member: { user: { id: authorId } } };
    const cleanImageUrl = (raw) => (raw === INLINE_IMAGE_SENTINEL ? "" : String(raw || ""));

    async function issueDraftPayload(reqEnv, _interaction, draft, opts = {}) {
      const { vision = null, warning = null, imageUrl = "", userPrompt = "", awaitingAccountChoice = false, accounts = null, categories = null, people = null } = opts;
      const safeImageUrl = cleanImageUrl(imageUrl);
      const [activeAccounts, categoryList, peopleList] = await Promise.all([
        accounts !== null ? Promise.resolve(accounts) : loaders.loadActiveAccounts(reqEnv),
        categories !== null ? Promise.resolve(categories) : loaders.loadCategories(reqEnv),
        people !== null ? Promise.resolve(people) : loaders.loadActivePeople(reqEnv),
      ]);
      const smartShareAdvice = await resolveDraftSmartShareAdvice(reqEnv, { reads, queryPrimary, accounts: activeAccounts, draft });
      const pending = dryRun
        ? { id: "dry-run", draft, awaitingAccountChoice, vision, imageUrl: safeImageUrl, userPrompt, smartShareAdvice }
        : await approvals.issue(reqEnv, sessionKey, {
          type: "submit_draft",
          draft,
          ...(awaitingAccountChoice ? { awaitingAccountChoice: true } : {}),
          ...(vision ? { vision } : {}),
          ...(safeImageUrl ? { imageUrl: safeImageUrl } : {}),
          ...(userPrompt ? { userPrompt } : {}),
          ...(smartShareAdvice ? { smartShareAdvice } : {}),
        });
      if (!dryRun) await persistPending(reqEnv, sessionKey, pending);
      return renderDraftMessage({ pending, draft, vision, warning, imageUrl: safeImageUrl, userPrompt, accounts: activeAccounts, categories: categoryList, people: peopleList, smartShareAdvice });
    }

    async function issueBatchDraftPayload(reqEnv, _interaction, items, opts = {}) {
      const { vision = null, warning = null, imageUrl = "", userPrompt = "", awaitingAccountChoice = false, accounts = null, categories = null, people = null } = opts;
      const safeImageUrl = cleanImageUrl(imageUrl);
      const [activeAccounts, categoryList, peopleList] = await Promise.all([
        accounts !== null ? Promise.resolve(accounts) : loaders.loadActiveAccounts(reqEnv),
        categories !== null ? Promise.resolve(categories) : loaders.loadCategories(reqEnv),
        people !== null ? Promise.resolve(people) : loaders.loadActivePeople(reqEnv),
      ]);
      const smartShareAdvice = await resolveDraftSmartShareAdvice(reqEnv, { reads, queryPrimary, accounts: activeAccounts, items });
      const pending = dryRun
        ? { id: "dry-run", args: { transactions: items }, awaitingAccountChoice, vision, imageUrl: safeImageUrl, userPrompt, smartShareAdvice }
        : await approvals.issue(reqEnv, sessionKey, {
          type: "submit_batch",
          args: { transactions: items },
          ...(awaitingAccountChoice ? { awaitingAccountChoice: true } : {}),
          ...(vision ? { vision } : {}),
          ...(safeImageUrl ? { imageUrl: safeImageUrl } : {}),
          ...(userPrompt ? { userPrompt } : {}),
          ...(smartShareAdvice ? { smartShareAdvice } : {}),
        });
      if (!dryRun) await persistPending(reqEnv, sessionKey, pending);
      return renderBatchDraftMessage({ pending, items, vision, warning, imageUrl: safeImageUrl, userPrompt, accounts: activeAccounts, categories: categoryList, people: peopleList, smartShareAdvice });
    }

    const processImageTxn = createDiscordImageTxnProcessor({
      reads,
      parseImageDraft: activeParser,
      fetchApi: effectiveFetch,
      getVnDateParts,
      ...loaders,
      issueDraftPayload,
      issueBatchDraftPayload,
    });

    const draftPayload = await processImageTxn(env, interaction, content ? { prompt: content } : {}, attachment);
    const channelPayload = {
      embeds: draftPayload.embeds || [],
      components: draftPayload.components || [],
      ...(messageReference ? { message_reference: messageReference } : {}),
    };

    if (dryRun) {
      return {
        status: 200,
        body: { status: "dry_run", dry_run: true, channel_id: channelId || null, message_reference: messageReference || null, payload: channelPayload },
      };
    }

    const sent = await discordClient.sendChannelMessage(env, channelId, channelPayload);
    return {
      status: 200,
      body: { status: "posted", channel_id: channelId, message_id: sent?.id || null, message_reference: messageReference || null, payload: channelPayload },
    };
  }

  async function handleDiscordIngest(request, env, url, cors = {}) {
    const startedAt = performance.now();
    const token = request.headers.get("X-Bridge-Token") || url?.searchParams?.get("token");
    const bridgeToken = config?.bridgeToken?.(env);
    if (!bridgeToken || token !== bridgeToken) {
      return jsonResponse({ error: "Unauthorized" }, 401, cors);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error_code: "INVALID_JSON", error: "Invalid JSON body" }, 400, cors);
    }

    try {
      const result = await ingestMessage(env, body);
      return jsonResponse(result.body, result.status, cors);
    } catch (error) {
      observer?.failure?.({ route: "discord", operation: "discord_ingest_message", phase: "ingest", error, startedAt });
      const secrets = typeof config?.sensitiveValues === "function" ? config.sensitiveValues(env) : [];
      return jsonResponse({ error_code: "DISCORD_INGEST_FAILED", error: publicErrorMessage(error, secrets) }, 500, cors);
    }
  }

  handleDiscordIngest.ingestMessage = ingestMessage;
  return handleDiscordIngest;
}
