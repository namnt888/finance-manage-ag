/**
 * Purpose: Handle Discord Interactions HTTP endpoint (POST /discord/interactions).
 * Owns: Ed25519 signature gate, PING ack, slash command routing (/balance, /debts, /autopay, /txn) and button/select approvals.
 * Dependencies: Injected config, finance reads, approval service, Auto-Pay facade, session store, Discord client and image_txn processor.
 * Invariants: Every request must pass Ed25519 verification; slash commands never mutate Live DB directly without button approval.
 */
import { verifyDiscordRequest } from "./verify.mjs";
import {
  DISCORD_COLORS,
  buildBatchReceiptEmbed,
  buildDraftEditModal,
  buildEmbed,
  buildTxnReceiptEmbed,
  buildUndoButton,
  fmtVnd,
} from "./client.mjs";
import { createDiscordReadCommands } from "./read_commands.mjs";
import {
  applyModalPatch,
  extractModalValues,
  formatPersonCbPrefill,
  fuzzyMatchAccount,
  parsePersonCbInput,
} from "./modal.mjs";
import {
  applySmartShareToPending,
  collectTxnPromptText,
  createDiscordImageTxnProcessor,
  renderBatchDraftMessage,
  renderDraftMessage,
  resolveDraftSmartShareAdvice,
  resolveRecentTxnContext,
} from "./image_txn.mjs";
import { handleDiscordAsk } from "./ask.mjs";
import { handleDiscordButler } from "./butler.mjs";
import { publicErrorMessage } from "../core/errors.mjs";
import {
  extractStkCandidates,
  isEcommerceShop,
  parsePromptHints,
  resolveCategoryName,
  resolvePersonName,
  resolveShopSource,
  stripPromptDirectives,
} from "../samsung/account_resolver.mjs";

export {
  collectTxnPromptText,
  extractStkCandidates,
  isEcommerceShop,
  parsePromptHints,
  resolveCategoryName,
  resolvePersonName,
  resolveShopSource,
  stripPromptDirectives,
};

export const DISCORD_INTERACTION_TYPE = Object.freeze({
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
  MODAL_SUBMIT: 5,
});

