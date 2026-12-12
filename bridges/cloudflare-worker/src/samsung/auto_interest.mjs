/**
 * Purpose: Auto-post VPBank daily eKash interest notifications from Samsung webhooks with strict allowlist guardrails.
 * Owns: VPBank interest notification parser, amount/idempotency guardrails, ledger submission and Discord receipt embed.
 * Dependencies: Pure text/date helpers, JSON response helper, Discord embed/button builders and injected services.
 * Invariants: Only allowlisted VPBank interest (< 5,000,000 VND) auto-posts; never reads env.* directly; never logs tokens.
 */
import { foldVietnameseText } from "../core/text.mjs";
import { isoDateTodayVietnam, requireIsoDate } from "../core/dates.mjs";
import { jsonResponse } from "../mcp/protocol.mjs";
import { DISCORD_COLORS, buildEmbed, fmtVnd } from "../discord/embeds.mjs";
import { buildUndoButton } from "../discord/client.mjs";

export const MAX_AUTO_POST_AMOUNT = 5_000_000;
const DEFAULT_CATEGORY = "Other Income";
const DEFAULT_ACCOUNT = "VPBank";

function extractInterestDate(text) {
  const dmy = text.match(/(?:ng[aà]y\s*)?(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i);
  const candidate = dmy
    ? `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`
    : (text.match(/(\d{4})-(\d{2})-(\d{2})/)?.[0] || null);
  if (!candidate) return isoDateTodayVietnam();
  try { return requireIsoDate(candidate, "interest_date"); } catch { return null; }
}

function extractAccountNumber(text, folded) {
  const labeled = folded.match(/(?:tai khoan|so tai khoan|so tk|stk|\btk\b)\s*[:#.-]?\s*(\d{6,18})/i);
  if (labeled) return labeled[1];
  const standalone = text.match(/(?<![A-Za-z0-9])\d{8,16}(?![A-Za-z0-9])/);
  return standalone ? standalone[0] : null;
}

/**
 * Strict allowlist parser for VPBank daily eKash interest notifications.
 * Matches eKash HD / WHCVPB + Tra lai / Trả lãi + positive VND amount (+29 271 đ, +29,271 VND).
 */
export function parseVpbankInterestNotification(text) {
  const rawText = String(text ?? "").trim();
  if (!rawText) return null;

  const folded = foldVietnameseText(rawText);
  const hasVpbankYieldMarker = /\bekash\s+hd\b/i.test(folded) || /\bwhcvpb[a-z0-9]*/i.test(folded);
  const hasInterestMarker = /\btra\s+lai\b/i.test(folded);
  if (!hasVpbankYieldMarker || !hasInterestMarker) return null;

  const amountMatch = rawText.match(/\+\s*(\d{1,3}(?:[\s.,]\d{3})+|\d+)\s*(?:đ|₫|vnd|d\b)/i);
  if (!amountMatch) return null;
  const amount = Number.parseInt(amountMatch[1].replace(/[\s.,]/g, ""), 10);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const interestDate = extractInterestDate(rawText);
  if (!interestDate) return null;

  const refMatch = rawText.match(/\b(WHCVPB[A-Z0-9]+)\b/i);
  return {
    amount,
    account_number: extractAccountNumber(rawText, folded),
    interest_date: interestDate,
    reference: refMatch ? refMatch[1].toUpperCase() : null,
    raw_text: rawText,
  };
}

function normalizeDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function pickVpbankAccount(accounts, accountNumber) {
  const banks = (accounts || []).filter((acc) => acc && String(acc.type || "").toLowerCase() === "bank");
  const pool = banks.length ? banks : (accounts || []).filter(Boolean);
  if (!pool.length) return null;

  const digits = normalizeDigits(accountNumber);
  if (digits.length >= 4) {
    const byNumber = pool.find((acc) => {
      const nums = [acc.account_number, acc.bank_number].map(normalizeDigits).filter((n) => n.length >= 4);
      return nums.some((n) => n === digits || n.endsWith(digits) || digits.endsWith(n));
    });
    if (byNumber) return byNumber;
  }

  return pool.find((acc) => foldVietnameseText(acc.name) === "vpbank")
    || pool.find((acc) => foldVietnameseText(acc.name).includes("vpbank"))
    || null;
}

async function resolveAccountAndCategory(env, reads, accountNumber) {
  let account = null;
  let categories = [];

  if (accountNumber && typeof reads?.resolveAccountNumbers === "function") {
    const matched = await reads.resolveAccountNumbers(env, [accountNumber]).catch(() => []);
    const candidates = (matched || []).flatMap((entry) => entry?.accounts || []);
    account = pickVpbankAccount(candidates, accountNumber);
  }

  let activeAccounts = [];
  if (typeof reads?.getAgentCatalog === "function") {
    const catalog = await reads.getAgentCatalog(env).catch(() => null);
    activeAccounts = catalog?.accounts || [];
    categories = catalog?.categories || [];
  } else {
    activeAccounts = typeof reads?.listActiveAccounts === "function" ? await reads.listActiveAccounts(env).catch(() => []) : [];
    categories = typeof reads?.listCategories === "function" ? await reads.listCategories(env).catch(() => []) : [];
  }

  if (!account) {
    account = pickVpbankAccount(activeAccounts, accountNumber);
  } else if (!account.image_url && activeAccounts.length) {
    const enriched = activeAccounts.find((a) => String(a.id) === String(account.id) || foldVietnameseText(a.name) === foldVietnameseText(account.name));
    if (enriched?.image_url) account = { ...account, image_url: enriched.image_url };
  }

  const matchedCategory = (categories || []).find(
    (cat) => foldVietnameseText(cat?.name || cat) === foldVietnameseText(DEFAULT_CATEGORY),
  );
  return {
    accountName: String(account?.name || DEFAULT_ACCOUNT).trim(),
    accountImageUrl: String(account?.image_url || "").trim(),
    categoryName: String(matchedCategory?.name || DEFAULT_CATEGORY).trim(),
  };
}

function submitToLedger(ledger, env, payload) {
  if (typeof ledger?.submitTransaction === "function") return ledger.submitTransaction(env, payload);
  if (typeof ledger?.executeOperation === "function") return ledger.executeOperation(env, "submit_finance_transaction", payload);
  if (typeof ledger?.submit === "function") return ledger.submit(env, payload);
  throw new Error("Ledger submit method is not configured");
}

function buildAutoInterestEmbed({ parsed, accountName, accountImageUrl, categoryName, txnId, idempotencyKey, updatedAccount }) {
  const ua = updatedAccount || null;
  const iconUrl = accountImageUrl || String(ua?.image_url || "").trim();
  const fields = [
    { name: "Số tiền", value: `**+${fmtVnd(parsed.amount)}**`, inline: true },
    { name: "Ngày lãi", value: `**${parsed.interest_date}**`, inline: true },
    { name: "Danh mục", value: categoryName, inline: true },
    { name: "UUID", value: `\`${txnId || "-"}\``, inline: false },
  ];
  if (ua && (ua.own_balance != null || ua.available_balance != null)) {
    const balanceLine = ua.own_balance != null
      ? `Riêng **${fmtVnd(ua.own_balance)}**${ua.yield_balance != null ? ` | Hũ **${fmtVnd(ua.yield_balance)}**` : ""} | Tổng **${fmtVnd(ua.available_balance ?? ua.own_balance)}**`
      : `Khả dụng **${fmtVnd(ua.available_balance)}**`;
    fields.push({ name: `Số dư mới (${ua.account_name || accountName})`, value: balanceLine, inline: false });
  }
  return buildEmbed({
    title: "✅ Tự động ghi lãi VPBank eKash",
    color: DISCORD_COLORS.success,
    author: { name: accountName, ...(iconUrl ? { icon_url: iconUrl } : {}) },
    fields,
    footer: `Idempotency: ${idempotencyKey}`,
    timestamp: true,
  });
}

export function createSamsungAutoInterestHandler({ config, ledger, reads, discordClient, observer } = {}) {
  return async function handleSamsungAutoInterest(request, env, url, cors = {}) {
    const startedAt = performance.now();
    const token = request.headers.get("X-Bridge-Token") || url?.searchParams?.get("token");
    const bridgeToken = typeof config?.bridgeToken === "function" ? config.bridgeToken(env) : "";
    if (!bridgeToken || token !== bridgeToken) {
      return jsonResponse({ error: "Unauthorized" }, 401, cors);
    }

    let body;
    try { body = await request.json(); } catch { return jsonResponse({ error_code: "INVALID_JSON" }, 400, cors); }

    const rawText = [body?.title, body?.text ?? body?.notification_text ?? body?.message]
      .map((part) => String(part ?? "").trim()).filter(Boolean).join(" ");

    const parsed = parseVpbankInterestNotification(rawText);
    if (!parsed) return jsonResponse({ status: "fallback_review", reason: "unrecognized_notification" }, 200, cors);
    if (!(parsed.amount > 0 && parsed.amount < MAX_AUTO_POST_AMOUNT)) {
      return jsonResponse({ status: "fallback_review", reason: "amount_out_of_auto_post_range", amount: parsed.amount, max_auto_post_amount: MAX_AUTO_POST_AMOUNT }, 200, cors);
    }

    const idempotencyKey = `vpb_interest_${parsed.interest_date}`;
    const { accountName, accountImageUrl, categoryName } = await resolveAccountAndCategory(env, reads, parsed.account_number);
    const notes = `Lãi sinh lời VPBank eKash ngày ${parsed.interest_date}${parsed.reference ? ` (${parsed.reference})` : ""}`;

    const result = await submitToLedger(ledger, env, {
      type: "income",
      account_name: accountName,
      amount: parsed.amount,
      category_name: categoryName,
      occurred_at: parsed.interest_date,
      notes,
      idempotency_key: idempotencyKey,
      confirm: true,
      sync_sheet: false,
    });

    const txnId = String(result?.id || result?.transaction?.id || "").trim();
    const isDuplicate = Boolean(result?.duplicate_skipped || result?.idempotent_replay || result?.replayed);
    const channelId = (typeof config?.discordChannelRecurringId === "function" ? config.discordChannelRecurringId(env) : "")
      || (typeof config?.discordChannelAlertsId === "function" ? config.discordChannelAlertsId(env) : "");

    let discordNotified = false;
    if (!isDuplicate && channelId && typeof discordClient?.sendChannelMessage === "function") {
      const embed = buildAutoInterestEmbed({
        parsed,
        accountName,
        accountImageUrl,
        categoryName,
        txnId,
        idempotencyKey,
        updatedAccount: result?.updated_account || result?.updated_accounts?.[0] || null,
      });
      const components = txnId ? buildUndoButton(txnId, { label: "Hoàn tác (Undo)", emoji: "↩️" }) : [];
      try {
        await discordClient.sendChannelMessage(env, channelId, { embeds: [embed], components });
        discordNotified = true;
      } catch (error) {
        observer?.failure?.({ route: "http", operation: "http_request", phase: "request", error, startedAt });
      }
    }

    return jsonResponse({
      status: isDuplicate ? "duplicate" : "posted",
      idempotency_key: idempotencyKey,
      parsed,
      transaction: result,
      discord_notified: discordNotified,
    }, 200, cors);
  };
}
