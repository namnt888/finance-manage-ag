/**
 * Purpose: Handle Discord Interactions HTTP endpoint (POST /discord/interactions).
 * Owns: Ed25519 signature gate, PING ack, slash command routing (/balance, /debts, /autopay, /txn) and button/select approvals.
 * Dependencies: Injected config, finance reads, approval service, Auto-Pay facade, session store, Discord client and image_txn processor.
 * Invariants: Every request must pass Ed25519 verification; slash commands never mutate Live DB directly without button approval.
 */
import { verifyDiscordRequest } from "./verify.mjs";
import {
  DISCORD_COLORS,
  buildAutopayEmbed,
  buildBalanceEmbed,
  buildBatchReceiptEmbed,
  buildDebtsEmbed,
  buildDraftEditModal,
  buildEmbed,
  buildRefreshButton,
  buildTxnReceiptEmbed,
  buildUndoButton,
  fmtVnd,
} from "./client.mjs";
import {
  extractModalValues,
  formatPersonCbPrefill,
  fuzzyMatchAccount,
  parsePersonCbInput,
} from "./modal.mjs";
import {
  createDiscordImageTxnProcessor,
  isImageAttachment,
  renderBatchDraftMessage,
  renderDraftMessage,
} from "./image_txn.mjs";
import { resolveTelegramBalanceIntent } from "../telegram_balance.mjs";
import { publicErrorMessage } from "../core/errors.mjs";
import {
  extractStkCandidates,
  parsePromptHints,
  resolveCategoryName,
  resolvePersonName,
} from "../samsung/account_resolver.mjs";

