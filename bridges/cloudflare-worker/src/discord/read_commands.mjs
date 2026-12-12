/**
 * Purpose: Handle Discord read-only slash commands (/balance, /debts, /autopay) and catalog loaders.
 * Owns: Live DB read queries, account/category/people catalog fallback loaders and embed/refresh payload assembly.
 * Dependencies: Injected reads, autopay facade, date helper; Discord embed builders and balance intent resolver.
 * Invariants: Strictly read-only (never mutates ledger or sessions); never computes balances mentally.
 */
import {
  buildAutopayEmbed,
  buildBalanceEmbed,
  buildDebtsEmbed,
  buildRefreshButton,
} from "./client.mjs";
import { resolveTelegramBalanceIntent } from "../telegram_balance.mjs";

export function createDiscordReadCommands({ reads, autopay, getVnDateParts, jsonResponse, responseTypes }) {
  const defaultType = responseTypes.CHANNEL_MESSAGE_WITH_SOURCE;

  async function handleBalanceCommand(env, options, startedMs, responseType = defaultType) {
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

  async function handleDebtsCommand(env, options, startedMs, responseType = defaultType) {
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

  async function handleAutopayCommand(env, options, startedMs, responseType = defaultType) {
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

  return {
    handleBalanceCommand,
    handleDebtsCommand,
    handleAutopayCommand,
    loadActiveAccounts,
    loadCategories,
    loadActivePeople,
  };
}
