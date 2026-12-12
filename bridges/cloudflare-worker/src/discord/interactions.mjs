/**
 * Purpose: Handle Discord Interactions HTTP endpoint (POST /discord/interactions).
 * Owns: Ed25519 signature gate, PING ack, slash command routing (/balance, /debts, /autopay, /txn) and button approvals.
 * Dependencies: Injected config, finance reads, approval service, Auto-Pay facade, session store and Discord client builders.
 * Invariants: Every request must pass Ed25519 verification; slash commands never mutate Live DB directly without button approval.
 */
import { verifyDiscordRequest } from "./verify.mjs";
import {
  DISCORD_COLORS,
  buildApprovalButtons,
  buildAutopayEmbed,
  buildBalanceEmbed,
  buildDebtsEmbed,
  buildEmbed,
  buildTxnDraftEmbed,
  buildTxnReceiptEmbed,
} from "./client.mjs";
import { resolveTelegramBalanceIntent } from "../telegram_balance.mjs";
import { publicErrorMessage } from "../core/errors.mjs";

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

export function createDiscordInteractions({
  config,
  reads,
  approvals,
  autopay,
  sessions,
  getVnDateParts,
  observer,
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

  async function handleTxnCommand(env, interaction, options) {
    const amount = Number(options.amount);
    const accountName = String(options.account || "").trim();
    const notes = String(options.note || "").trim();
    const type = String(options.type || "expense").trim().toLowerCase();
    const categoryName = String(options.category || "").trim() || undefined;
    const targetAccountName = String(options.target_account || "").trim() || undefined;
    const personName = String(options.person || "").trim() || undefined;

    if (!Number.isFinite(amount) || amount <= 0 || !accountName || !notes) {
      return ephemeralMessage("Thiếu thông tin hợp lệ: cần `amount > 0`, `account`, và `note`.");
    }
    if (type === "transfer" && !targetAccountName) {
      return ephemeralMessage("Giao dịch `transfer` cần thêm tùy chọn `target_account`.");
    }

    const draft = {
      type,
      amount: Math.round(amount),
      account_name: accountName,
      notes,
      ...(categoryName ? { category_name: categoryName } : {}),
      ...(targetAccountName ? { target_account_name: targetAccountName } : {}),
      ...(personName ? { person_name: personName } : {}),
    };

    const sessionKey = resolveSessionKey(interaction);
    const pending = await approvals.issue(env, sessionKey, { type: "submit_draft", draft });
    if (typeof sessions?.saveTgSession === "function") {
      const existing = typeof sessions.loadTgSession === "function"
        ? await sessions.loadTgSession(env, sessionKey)
        : { history: [] };
      await sessions.saveTgSession(env, sessionKey, existing?.history || [], pending);
    }

    return jsonResponse({
      type: DISCORD_RESPONSE_TYPE.CHANNEL_MESSAGE_WITH_SOURCE,
      data: {
        embeds: [buildTxnDraftEmbed({ draft: pending.draft || draft, preview: pending.reviewed, approvalId: pending.id })],
        components: buildApprovalButtons(pending.id, { prefix: "discord_draft" }),
      },
    });
  }

  async function handleComponentInteraction(env, interaction) {
    const customId = String(interaction?.data?.custom_id || "");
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