export { extractStkCandidates, parsePromptHints, resolveCategoryName, resolvePersonName };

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
  fetch: fetchApi = globalThis.fetch,
  verifyRequest = verifyDiscordRequest,
} = {}) {
  async function handleBalanceCommand(env, options, startedMs, responseType = DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE) {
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
    const rawRows = matchedNames.length ? await reads.getBalances(env, matchedNames) : [];
    const imageByName = new Map(
      (Array.isArray(accounts) ? accounts : [])
        .filter((acc) => acc?.name && acc?.image_url)
        .map((acc) => [String(acc.name).trim().toLowerCase(), acc.image_url]),
    );
    const rows = rawRows.map((row) => (
      row?.image_url
        ? row
        : { ...row, image_url: imageByName.get(String(row?.account_name || "").trim().toLowerCase()) || null }
    ));
    return jsonResponse({
      type: responseType,
      data: {
        embeds: [buildBalanceEmbed(rows, { query, elapsedMs: Date.now() - startedMs })],
        components: buildRefreshButton("balance", query),
      },
    });
  }

  async function handleDebtsCommand(env, options, startedMs, responseType = DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE) {
    const person = String(options.person || "").trim();
    const rows = await reads.getOpenDebts(env, person);
    return jsonResponse({
      type: responseType,
      data: {
        embeds: [buildDebtsEmbed(rows, { person, elapsedMs: Date.now() - startedMs })],
        components: buildRefreshButton("debts", person),
      },
    });
  }

  async function handleAutopayCommand(env, options, startedMs, responseType = DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE) {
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

    const refreshArg = [cycleMonth || "", clusterFilter || "", exportBank || ""].join("|").replace(/\|+$/, "");
    return jsonResponse({
      type: responseType,
      data: {
        embeds: [buildAutopayEmbed(overviewText, { cycleMonth: cycleMonth || "", elapsedMs: Date.now() - startedMs })],
        components: buildRefreshButton("autopay", refreshArg),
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

  async function loadActivePeople(env) {
    if (typeof reads?.listActivePeople === "function") {
      const rows = await reads.listActivePeople(env).catch(() => null);
      if (Array.isArray(rows) && rows.length) return rows;
    }
    if (typeof reads?.listPeople === "function") {
      const rows = await reads.listPeople(env).catch(() => null);
      if (Array.isArray(rows) && rows.length) return rows;
    }
    if (typeof reads?.listRecentPeople === "function") {
      const rows = await reads.listRecentPeople(env, 16).catch(() => null);
      if (Array.isArray(rows) && rows.length) return rows;
    }
    if (typeof reads?.getAgentCatalog === "function") {
      const catalog = await reads.getAgentCatalog(env).catch(() => null);
      if (Array.isArray(catalog?.people) && catalog.people.length) return catalog.people;
    }
    return [];
  }

  async function persistPending(env, sessionKey, pending) {
    if (typeof sessions?.saveTgSession === "function") {
      const existing = typeof sessions.loadTgSession === "function"
        ? await sessions.loadTgSession(env, sessionKey)
        : { history: [] };
      await sessions.saveTgSession(env, sessionKey, existing?.history || [], pending);
    }
  }

  async function issueDraftPayload(env, interaction, draft, {
    vision = null,
    warning = null,
    imageUrl = "",
    userPrompt = "",
    awaitingAccountChoice = false,
    accounts = null,
    categories = null,
    people = null,
  } = {}) {
    const sessionKey = resolveSessionKey(interaction);
    const [pending, activeAccounts, categoryList, peopleList] = await Promise.all([
      approvals.issue(env, sessionKey, {
        type: "submit_draft",
        draft,
        ...(awaitingAccountChoice ? { awaitingAccountChoice: true } : {}),
        ...(vision ? { vision } : {}),
        ...(imageUrl ? { imageUrl } : {}),
        ...(userPrompt ? { userPrompt } : {}),
      }),
      accounts !== null ? Promise.resolve(accounts) : loadActiveAccounts(env),
      categories !== null ? Promise.resolve(categories) : loadCategories(env),
      people !== null ? Promise.resolve(people) : loadActivePeople(env),
    ]);
    await persistPending(env, sessionKey, pending);

    return renderDraftMessage({
      pending,
      draft,
      vision,
      warning,
      imageUrl,
      userPrompt,
      accounts: activeAccounts,
      categories: categoryList,
      people: peopleList,
    });
  }

  async function issueBatchDraftPayload(env, interaction, items, {
    vision = null,
    warning = null,
    imageUrl = "",
    userPrompt = "",
    awaitingAccountChoice = false,
    accounts = null,
    categories = null,
    people = null,
  } = {}) {
    const sessionKey = resolveSessionKey(interaction);
    const [pending, activeAccounts, categoryList, peopleList] = await Promise.all([
      approvals.issue(env, sessionKey, {
        type: "submit_batch",
        args: { transactions: items },
        ...(awaitingAccountChoice ? { awaitingAccountChoice: true } : {}),
        ...(vision ? { vision } : {}),
        ...(imageUrl ? { imageUrl } : {}),
        ...(userPrompt ? { userPrompt } : {}),
      }),
      accounts !== null ? Promise.resolve(accounts) : loadActiveAccounts(env),
      categories !== null ? Promise.resolve(categories) : loadCategories(env),
      people !== null ? Promise.resolve(people) : loadActivePeople(env),
    ]);
    await persistPending(env, sessionKey, pending);

    return renderBatchDraftMessage({
      pending,
      items,
      vision,
      warning,
      imageUrl,
      userPrompt,
      accounts: activeAccounts,
      categories: categoryList,
      people: peopleList,
    });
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
    const rawAccount = String(options.account || "").trim();
    const notes = String(options.note || options.text || "").trim();
    const type = String(options.type || "expense").trim().toLowerCase();
    const rawCategoryName = String(options.category || "").trim();
    const targetAccountName = String(options.target_account || "").trim() || undefined;

    const [activeAccounts, categories, activePeople] = await Promise.all([
      loadActiveAccounts(env),
      loadCategories(env),
      loadActivePeople(env),
    ]);
    const promptHints = parsePromptHints(notes, activeAccounts, activePeople);
    const accountName = rawAccount
      ? (fuzzyMatchAccount(rawAccount, activeAccounts) || rawAccount)
      : String(promptHints.account_name || "").trim();
    const rawPerson = String(options.person || promptHints.person_name || "").trim();
    const personName = (rawPerson ? resolvePersonName(rawPerson, activePeople) : "") || undefined;
    const cbPercent = promptHints.cashback_share_percent;
    const subtype = promptHints.subtype || (personName ? "lent" : undefined);

    if (!Number.isFinite(amount) || amount <= 0 || !accountName || !notes) {
      return ephemeralMessage("Thiếu thông tin hợp lệ: cần `amount > 0`, `account`, `note` hoặc đính kèm `image` bill.");
    }
    if (type === "transfer" && !targetAccountName) {
      return ephemeralMessage("Giao dịch `transfer` cần thêm tùy chọn `target_account`.");
    }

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
      ...(personName ? { person_name: personName, is_sync_sheet: promptHints.is_sync_sheet || true } : {}),
      ...(Number.isFinite(cbPercent) && cbPercent > 0 ? { cashback_share_percent: cbPercent } : {}),
      ...(subtype ? { subtype } : {}),
    };

    const data = await issueDraftPayload(env, interaction, draft, {
      accounts: activeAccounts,
      categories,
      people: activePeople,
    });
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data,
    });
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

    const undoMatch = customId.match(/^discord_undo:([A-Za-z0-9-]+)$/);
    if (undoMatch) {
      const txnId = undoMatch[1];
      const undoResult = await executeUndoTransaction(env, txnId, ctx);
      const fields = [];
      const ua = undoResult?.updated_account;
      if (ua) {
        const balanceLine = ua.type === "credit_card"
          ? `KD **${fmtVnd(ua.available_balance)}** | Nợ **${fmtVnd(ua.utilized_debt)}** | HM ${fmtVnd(ua.effective_credit_limit)}`
          : `Riêng **${fmtVnd(ua.own_balance)}**${ua.yield_balance != null ? ` | Hũ **${fmtVnd(ua.yield_balance)}**` : ""} | Tổng **${fmtVnd(ua.available_balance)}**`;
        fields.push({ name: `Số dư sau hoàn tác (${ua.account_name || "-"})`, value: balanceLine, inline: false });
      }
      return jsonResponse({
        type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
        data: {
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
        },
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
          if (field === "acc") {
            return { ...rest, account_name: selectedValue };
          }
          const resolvedCat = resolveCategoryName(selectedValue, rest.type || "expense", categories) || selectedValue;
          return { ...rest, category_name: resolvedCat };
        });
        const stillAwaitingAccount = !updatedItems.every((item) => String(item.account_name || "").trim());
        const nextPending = await approvals.issue(env, sessionKey, {
          type: "submit_batch",
          args: { transactions: updatedItems },
          ...(stillAwaitingAccount ? { awaitingAccountChoice: true } : {}),
          ...(pending.vision ? { vision: pending.vision } : {}),
          ...(pending.imageUrl ? { imageUrl: pending.imageUrl } : {}),
          ...(pending.userPrompt ? { userPrompt: pending.userPrompt } : {}),
        });
        await approvals.replace(env, sessionKey, pending, nextPending);

        return jsonResponse({
          type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
          data: renderBatchDraftMessage({
            pending: nextPending,
            items: updatedItems,
            vision: nextPending.vision || pending.vision || null,
            imageUrl: nextPending.imageUrl || pending.imageUrl || "",
            userPrompt: nextPending.userPrompt || pending.userPrompt || "",
            accounts: activeAccounts,
            categories,
            people: activePeople,
          }),
        });
      }

      const { idempotency_key: _oldKey, ...baseDraft } = pending.draft || {};
      const updatedDraft = { ...baseDraft };
      if (field === "acc") {
        updatedDraft.account_name = selectedValue;
      } else {
        updatedDraft.category_name = resolveCategoryName(selectedValue, updatedDraft.type || "expense", categories) || selectedValue;
      }
      const stillAwaitingAccount = !String(updatedDraft.account_name || "").trim();

      const nextPending = await approvals.issue(env, sessionKey, {
        type: "submit_draft",
        draft: updatedDraft,
        ...(stillAwaitingAccount ? { awaitingAccountChoice: true } : {}),
        ...(pending.vision ? { vision: pending.vision } : {}),
        ...(pending.imageUrl ? { imageUrl: pending.imageUrl } : {}),
        ...(pending.userPrompt ? { userPrompt: pending.userPrompt } : {}),
      });
      await approvals.replace(env, sessionKey, pending, nextPending);

      return jsonResponse({
        type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
        data: renderDraftMessage({
          pending: nextPending,
          draft: updatedDraft,
          vision: nextPending.vision || pending.vision || null,
          imageUrl: nextPending.imageUrl || pending.imageUrl || "",
          userPrompt: nextPending.userPrompt || pending.userPrompt || "",
          accounts: activeAccounts,
          categories,
          people: activePeople,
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
    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
      data: {
        embeds: [receiptEmbed],
        components: receiptComponents,
      },
    });
  }

  function applyModalPatch(base, { resolvedAccount, personPatch, nextNotes, updateNotes }) {
    const { idempotency_key: _oldKey, ...rest } = base || {};
    const next = { ...rest };
    if (resolvedAccount) next.account_name = resolvedAccount;
    if (personPatch.cleared) {
      delete next.person_name;
      delete next.cashback_share_percent;
      delete next.subtype;
      delete next.is_sync_sheet;
    } else {
      if (personPatch.person_name) {
        next.person_name = personPatch.person_name;
        next.subtype = personPatch.subtype || "lent";
        next.is_sync_sheet = true;
      } else {
        delete next.person_name;
        delete next.subtype;
        delete next.is_sync_sheet;
      }
      if (Number.isFinite(personPatch.cashback_share_percent) && personPatch.cashback_share_percent > 0) {
        next.cashback_share_percent = personPatch.cashback_share_percent;
      } else {
        delete next.cashback_share_percent;
      }
    }
    if (updateNotes && nextNotes) {
      next.notes = nextNotes;
    }
    return next;
  }

  async function handleModalSubmit(env, interaction) {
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
        return ephemeralMessage(`Không tìm thấy tài khoản khớp \`${accountInput}\` trong Live DB. Hãy thử gõ tên khác (VD: \`max\`, \`vcb\`, \`vpb\`, \`shinhan\`).`);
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
      const stillAwaitingAccount = !updatedItems.every((item) => String(item.account_name || "").trim());
      const nextPending = await approvals.issue(env, sessionKey, {
        type: "submit_batch",
        args: { transactions: updatedItems },
        ...(stillAwaitingAccount ? { awaitingAccountChoice: true } : {}),
        ...(pending.vision ? { vision: pending.vision } : {}),
        ...(pending.imageUrl ? { imageUrl: pending.imageUrl } : {}),
        ...(pending.userPrompt ? { userPrompt: pending.userPrompt } : {}),
      });
      await approvals.replace(env, sessionKey, pending, nextPending);

      return jsonResponse({
        type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
        data: renderBatchDraftMessage({
          pending: nextPending,
          items: updatedItems,
          vision: nextPending.vision || pending.vision || null,
          imageUrl: nextPending.imageUrl || pending.imageUrl || "",
          userPrompt: nextPending.userPrompt || pending.userPrompt || "",
          accounts: activeAccounts,
          categories,
          people: activePeople,
        }),
      });
    }

    const updatedDraft = applyModalPatch(pending.draft || {}, {
      resolvedAccount,
      personPatch,
      nextNotes: notesInput,
      updateNotes: Boolean(notesInput),
    });
    const stillAwaitingAccount = !String(updatedDraft.account_name || "").trim();
    const nextPending = await approvals.issue(env, sessionKey, {
      type: "submit_draft",
      draft: updatedDraft,
      ...(stillAwaitingAccount ? { awaitingAccountChoice: true } : {}),
      ...(pending.vision ? { vision: pending.vision } : {}),
      ...(pending.imageUrl ? { imageUrl: pending.imageUrl } : {}),
      ...(pending.userPrompt ? { userPrompt: pending.userPrompt } : {}),
    });
    await approvals.replace(env, sessionKey, pending, nextPending);

    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.UPDATE_MESSAGE,
      data: renderDraftMessage({
        pending: nextPending,
        draft: updatedDraft,
        vision: nextPending.vision || pending.vision || null,
        imageUrl: nextPending.imageUrl || pending.imageUrl || "",
        userPrompt: nextPending.userPrompt || pending.userPrompt || "",
        accounts: activeAccounts,
        categories,
        people: activePeople,
      }),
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
        return await handleComponentInteraction(env, interaction, ctx, startedMs);
      }

      if (interaction?.type === DISCORD_INTERACTION_TYPE.MODAL_SUBMIT) {
        return await handleModalSubmit(env, interaction);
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
