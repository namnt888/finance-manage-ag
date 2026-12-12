/**
 * Purpose: Handle Discord Interactions HTTP endpoint (POST /discord/interactions).
 * Owns: Ed25519 signature gate, PING ack, slash command routing (/balance, /debts, /autopay, /txn) and button approvals.
 * Dependencies: Injected config, finance reads, approval service, Auto-Pay facade, session store and Discord client builders.
 * Invariants: Every request must pass Ed25519 verification; slash commands never mutate Live DB directly without button approval.
 */
import { verifyDiscordRequest } from "./verify.mjs";
import {
  DISCORD_COLORS,
  buildAutopayEmbed,
  buildBalanceEmbed,
  buildDebtsEmbed,
  buildDraftComponents,
  buildEmbed,
  buildTxnDraftEmbed,
  buildTxnReceiptEmbed,
  fmtVnd,
} from "./client.mjs";
import { resolveTelegramBalanceIntent } from "../telegram_balance.mjs";
import { publicErrorMessage } from "../core/errors.mjs";
import { foldVietnameseText } from "../core/text.mjs";
import { extractStkCandidates, resolveCategoryName, resolveImageAccount } from "../samsung/account_resolver.mjs";

export { extractStkCandidates, resolveCategoryName };

export const DISCORD_INTERACTION_TYPE = Object.freeze({
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
});

export const DISCORD_RESPONSE_TYPE = Object.freeze({
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
});

export const DISCORD_MESSAGE_FLAGS = Object.freeze({
  EPHEMERAL: 64,
});

const COMPONENT_APPROVAL_TYPES = Object.freeze({
  discord_draft: "submit_draft",
  discord_batch: "submit_batch",
  discord_del: "delete_txn",
  discord_upd: "update_txn",
});

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function optionsToMap(options = []) {
  const map = {};
  if (!Array.isArray(options)) return map;
  for (const opt of options) {
    if (opt && typeof opt.name === "string") {
      map[opt.name] = opt.value;
    }
  }
  return map;
}

function resolveSessionKey(interaction) {
  const channelId = interaction?.channel_id || interaction?.guild_id || "dm";
  const userId = interaction?.member?.user?.id || interaction?.user?.id || "anon";
  return `discord:${channelId}:${userId}`;
}

function ephemeralMessage(text, color = DISCORD_COLORS.warning) {
  return jsonResponse({
    type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
    data: {
      flags: DISCORD_MESSAGE_FLAGS.EPHEMERAL,
      embeds: [buildEmbed({ description: text, color })],
    },
  });
}