export const DISCORD_RESPONSE_TYPE = Object.freeze({
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
  MODAL: 9,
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
  for (const opt of Array.isArray(options) ? options : []) {
    if (!opt || typeof opt.name !== "string") continue;
    const key = opt.name.trim().toLowerCase();
    if (Array.isArray(opt.options) && opt.options.length) Object.assign(map, optionsToMap(opt.options));
    else if (key) map[key] = opt.value;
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

export function createDiscordInteractions({
  config,
  reads,
  approvals,
  autopay,
  sessions,
  ledger = null,
  getVnDateParts,
  observer,
  parseImageDraft = null,
  discordClient = null,
  queryPrimary = null,
  visionRouter = null,
  fetch: fetchApi = globalThis.fetch,
  verifyRequest = verifyDiscordRequest,
} = {}) {
  const {
    handleBalanceCommand,
    handleDebtsCommand,
    handleAutopayCommand,
    loadActiveAccounts,
    loadCategories,
    loadActivePeople,
  } = createDiscordReadCommands({
    reads,
    autopay,
    getVnDateParts,
    jsonResponse,
    responseTypes: DISCORD_RESPONSE_TYPE,
  });

  function canDeferInteraction(interaction, ctx) {
    return Boolean(
      ctx?.waitUntil
      && typeof discordClient?.editInteractionResponse === "function"
      && interaction?.application_id
      && interaction?.token,
    );
  }

  async function deferOrUpdateMessage(env, interaction, ctx, operation, workFn) {
    if (canDeferInteraction(interaction, ctx)) {
      const secrets = typeof config?.sensitiveValues === "function" ? config.sensitiveValues(env) : [];
      const task = Promise.resolve()
        .then(() => workFn({ deferred: true }))
        .then((payload) => {
          if (payload) {
            return discordClient.editInteractionResponse(env, interaction.application_id, interaction.token, payload);
          }
        })
        .catch((error) => {
          observer?.failure?.({
            route: "discord",
            operation,
            phase: "deferred",
            error,
            startedAt: performance.now(),
          });
          return discordClient.editInteractionResponse(env, interaction.application_id, interaction.token, {
            embeds: [
              buildEmbed({
                title: "⚠️ Thao tác thất bại",
                description: publicErrorMessage(error, secrets),
                color: DISCORD_COLORS.danger,
                timestamp: true,
              }),
            ],
            components: [],
          }).catch(() => {});
        });
      ctx.waitUntil(task);
      return jsonResponse({ type: DISCORD_RESPONSE_TYPE.DEFERRED_UPDATE_MESSAGE });
    }

    const data = await workFn({ deferred: false });
    if (data instanceof Response) return data;
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
      data,
    });
  }

  async function persistPending(env, sessionKey, pending) {
    if (typeof sessions?.saveTgSession === "function") {
      const existing = typeof sessions.loadTgSession === "function"
        ? await sessions.loadTgSession(env, sessionKey)
        : { history: [] };
      await sessions.saveTgSession(env, sessionKey, existing?.history || [], pending);
    }
  }

  async function reissueDraftMessage(env, sessionKey, pending, approvalType, { items, draft, awaitingAccount, accounts, categories, people, warning = null, smartShareApplied = false }) {
    const isBatch = approvalType === "submit_batch";
    const smartShareAdvice = await resolveDraftSmartShareAdvice(env, { reads, queryPrimary, accounts, ...(isBatch ? { items } : { draft }) });
    const meta = {
      ...(awaitingAccount ? { awaitingAccountChoice: true } : {}),
      ...(pending.vision ? { vision: pending.vision } : {}),
      ...(pending.imageUrl ? { imageUrl: pending.imageUrl } : {}),
      ...(pending.userPrompt ? { userPrompt: pending.userPrompt } : {}),
      ...(smartShareAdvice ? { smartShareAdvice } : {}),
      ...(smartShareApplied ? { smartShareApplied: true } : {}),
    };
    const nextPending = await approvals.issue(env, sessionKey, isBatch
      ? { type: "submit_batch", args: { transactions: items }, ...meta }
      : { type: "submit_draft", draft, ...meta });
    await approvals.replace(env, sessionKey, pending, nextPending);
    const renderOpts = {
      pending: nextPending, vision: nextPending.vision || pending.vision || null, warning,
      imageUrl: nextPending.imageUrl || pending.imageUrl || "", userPrompt: nextPending.userPrompt || pending.userPrompt || "",
      accounts, categories, people, smartShareAdvice,
    };
    return isBatch ? renderBatchDraftMessage({ ...renderOpts, items }) : renderDraftMessage({ ...renderOpts, draft });
  }

  async function issueDraftPayload(env, interaction, draft, opts = {}) {
    const { vision = null, warning = null, imageUrl = "", userPrompt = "", awaitingAccountChoice = false, accounts = null, categories = null, people = null } = opts;
    const sessionKey = resolveSessionKey(interaction);
    const [activeAccounts, categoryList, peopleList] = await Promise.all([
      accounts !== null ? Promise.resolve(accounts) : loadActiveAccounts(env),
      categories !== null ? Promise.resolve(categories) : loadCategories(env),
      people !== null ? Promise.resolve(people) : loadActivePeople(env),
    ]);
    const smartShareAdvice = await resolveDraftSmartShareAdvice(env, { reads, queryPrimary, accounts: activeAccounts, draft });
    const pending = await approvals.issue(env, sessionKey, {
      type: "submit_draft", draft,
      ...(awaitingAccountChoice ? { awaitingAccountChoice: true } : {}),
      ...(vision ? { vision } : {}), ...(imageUrl ? { imageUrl } : {}),
      ...(userPrompt ? { userPrompt } : {}), ...(smartShareAdvice ? { smartShareAdvice } : {}),
    });
    await persistPending(env, sessionKey, pending);
    return renderDraftMessage({ pending, draft, vision, warning, imageUrl, userPrompt, accounts: activeAccounts, categories: categoryList, people: peopleList, smartShareAdvice });
  }

  async function issueBatchDraftPayload(env, interaction, items, opts = {}) {
    const { vision = null, warning = null, imageUrl = "", userPrompt = "", awaitingAccountChoice = false, accounts = null, categories = null, people = null } = opts;
    const sessionKey = resolveSessionKey(interaction);
    const [activeAccounts, categoryList, peopleList] = await Promise.all([
      accounts !== null ? Promise.resolve(accounts) : loadActiveAccounts(env),
      categories !== null ? Promise.resolve(categories) : loadCategories(env),
      people !== null ? Promise.resolve(people) : loadActivePeople(env),
    ]);
    const smartShareAdvice = await resolveDraftSmartShareAdvice(env, { reads, queryPrimary, accounts: activeAccounts, items });
    const pending = await approvals.issue(env, sessionKey, {
      type: "submit_batch", args: { transactions: items },
      ...(awaitingAccountChoice ? { awaitingAccountChoice: true } : {}),
      ...(vision ? { vision } : {}), ...(imageUrl ? { imageUrl } : {}),
      ...(userPrompt ? { userPrompt } : {}), ...(smartShareAdvice ? { smartShareAdvice } : {}),
    });
    await persistPending(env, sessionKey, pending);
    return renderBatchDraftMessage({ pending, items, vision, warning, imageUrl, userPrompt, accounts: activeAccounts, categories: categoryList, people: peopleList, smartShareAdvice });
  }

  const processImageAttachmentTxn = createDiscordImageTxnProcessor({
    reads,
    parseImageDraft,
    fetchApi,
    getVnDateParts,
    loadActiveAccounts,
    loadCategories,
    loadActivePeople,
    issueDraftPayload,
    issueBatchDraftPayload,
  });

  async function handleTxnCommand(env, interaction, rawOptions, ctx) {
    const resolvedCtx = await resolveRecentTxnContext(env, interaction, rawOptions, { discordClient });
    if (resolvedCtx.invalidAttachment) {
      return ephemeralMessage("Tệp đính kèm không phải ảnh hợp lệ (PNG/JPG/WEBP).");
    }
    const options = resolvedCtx.options;
    const attachment = resolvedCtx.attachment;
    if (attachment) {
      if (typeof parseImageDraft !== "function") {
        return ephemeralMessage("Dịch vụ đọc ảnh AI Vision chưa được kết nối.");
      }

      if (canDeferInteraction(interaction, ctx)) {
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
    const rawAccount = String(options.account || "").trim();
    const rawNotes = String(options.note || options.prompt || options.notes || options.text || options.description || "").trim();
    const promptText = collectTxnPromptText(options);
    const type = String(options.type || "expense").trim().toLowerCase();
    const rawCategoryName = String(options.category || "").trim();
    const targetAccountName = String(options.target_account || "").trim() || undefined;

    const [activeAccounts, categories, activePeople] = await Promise.all([
      loadActiveAccounts(env),
      loadCategories(env),
      loadActivePeople(env),
    ]);
    const promptHints = parsePromptHints(promptText, activeAccounts, activePeople);
    const matchedRawAccount = rawAccount ? fuzzyMatchAccount(rawAccount, activeAccounts) : null;
    const accountName = String(
      matchedRawAccount || promptHints.account_name || (!activeAccounts.length ? rawAccount : "") || rawAccount,
    ).trim();
    const rawPerson = String(options.person || promptHints.person_name || "").trim();
    const personName = (rawPerson ? resolvePersonName(rawPerson, activePeople) : "") || undefined;
    const cbPercent = promptHints.cashback_share_percent;
    const subtype = promptHints.subtype || (personName ? "lent" : undefined);
    const shopSource = resolveShopSource(
      [options.shop, rawNotes, promptText].filter(Boolean).join(" "),
      String(options.shop || "").trim(),
      activeAccounts,
    );
    const cleanedNotes = stripPromptDirectives(rawNotes, {
      accountName,
      personName,
      accounts: activeAccounts,
      people: activePeople,
    });
    const notes = String(cleanedNotes || shopSource || (rawNotes && (personName || accountName) ? "Giao dịch" : "")).trim();

    if (!Number.isFinite(amount) || amount <= 0 || !accountName || !notes) {
      return ephemeralMessage("Thiếu thông tin hợp lệ: cần `amount > 0`, `account`, `note` hoặc đính kèm `image` bill.");
    }
    if (type === "transfer" && !targetAccountName) {
      return ephemeralMessage("Giao dịch `transfer` cần thêm tùy chọn `target_account`.");
    }

    const effectiveRawCategory = rawCategoryName
      || (type === "expense" && isEcommerceShop(shopSource) ? "Online Shopping" : "");
    const categoryName = effectiveRawCategory
      ? (resolveCategoryName(effectiveRawCategory, type, categories, [shopSource, notes].filter(Boolean).join(" ")) || effectiveRawCategory)
      : undefined;

    const draft = {
      type,
      amount: Math.round(amount),
      account_name: accountName,
      notes,
      ...(categoryName ? { category_name: categoryName } : {}),
      ...(targetAccountName ? { target_account_name: targetAccountName } : {}),
      ...(personName ? { person_name: personName, is_sync_sheet: promptHints.is_sync_sheet || true } : {}),
      ...(Number.isFinite(cbPercent) && cbPercent > 0 ? { cashback_share_percent: cbPercent } : {}),
      ...(shopSource ? { shop_source: shopSource } : {}),
      ...(subtype ? { subtype } : {}),
    };

    const data = await issueDraftPayload(env, interaction, draft, {
      userPrompt: promptText,
      accounts: activeAccounts,
      categories,
      people: activePeople,
    });
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data,
    });
  }

  async function handleAskCommand(env, interaction, options, ctx) {
    const question = String(options.question || "").trim();
    if (!question) {
      return ephemeralMessage("Vui lòng nhập câu hỏi cho `/ask`.");
    }

    if (canDeferInteraction(interaction, ctx)) {
      const secrets = typeof config?.sensitiveValues === "function" ? config.sensitiveValues(env) : [];
      const task = handleDiscordAsk({ queryPrimary, visionRouter, reads, config }, env, question)
        .then((embed) => discordClient.editInteractionResponse(env, interaction.application_id, interaction.token, { embeds: [embed] }))
        .catch((error) => {
          observer?.failure?.({ route: "discord", operation: "discord_ask", phase: "deferred", error, startedAt: performance.now() });
          return discordClient.editInteractionResponse(env, interaction.application_id, interaction.token, {
            embeds: [buildEmbed({ title: "💬 /ask", description: `⚠️ ${publicErrorMessage(error, secrets)}`, color: DISCORD_COLORS.danger, timestamp: true })],
          }).catch(() => {});
        });
      ctx.waitUntil(task);
      return jsonResponse({ type: DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
    }

    const embed = await handleDiscordAsk({ queryPrimary, visionRouter, reads, config }, env, question);
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data: { embeds: [embed] },
    });
  }

  async function handleButlerCommand(env, interaction, options, ctx) {
    if (canDeferInteraction(interaction, ctx)) {
      const secrets = typeof config?.sensitiveValues === "function" ? config.sensitiveValues(env) : [];
      const task = handleDiscordButler({ queryPrimary, reads, visionRouter, config }, env, options)
        .then((embed) => discordClient.editInteractionResponse(env, interaction.application_id, interaction.token, { embeds: [embed] }))
        .catch((error) => {
          observer?.failure?.({ route: "discord", operation: "discord_butler", phase: "deferred", error, startedAt: performance.now() });
          return discordClient.editInteractionResponse(env, interaction.application_id, interaction.token, {
            embeds: [buildEmbed({ title: "🎩 /butler", description: `⚠️ ${publicErrorMessage(error, secrets)}`, color: DISCORD_COLORS.danger, timestamp: true })],
          }).catch(() => {});
        });
      ctx.waitUntil(task);
      return jsonResponse({ type: DISCORD_RESPONSE_TYPE.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
    }
    const embed = await handleDiscordButler({ queryPrimary, reads, visionRouter, config }, env, options);
    return jsonResponse({ type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE, data: { embeds: [embed] } });
  }

  async function executeUndoTransaction(env, txnId, ctx) {
    if (typeof ledger?.deleteTransaction === "function") {
      return await ledger.deleteTransaction(env, txnId, { confirm: true }, ctx);
    }
    if (typeof ledger?.executeOperation === "function") {
      return await ledger.executeOperation(env, "delete_finance_transaction", { txn_id: txnId, confirm: true }, ctx);
    }
    if (typeof ledger?.delete === "function") {
      return await ledger.delete(env, { txn_id: txnId, confirm: true }, undefined, ctx);
    }
    throw new Error("Dịch vụ hoàn tác giao dịch chưa được kết nối.");
  }

  async function handleComponentInteraction(env, interaction, ctx, startedMs) {
    const customId = String(interaction?.data?.custom_id || "");

    const refreshMatch = customId.match(/^discord_refresh:(balance|debts|autopay):(.*)$/);
    if (refreshMatch) {
      const [, cmd, rawArg] = refreshMatch;
      const arg = String(rawArg || "").trim();
      if (cmd === "balance") {
        return await handleBalanceCommand(env, { account: arg }, startedMs, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
      }
      if (cmd === "debts") {
        return await handleDebtsCommand(env, { person: arg }, startedMs, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
      }
      const [cycle = "", cluster = "", bank = ""] = arg.split("|");
      return await handleAutopayCommand(env, { cycle, cluster, bank }, startedMs, DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE);
    }

    const recSkipMatch = customId.match(/^discord_rec_skip:([^:]+):(.+)$/);
    if (recSkipMatch) {
      const [, kind, cycleKey] = recSkipMatch;
      return jsonResponse({
        type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
        data: {
          embeds: [buildEmbed({ title: `⏭️ Đã bỏ qua nhắc lịch ${kind}`, description: `Kỳ \`${cycleKey}\` đã được đánh dấu bỏ qua. Live DB không thay đổi.`, color: DISCORD_COLORS.neutral, timestamp: true })],
          components: [],
        },
      });
    }

    const undoMatch = customId.match(/^discord_undo:([A-Za-z0-9-]+)$/);
    if (undoMatch) {
      const txnId = undoMatch[1];
      return await deferOrUpdateMessage(env, interaction, ctx, "discord_undo", async () => {
        const undoResult = await executeUndoTransaction(env, txnId, ctx);
        const fields = [];
        const ua = undoResult?.updated_account;
        if (ua) {
          const balanceLine = ua.type === "credit_card"
            ? `KD **${fmtVnd(ua.available_balance)}** | Nợ **${fmtVnd(ua.utilized_debt)}** | HM ${fmtVnd(ua.effective_credit_limit)}`
            : `Riêng **${fmtVnd(ua.own_balance)}**${ua.yield_balance != null ? ` | Hũ **${fmtVnd(ua.yield_balance)}**` : ""} | Tổng **${fmtVnd(ua.available_balance)}**`;
          fields.push({ name: `Số dư sau hoàn tác (${ua.account_name || "-"})`, value: balanceLine, inline: false });
        }
        return {
          embeds: [
            buildEmbed({
              title: `↩️ Đã hoàn tác giao dịch ${txnId}`,
              description: "Giao dịch đã được xoá khỏi Live DB.",
              color: DISCORD_COLORS.neutral,
              fields: fields.length ? fields : undefined,
              timestamp: true,
            }),
          ],
          components: [],
        };
      });
    }

    const smartShareMatch = customId.match(/^discord_smart_share:([A-Za-z0-9-]+)$/);
    if (smartShareMatch) {
      const approvalId = smartShareMatch[1];
      return await deferOrUpdateMessage(env, interaction, ctx, "discord_smart_share", async () => {
        const sessionKey = resolveSessionKey(interaction);
        let pending;
        try { pending = await approvals.inspect(env, sessionKey, approvalId, "submit_draft"); }
        catch { pending = await approvals.inspect(env, sessionKey, approvalId, "submit_batch"); }
        const [accounts, categories, people] = await Promise.all([loadActiveAccounts(env), loadCategories(env), loadActivePeople(env)]);
        const advice = pending?.smartShareAdvice || await resolveDraftSmartShareAdvice(env, {
          reads, queryPrimary, accounts,
          ...(pending.type === "submit_batch" ? { items: pending?.args?.transactions || [] } : { draft: pending?.draft || {} }),
        });
        const patched = applySmartShareToPending(pending, advice);
        return reissueDraftMessage(env, sessionKey, pending, patched.approvalType, { ...patched, accounts, categories, people, smartShareApplied: true });
      });
    }

    const editMatch = customId.match(/^([a-z_]+)_edit:([A-Za-z0-9-]+)$/);
    if (editMatch) {
      const [, prefix, approvalId] = editMatch;
      const approvalType = COMPONENT_APPROVAL_TYPES[prefix];
      if (approvalType !== "submit_draft" && approvalType !== "submit_batch") {
        return ephemeralMessage("Nút sửa nhanh không được hỗ trợ cho loại thao tác này.");
      }
      const sessionKey = resolveSessionKey(interaction);
      const pending = await approvals.inspect(env, sessionKey, approvalId, approvalType);
      const source = approvalType === "submit_batch"
        ? (pending?.args?.transactions?.[0] || {})
        : (pending?.draft || {});
      return jsonResponse({
        type: DISCORD_RESPONSE_TYPE.MODAL,
        data: buildDraftEditModal(approvalId, {
          prefix,
          account: source.account_name || "",
          personCb: formatPersonCbPrefill(source.person_name, source.cashback_share_percent),
          notes: source.notes || "",
        }),
      });
    }

    const selectMatch = customId.match(/^([a-z_]+)_(acc|cat):([A-Za-z0-9-]+)$/);
    if (selectMatch) {
      const [, prefix, field, approvalId] = selectMatch;
      const approvalType = COMPONENT_APPROVAL_TYPES[prefix];
      if (approvalType !== "submit_draft" && approvalType !== "submit_batch") {
        return ephemeralMessage("Menu chọn không được hỗ trợ cho loại thao tác này.");
      }
      const selectedValue = String(interaction?.data?.values?.[0] || "").trim();
      if (!selectedValue) {
        return ephemeralMessage("Chưa có giá trị được chọn.");
      }

      return await deferOrUpdateMessage(env, interaction, ctx, `${prefix}_${field}`, async () => {
        const sessionKey = resolveSessionKey(interaction);
        const pending = await approvals.inspect(env, sessionKey, approvalId, approvalType);
        const [activeAccounts, categories, activePeople] = await Promise.all([
          loadActiveAccounts(env),
          loadCategories(env),
          loadActivePeople(env),
        ]);

        if (approvalType === "submit_batch") {
          const baseItems = Array.isArray(pending?.args?.transactions) ? pending.args.transactions : [];
          const updatedItems = baseItems.map((item) => {
            const { idempotency_key: _oldKey, ...rest } = item || {};
            if (field === "acc") return { ...rest, account_name: selectedValue };
            return { ...rest, category_name: resolveCategoryName(selectedValue, rest.type || "expense", categories) || selectedValue };
          });
          return reissueDraftMessage(env, sessionKey, pending, "submit_batch", {
            items: updatedItems,
            awaitingAccount: !updatedItems.every((item) => String(item.account_name || "").trim()),
            accounts: activeAccounts,
            categories,
            people: activePeople,
          });
        }

        const { idempotency_key: _oldKey, ...baseDraft } = pending.draft || {};
        const updatedDraft = { ...baseDraft };
        if (field === "acc") updatedDraft.account_name = selectedValue;
        else updatedDraft.category_name = resolveCategoryName(selectedValue, updatedDraft.type || "expense", categories) || selectedValue;
        return reissueDraftMessage(env, sessionKey, pending, "submit_draft", {
          draft: updatedDraft,
          awaitingAccount: !String(updatedDraft.account_name || "").trim(),
          accounts: activeAccounts,
          categories,
          people: activePeople,
        });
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

    return await deferOrUpdateMessage(env, interaction, ctx, `${prefix}_${decision}`, async () => {
      const sessionKey = resolveSessionKey(interaction);
      const pending = await approvals.inspect(env, sessionKey, approvalId, approvalType);

      if (decision === "cancel") {
        await approvals.replace(env, sessionKey, pending);
        return {
          embeds: [
            buildEmbed({
              title: "❎ Đã huỷ thao tác",
              description: "Live DB không thay đổi.",
              color: DISCORD_COLORS.neutral,
              timestamp: true,
            }),
          ],
          components: [],
        };
      }

      const [result, activePeople, activeAccounts] = await Promise.all([
        approvals.confirm(env, sessionKey, pending),
        loadActivePeople(env),
        loadActiveAccounts(env),
      ]);
      const isBatch = approvalType === "submit_batch" || Array.isArray(result?.results);
      const receiptEmbed = isBatch
        ? buildBatchReceiptEmbed(result, {
          people: activePeople,
          accounts: activeAccounts,
          items: pending?.args?.transactions || [],
          imageUrl: pending?.imageUrl || "",
        })
        : buildTxnReceiptEmbed(result, {
          people: activePeople,
          accounts: activeAccounts,
          draft: pending?.draft || null,
          imageUrl: pending?.imageUrl || "",
        });
      const receiptComponents = !isBatch && result?.id ? buildUndoButton(result.id) : [];
      return {
        embeds: [receiptEmbed],
        components: receiptComponents,
      };
    });
  }

  async function handleModalSubmit(env, interaction, ctx) {
    const customId = String(interaction?.data?.custom_id || "");
    const modalMatch = customId.match(/^([a-z_]+)_modal:([A-Za-z0-9-]+)$/);
    if (!modalMatch) {
      return ephemeralMessage("Biểu mẫu không hợp lệ hoặc không được hỗ trợ.");
    }
    const [, prefix, approvalId] = modalMatch;
    const approvalType = COMPONENT_APPROVAL_TYPES[prefix];
    if (approvalType !== "submit_draft" && approvalType !== "submit_batch") {
      return ephemeralMessage("Loại biểu mẫu không được hỗ trợ.");
    }

    return await deferOrUpdateMessage(env, interaction, ctx, `${prefix}_modal`, async ({ deferred }) => {
      const sessionKey = resolveSessionKey(interaction);
      const pending = await approvals.inspect(env, sessionKey, approvalId, approvalType);
      const [activeAccounts, categories, activePeople] = await Promise.all([
        loadActiveAccounts(env),
        loadCategories(env),
        loadActivePeople(env),
      ]);

      const values = extractModalValues(interaction);
      const accountInput = String(values.account || "").trim();
      const personCbInput = String(values.person_cb || "");
      const notesInput = String(values.notes || "").trim();

      let resolvedAccount = "";
      if (accountInput) {
        resolvedAccount = fuzzyMatchAccount(accountInput, activeAccounts) || "";
        if (!resolvedAccount) {
          const errText = `Không tìm thấy tài khoản khớp \`${accountInput}\` trong Live DB. Hãy thử gõ tên khác (VD: \`max\`, \`vcb\`, \`vpb\`, \`shinhan\`).`;
          if (!deferred) return ephemeralMessage(errText);
          if (approvalType === "submit_batch") {
            return renderBatchDraftMessage({
              pending,
              items: Array.isArray(pending?.args?.transactions) ? pending.args.transactions : [],
              vision: pending.vision || null,
              warning: errText,
              imageUrl: pending.imageUrl || "",
              userPrompt: pending.userPrompt || "",
              accounts: activeAccounts,
              categories,
              people: activePeople,
            });
          }
          return renderDraftMessage({
            pending,
            draft: pending.draft || {},
            vision: pending.vision || null,
            warning: errText,
            imageUrl: pending.imageUrl || "",
            userPrompt: pending.userPrompt || "",
            accounts: activeAccounts,
            categories,
            people: activePeople,
          });
        }
      }

      const personPatch = parsePersonCbInput(personCbInput, activePeople);

      if (approvalType === "submit_batch") {
        const baseItems = Array.isArray(pending?.args?.transactions) ? pending.args.transactions : [];
        const firstOriginalNotes = String(baseItems[0]?.notes || "").trim();
        const notesChanged = Boolean(notesInput) && notesInput !== firstOriginalNotes;
        const updatedItems = baseItems.map((item) =>
          applyModalPatch(item, { resolvedAccount, personPatch, nextNotes: notesInput, updateNotes: notesChanged }),
        );
        return reissueDraftMessage(env, sessionKey, pending, "submit_batch", {
          items: updatedItems,
          awaitingAccount: !updatedItems.every((item) => String(item.account_name || "").trim()),
          accounts: activeAccounts,
          categories,
          people: activePeople,
        });
      }

      const updatedDraft = applyModalPatch(pending.draft || {}, {
        resolvedAccount,
        personPatch,
        nextNotes: notesInput,
        updateNotes: Boolean(notesInput),
      });
      return reissueDraftMessage(env, sessionKey, pending, "submit_draft", {
        draft: updatedDraft,
        awaitingAccount: !String(updatedDraft.account_name || "").trim(),
        accounts: activeAccounts,
        categories,
        people: activePeople,
      });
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
        if (commandName === "ask") return await handleAskCommand(env, interaction, options, ctx);
        if (commandName === "butler") return await handleButlerCommand(env, interaction, options, ctx);
        return ephemeralMessage(`Lệnh \`/${commandName}\` chưa được hỗ trợ.`);
      }

      if (interaction?.type === DISCORD_INTERACTION_TYPE.MESSAGE_COMPONENT) {
        return await handleComponentInteraction(env, interaction, ctx, startedMs);
      }

      if (interaction?.type === DISCORD_INTERACTION_TYPE.MODAL_SUBMIT) {
        return await handleModalSubmit(env, interaction, ctx);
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