const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function isAccountNotFoundError(error) {
  const msg = String(error?.code || error?.message || error || "");
  return /ACCOUNT_NOT_FOUND|Account not found/i.test(msg);
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function isImageAttachment(attachment) {
  if (!attachment || typeof attachment.url !== "string" || !/^https:\/\//i.test(attachment.url)) {
    return false;
  }
  const contentType = String(attachment.content_type || "").toLowerCase();
  if (contentType.startsWith("image/")) return true;
  const target = String(attachment.filename || attachment.url || "");
  return /\.(png|jpe?g|webp|gif|heic)(\?|$)/i.test(target);
}

export function createDiscordInteractions({
  config,
  reads,
  approvals,
  autopay,
  sessions,
  getVnDateParts,
  observer,
  parseImageDraft = null,
  discordClient = null,
  fetch: fetchApi = globalThis.fetch,
  verifyRequest = verifyDiscordRequest,
} = {}) {
  async function handleBalanceCommand(env, options, startedMs) {
    const query = String(options.account || "").trim();
    const accounts = await reads.listActiveAccounts(env);
    let matchedNames = [];
    if (!query || /^(all|tất cả|tat ca)$/i.test(query)) {
      matchedNames = accounts.map((acc) => acc.name);
    } else {
      const intent = resolveTelegramBalanceIntent(`số dư ${query}`, accounts);
      if (intent?.matchedAccounts?.length) {
        matchedNames = intent.matchedAccounts.map((acc) => acc.name);
      } else {
        const lower = query.toLowerCase();
        matchedNames = accounts
          .filter((acc) => String(acc.name || "").toLowerCase().includes(lower))
          .map((acc) => acc.name);
      }
    }
    const rows = matchedNames.length ? await reads.getBalances(env, matchedNames) : [];
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data: {
        embeds: [buildBalanceEmbed(rows, { query, elapsedMs: Date.now() - startedMs })],
      },
    });
  }

  async function handleDebtsCommand(env, options, startedMs) {
    const person = String(options.person || "").trim();
    const rows = await reads.getOpenDebts(env, person);
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data: {
        embeds: [buildDebtsEmbed(rows, { person, elapsedMs: Date.now() - startedMs })],
      },
    });
  }

  async function handleAutopayCommand(env, options, startedMs) {
    const cycleMonth = String(options.cycle || "").trim() || null;
    const clusterFilter = String(options.cluster || "").trim();
    const exportBank = String(options.bank || "").trim().toUpperCase() || null;
    const fromDueDate = typeof getVnDateParts === "function" ? getVnDateParts().isoDate : undefined;

    let overviewText = "";
    if (typeof autopay?.formatAutopayOverviewCard === "function") {
      const card = await autopay.formatAutopayOverviewCard(env, cycleMonth, {
        clusterFilter,
        exportBank,
        fromDueDate,
      });
      overviewText = card?.text || "Chưa có kỳ Auto-Pay phù hợp.";
    } else if (typeof autopay?.handlers?.get_card_autopay_cycles === "function") {
      const res = await autopay.handlers.get_card_autopay_cycles(env, {
        cycle_month: cycleMonth || undefined,
        cluster_filter: clusterFilter || undefined,
        from_due_date: fromDueDate,
      });
      overviewText = JSON.stringify(res?.cycles || res, null, 2);
    } else {
      overviewText = "Auto-Pay service chưa được kết nối.";
    }

    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data: {
        embeds: [buildAutopayEmbed(overviewText, { cycleMonth: cycleMonth || "", elapsedMs: Date.now() - startedMs })],
      },
    });
  }

  async function loadActiveAccounts(env) {
    if (typeof reads?.listActiveAccounts === "function") {
      return (await reads.listActiveAccounts(env).catch(() => [])) || [];
    }
    if (typeof reads?.getAgentCatalog === "function") {
      const catalog = await reads.getAgentCatalog(env).catch(() => null);
      return catalog?.accounts || [];
    }
    return [];
  }

  async function loadCategories(env) {
    if (typeof reads?.listCategories === "function") {
      return (await reads.listCategories(env).catch(() => [])) || [];
    }
    if (typeof reads?.getAgentCatalog === "function") {
      const catalog = await reads.getAgentCatalog(env).catch(() => null);
      return catalog?.categories || [];
    }
    return [];
  }

  function renderDraftMessage({ pending, draft, vision = null, warning = null, accounts = [], categories = [] }) {
    const effectiveDraft = pending?.draft || draft || {};
    const tx = pending?.reviewed?.transaction || effectiveDraft;
    return {
      embeds: [buildTxnDraftEmbed({ draft: effectiveDraft, preview: pending?.reviewed, approvalId: pending?.id || "", vision, warning })],
      components: pending?.id
        ? buildDraftComponents(pending.id, {
          prefix: "discord_draft",
          accounts,
          categories,
          selectedAccountName: tx.account_name || effectiveDraft.account_name || "",
          selectedCategoryName: tx.category_name || effectiveDraft.category_name || "",
          type: tx.type || effectiveDraft.type || "expense",
        })
        : [],
    };
  }

  async function issueDraftPayload(env, interaction, draft, { vision = null, warning = null, accounts = null, categories = null } = {}) {
    const sessionKey = resolveSessionKey(interaction);
    const [pending, activeAccounts, categoryList] = await Promise.all([
      approvals.issue(env, sessionKey, {
        type: "submit_draft",
        draft,
        ...(vision ? { vision } : {}),
      }),
      accounts !== null ? Promise.resolve(accounts) : loadActiveAccounts(env),
      categories !== null ? Promise.resolve(categories) : loadCategories(env),
    ]);
    if (typeof sessions?.saveTgSession === "function") {
      const existing = typeof sessions.loadTgSession === "function"
        ? await sessions.loadTgSession(env, sessionKey)
        : { history: [] };
      await sessions.saveTgSession(env, sessionKey, existing?.history || [], pending);
    }

    return renderDraftMessage({
      pending,
      draft,
      vision,
      warning,
      accounts: activeAccounts,
      categories: categoryList,
    });
  }

  async function processImageAttachmentTxn(env, interaction, options, attachment) {
    if (attachment.size && Number(attachment.size) > MAX_IMAGE_ATTACHMENT_BYTES) {
      return {
        embeds: [buildEmbed({ title: "⚠️ Ảnh quá lớn", description: "Vui lòng gửi ảnh dưới 10 MB.", color: DISCORD_COLORS.warning })],
      };
    }

    const res = await fetchApi(attachment.url);
    if (!res.ok) {
      throw new Error(`Không tải được ảnh đính kèm (HTTP ${res.status})`);
    }
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_ATTACHMENT_BYTES) {
      return {
        embeds: [buildEmbed({ title: "⚠️ Ảnh quá lớn", description: "Vui lòng gửi ảnh dưới 10 MB.", color: DISCORD_COLORS.warning })],
      };
    }
    const mimeType = String(attachment.content_type || res.headers?.get?.("content-type") || "image/jpeg").split(";")[0].trim() || "image/jpeg";
    const dataUri = `data:${mimeType};base64,${bytesToBase64(new Uint8Array(buffer))}`;

    const noteHint = String(options.note || "").trim();
    const visionStartedMs = Date.now();
    const parsed = await parseImageDraft(env, { text: noteHint || undefined, imageBase64: dataUri });
    const visionElapsedMs = Date.now() - visionStartedMs;
    const visionMeta = {
      provider: parsed?._vision?.provider || parsed?.vision_provider || null,
      model: parsed?._vision?.model || null,
      latencyMs: Number.isFinite(Number(parsed?._vision?.latencyMs)) ? Number(parsed._vision.latencyMs) : visionElapsedMs,
    };

    if (String(parsed?.kind || "").toLowerCase() === "balance_snapshot") {
      const fields = [];
      if (parsed.account_name) fields.push({ name: "Tài khoản", value: `**${parsed.account_name}**`, inline: true });
      if (parsed.balance_after != null) fields.push({ name: "Số dư trong ảnh", value: `**${fmtVnd(parsed.balance_after)}**`, inline: true });
      if (parsed.notes) fields.push({ name: "Ghi chú", value: String(parsed.notes), inline: false });
      const snapFooter = visionMeta.provider
        ? `${visionMeta.provider} · ${(visionMeta.latencyMs / 1000).toFixed(1)}s`
        : `vision · ${(visionMeta.latencyMs / 1000).toFixed(1)}s`;
      return {
        embeds: [
          buildEmbed({
            title: "📸 Ảnh chụp số dư (chỉ đọc)",
            description: "Hệ thống nhận diện đây là ảnh chụp số dư, không tạo giao dịch ghi sổ.",
            color: DISCORD_COLORS.info,
            fields,
            footer: snapFooter,
            timestamp: true,
          }),
        ],
      };
    }

    const overrideAmount = options.amount != null ? Number(options.amount) : NaN;
    const rawAmount = Number.isFinite(overrideAmount) && overrideAmount > 0 ? overrideAmount : Number(parsed?.amount);
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount) : 0;
    const notes = String(options.note || parsed?.notes || parsed?.shop_source || "Giao dịch từ ảnh bill").trim();
    const contextText = [parsed?.account_name, parsed?.shop_source, parsed?.notes, parsed?.raw_text, noteHint].filter(Boolean).join(" ");
    const foldedContext = foldVietnameseText(contextText);
    const inferredType = options.type
      || parsed?.type
      || (/(tra lai|lai ngay|nhan tien|hoan tien)/.test(foldedContext) ? "income" : "expense");
    const type = String(inferredType || "expense").trim().toLowerCase();
    const normalizedType = ["expense", "income", "transfer"].includes(type) ? type : "expense";
    const rawCategoryName = String(
      options.category
      || parsed?.category_name
      || (normalizedType === "income" && /(tra lai|lai ngay|ekash|sinh loi)/.test(foldedContext) ? "Interest & Yield" : ""),
    ).trim();
    const targetAccountName = String(options.target_account || parsed?.target_account_name || "").trim() || undefined;
    const personName = String(options.person || parsed?.person_name || "").trim() || undefined;

    const [resolvedAcc, categories] = await Promise.all([
      resolveImageAccount(env, {
        reads,
        parsed,
        explicitAccount: options.account,
        noteHint,
        type: normalizedType,
        contextText,
      }),
      loadCategories(env),
    ]);
    const accountName = resolvedAcc.accountName;
    const categoryName = resolveCategoryName(rawCategoryName, normalizedType, categories, contextText) || undefined;

    if (!amount) {
      return {
        embeds: [
          buildEmbed({
            title: "⚠️ Chưa đủ thông tin từ ảnh",
            description: "AI Vision chưa bóc tách được `amount`. Bạn có thể chạy lại `/txn` kèm ảnh và bổ sung `amount`.",
            color: DISCORD_COLORS.warning,
            fields: [
              { name: "Số tiền đọc được", value: "(chưa rõ)", inline: true },
              { name: "Tài khoản đọc được", value: accountName || parsed?.account_name || "(chưa rõ)", inline: true },
              { name: "Ghi chú", value: notes || "-", inline: false },
            ],
            footer: visionMeta.provider
              ? `${visionMeta.provider} · ${(visionMeta.latencyMs / 1000).toFixed(1)}s`
              : `vision · ${(visionMeta.latencyMs / 1000).toFixed(1)}s`,
            timestamp: true,
          }),
        ],
      };
    }

    const draft = {
      type: normalizedType,
      amount,
      account_name: accountName,
      notes,
      ...(categoryName ? { category_name: categoryName } : {}),
      ...(targetAccountName ? { target_account_name: targetAccountName } : {}),
      ...(personName ? { person_name: personName } : {}),
      ...(parsed?.occurred_at ? { occurred_at: parsed.occurred_at } : {}),
      ...(parsed?.shop_source ? { shop_source: parsed.shop_source } : {}),
      ...(parsed?.subtype ? { subtype: parsed.subtype } : {}),
    };

    if (!accountName) {
      const rawHint = parsed?.account_name ? ` (Vision đọc: \`${parsed.account_name}\`)` : "";
      const stkHint = resolvedAcc.stkCandidates.length ? ` • STK: \`${resolvedAcc.stkCandidates.join(", ")}\`` : "";
      return {
        embeds: [
          buildTxnDraftEmbed({
            draft: { ...draft, account_name: "(chưa khớp Live DB)" },
            vision: visionMeta,
            warning: `Chưa xác định được tài khoản trong Live DB${rawHint}${stkHint}. Hãy chạy lại \`/txn\` kèm ảnh và truyền \`account:<tên tài khoản>\`.`,
          }),
        ],
      };
    }

    try {
      return await issueDraftPayload(env, interaction, draft, { vision: visionMeta, categories });
    } catch (error) {
      if (isAccountNotFoundError(error)) {
        return {
          embeds: [
            buildTxnDraftEmbed({
              draft,
              vision: visionMeta,
              warning: `Tài khoản \`${accountName}\` không khớp Live DB. Hãy chạy lại \`/txn\` kèm ảnh và truyền \`account:<tên tài khoản>\`.`,
            }),
          ],
        };
      }
      throw error;
    }
  }

  async function handleTxnCommand(env, interaction, options, ctx) {
    if (options.image) {
      const attachmentId = String(options.image).trim();
      const attachment = interaction?.data?.resolved?.attachments?.[attachmentId];
      if (!isImageAttachment(attachment)) {
        return ephemeralMessage("Tệp đính kèm không phải ảnh hợp lệ (PNG/JPG/WEBP).");
      }
      if (typeof parseImageDraft !== "function") {
        return ephemeralMessage("Dịch vụ đọc ảnh AI Vision chưa được kết nối.");
      }

      const canDefer = Boolean(
        ctx?.waitUntil
        && typeof discordClient?.editInteractionResponse === "function"
        && interaction?.application_id
        && interaction?.token,
      );
      if (canDefer) {
        const secrets = typeof config?.sensitiveValues === "function" ? config.sensitiveValues(env) : [];
        const task = processImageAttachmentTxn(env, interaction, options, attachment)
          .then((payload) => discordClient.editInteractionResponse(env, interaction.application_id, interaction.token, payload))
          .catch((error) => {
            observer?.failure?.({
              route: "discord",
              operation: "discord_txn_image",
              phase: "deferred",
              error,
              startedAt: performance.now(),
            });
            return discordClient.editInteractionResponse(env, interaction.application_id, interaction.token, {
              embeds: [
                buildEmbed({
                  title: "⚠️ Không đọc được ảnh bill",
                  description: publicErrorMessage(error, secrets),
                  color: DISCORD_COLORS.danger,
                  timestamp: true,
                }),
              ],
            });
          });
        ctx.waitUntil(task);
        return jsonResponse({ type: DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
      }

      const data = await processImageAttachmentTxn(env, interaction, options, attachment);
      return jsonResponse({
        type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
        data,
      });
    }

    const amount = Number(options.amount);
    const accountName = String(options.account || "").trim();
    const notes = String(options.note || "").trim();
    const type = String(options.type || "expense").trim().toLowerCase();
    const rawCategoryName = String(options.category || "").trim();
    const targetAccountName = String(options.target_account || "").trim() || undefined;
    const personName = String(options.person || "").trim() || undefined;

    if (!Number.isFinite(amount) || amount <= 0 || !accountName || !notes) {
      return ephemeralMessage("Thiếu thông tin hợp lệ: cần `amount > 0`, `account`, `note` hoặc đính kèm `image` bill.");
    }
    if (type === "transfer" && !targetAccountName) {
      return ephemeralMessage("Giao dịch `transfer` cần thêm tùy chọn `target_account`.");
    }

    const categories = await loadCategories(env);
    const categoryName = rawCategoryName
      ? (resolveCategoryName(rawCategoryName, type, categories, notes) || rawCategoryName)
      : undefined;

    const draft = {
      type,
      amount: Math.round(amount),
      account_name: accountName,
      notes,
      ...(categoryName ? { category_name: categoryName } : {}),
      ...(targetAccountName ? { target_account_name: targetAccountName } : {}),
      ...(personName ? { person_name: personName } : {}),
    };

    const data = await issueDraftPayload(env, interaction, draft, { categories });
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data,
    });
  }

  async function handleComponentInteraction(env, interaction) {
    const customId = String(interaction?.data?.custom_id || "");

    const selectMatch = customId.match(/^([a-z_]+)_(acc|cat):([A-Za-z0-9-]+)$/);
    if (selectMatch) {
      const [, prefix, field, approvalId] = selectMatch;
      const approvalType = COMPONENT_APPROVAL_TYPES[prefix];
      if (approvalType !== "submit_draft") {
        return ephemeralMessage("Menu chọn không được hỗ trợ cho loại thao tác này.");
      }
      const selectedValue = String(interaction?.data?.values?.[0] || "").trim();
      if (!selectedValue) {
        return ephemeralMessage("Chưa có giá trị được chọn.");
      }

      const sessionKey = resolveSessionKey(interaction);
      const pending = await approvals.inspect(env, sessionKey, approvalId, approvalType);
      const [activeAccounts, categories] = await Promise.all([
        loadActiveAccounts(env),
        loadCategories(env),
      ]);

      const { idempotency_key: _oldKey, ...baseDraft } = pending.draft || {};
      const updatedDraft = { ...baseDraft };
      if (field === "acc") {
        updatedDraft.account_name = selectedValue;
      } else {
        updatedDraft.category_name = resolveCategoryName(selectedValue, updatedDraft.type || "expense", categories) || selectedValue;
      }

      const nextPending = await approvals.issue(env, sessionKey, {
        type: "submit_draft",
        draft: updatedDraft,
        ...(pending.vision ? { vision: pending.vision } : {}),
      });
      await approvals.replace(env, sessionKey, pending, nextPending);

      return jsonResponse({
        type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
        data: renderDraftMessage({
          pending: nextPending,
          draft: updatedDraft,
          vision: nextPending.vision || pending.vision || null,
          accounts: activeAccounts,
          categories,
        }),
      });
    }

    const match = customId.match(/^([a-z_]+)_(ok|cancel):([A-Za-z0-9-]+)$/);
    if (!match) {
      return ephemeralMessage("Nút bấm không hợp lệ hoặc không được hỗ trợ.");
    }
    const [, prefix, decision, approvalId] = match;
    const approvalType = COMPONENT_APPROVAL_TYPES[prefix];
    if (!approvalType) {
      return ephemeralMessage("Loại xác nhận không được hỗ trợ.");
    }

    const sessionKey = resolveSessionKey(interaction);
    const pending = await approvals.inspect(env, sessionKey, approvalId, approvalType);

    if (decision === "cancel") {
      await approvals.replace(env, sessionKey, pending);
      return jsonResponse({
        type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
        data: {
          embeds: [
            buildEmbed({
              title: "❎ Đã huỷ thao tác",
              description: "Live DB không thay đổi.",
              color: DISCORD_COLORS.neutral,
              timestamp: true,
            }),
          ],
          components: [],
        },
      });
    }

    const result = await approvals.confirm(env, sessionKey, pending);
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
      data: {
        embeds: [buildTxnReceiptEmbed(result)],
        components: [],
      },
    });
  }

  return async function handleDiscordInteraction(request, env, ctx) {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method Not Allowed" }, 405);
    }

    const publicKey = typeof config?.discordPublicKey === "function" ? config.discordPublicKey(env) : "";
    if (!publicKey) {
      return jsonResponse({ error: "DISCORD_PUBLIC_KEY is not configured" }, 503);
    }

    const { valid, rawBody } = await verifyRequest(request, publicKey);
    if (!valid) {
      return new Response("invalid request signature", { status: 401 });
    }

    let interaction;
    try {
      interaction = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "Invalid JSON payload" }, 400);
    }

    if (interaction?.type === DISCORD_INTERACTION_TYPE.PING) {
      return jsonResponse({ type: DISCORD_RESPONSE_TYPE.PONG });
    }

    const startedMs = Date.now();
    const startedPerf = performance.now();
    try {
      if (interaction?.type === DISCORD_INTERACTION_TYPE.APPLICATION_COMMAND) {
        const commandName = String(interaction?.data?.name || "").toLowerCase();
        const options = optionsToMap(interaction?.data?.options);
        if (commandName === "balance") return await handleBalanceCommand(env, options, startedMs);
        if (commandName === "debts") return await handleDebtsCommand(env, options, startedMs);
        if (commandName === "autopay") return await handleAutopayCommand(env, options, startedMs);
        if (commandName === "txn") return await handleTxnCommand(env, interaction, options, ctx);
        return ephemeralMessage(`Lệnh \`/${commandName}\` chưa được hỗ trợ.`);
      }

      if (interaction?.type === DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT) {
        return await handleComponentInteraction(env, interaction);
      }

      return ephemeralMessage("Loại tương tác Discord chưa được hỗ trợ.");
    } catch (error) {
      observer?.failure?.({
        route: "discord",
        operation: "discord_interaction",
        phase: "handler",
        error,
        startedAt: startedPerf,
      });
      const secrets = typeof config?.sensitiveValues === "function" ? config.sensitiveValues(env) : [];
      return ephemeralMessage(`⚠️ ${publicErrorMessage(error, secrets)}`, DISCORD_COLORS.danger);
    }
  };
}
