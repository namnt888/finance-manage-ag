/**
 * Purpose: Process Discord `/txn image` attachments into single or multi-transaction preview drafts using Vision OCR and prompt hints.
 * Owns: Attachment validation, base64 download, multi-txn/single-txn normalization and draft message rendering.
 * Dependencies: Injected finance reads, Vision parser, Discord embed/component builders and account/prompt resolvers.
 * Invariants: Read-only preview issuance only; never commits directly to Live DB without explicit button confirmation.
 */
import {
  DISCORD_COLORS,
  buildBatchDraftEmbed,
  buildDraftComponents,
  buildEmbed,
  buildTxnDraftEmbed,
  fmtVnd,
} from "./client.mjs";
import { foldVietnameseText } from "../core/text.mjs";
import { computeSmartShareAdvice } from "../finance/smart_share.mjs";
import { selectCurrentCycleCashbackRows } from "../finance/telegram_reads.mjs";
import {
  isEcommerceShop,
  parsePromptHints,
  resolveCategoryName,
  resolveImageAccount,
  resolvePersonName,
  resolveShopSource,
  stripPromptDirectives,
} from "../samsung/account_resolver.mjs";
import { fuzzyMatchAccount } from "./modal.mjs";

const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const RECENT_TXN_MAX_AGE_MS = 5 * 60 * 1000;
const RECENT_TXN_FUTURE_SKEW_MS = 30 * 1000;
const TXN_PROMPT_OPTION_KEYS = Object.freeze(["prompt", "note", "notes", "text", "description", "account", "person"]);

export function collectTxnPromptText(options = {}) {
  const parts = [];
  const seen = new Set();
  for (const key of TXN_PROMPT_OPTION_KEYS) {
    const val = String(options?.[key] ?? "").trim();
    if (!val) continue;
    const folded = foldVietnameseText(val);
    if (!folded || seen.has(folded)) continue;
    if (parts.some((existing) => foldVietnameseText(existing).includes(folded))) continue;
    seen.add(folded);
    parts.push(val);
  }
  return parts.join(" • ");
}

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

export function isImageAttachment(attachment) {
  if (!attachment || typeof attachment.url !== "string" || !/^https:\/\//i.test(attachment.url)) {
    return false;
  }
  const contentType = String(attachment.content_type || "").toLowerCase();
  if (contentType.startsWith("image/")) return true;
  const target = String(attachment.filename || attachment.url || "");
  return /\.(png|jpe?g|webp|gif|heic)(\?|$)/i.test(target);
}

export async function resolveRecentTxnContext(env, interaction, options = {}, {
  discordClient = null,
  maxAgeMs = RECENT_TXN_MAX_AGE_MS,
  limit = 5,
  nowMs = Date.now(),
} = {}) {
  const effectiveOptions = { ...(options || {}) };
  let attachment = null;
  if (effectiveOptions.image) {
    const attachmentId = String(effectiveOptions.image).trim();
    attachment = interaction?.data?.resolved?.attachments?.[attachmentId] || null;
    if (!isImageAttachment(attachment)) {
      return { options: effectiveOptions, attachment: null, invalidAttachment: true };
    }
  }

  const initialPromptText = collectTxnPromptText(effectiveOptions);
  const hasExplicitAmount = Number.isFinite(Number(effectiveOptions.amount)) && Number(effectiveOptions.amount) > 0;
  const needsPrompt = !initialPromptText;
  const needsImage = !attachment && !hasExplicitAmount;
  if (!needsPrompt && !needsImage) {
    return { options: effectiveOptions, attachment, invalidAttachment: false };
  }

  const channelId = String(interaction?.channel_id || "").trim();
  const userId = String(interaction?.member?.user?.id || interaction?.user?.id || "").trim();
  if (!channelId || !userId || typeof discordClient?.fetchRecentChannelMessages !== "function") {
    return { options: effectiveOptions, attachment, invalidAttachment: false };
  }

  const recentMessages = await discordClient.fetchRecentChannelMessages(env, channelId, limit);
  if (!Array.isArray(recentMessages) || !recentMessages.length) {
    return { options: effectiveOptions, attachment, invalidAttachment: false };
  }

  const sortedMessages = [...recentMessages].sort((a, b) => {
    const ta = Date.parse(a?.timestamp || "");
    const tb = Date.parse(b?.timestamp || "");
    if (!Number.isFinite(ta) && !Number.isFinite(tb)) return 0;
    if (!Number.isFinite(ta)) return 1;
    if (!Number.isFinite(tb)) return -1;
    return tb - ta;
  });

  let adoptedContent = "";
  let adoptedAttachment = null;
  for (const msg of sortedMessages) {
    if (!msg || String(msg.author?.id || "") !== userId || Boolean(msg.author?.bot)) continue;
    const msgTimeMs = Date.parse(msg.timestamp || "");
    if (!Number.isFinite(msgTimeMs)) continue;
    const ageMs = nowMs - msgTimeMs;
    if (ageMs < -RECENT_TXN_FUTURE_SKEW_MS || ageMs > maxAgeMs) continue;

    const content = String(msg.content || "").trim();
    const imgAtt = (Array.isArray(msg.attachments) ? msg.attachments : []).find((att) => isImageAttachment(att)) || null;
    if (!content && !imgAtt) continue;

    if (needsPrompt && !adoptedContent && content) adoptedContent = content;
    if (needsImage && !adoptedAttachment && imgAtt) adoptedAttachment = imgAtt;
    if ((!needsPrompt || adoptedContent) && (!needsImage || adoptedAttachment)) break;
  }

  if (needsPrompt && adoptedContent) effectiveOptions.prompt = adoptedContent;
  if (needsImage && adoptedAttachment) attachment = adoptedAttachment;

  return { options: effectiveOptions, attachment, invalidAttachment: false };
}

export function normalizeItemOccurredAt(rawOccurredAt, getVnDateParts) {
  const raw = String(rawOccurredAt || "").trim();
  if (!raw) return undefined;
  const hmMatch = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (hmMatch) {
    const hh = hmMatch[1].padStart(2, "0");
    const mm = hmMatch[2];
    const ss = hmMatch[3] || "00";
    const isoDate = typeof getVnDateParts === "function"
      ? getVnDateParts().isoDate
      : new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    return `${isoDate}T${hh}:${mm}:${ss}+07:00`;
  }
  return raw;
}

const CARD_CYCLE_CASHBACK_SQL = `SELECT c.account_id, c.account_name, c.cycle_tag, c.spent_amount, c.min_spend_required,
       c.est_cashback, c.max_cashback_cap, c.remaining_cb_cap,
       a.billing_day, a.cashback_type, a.type, a.is_active
FROM public.v_card_cycle_cashback c
LEFT JOIN public.accounts a ON a.id = c.account_id
WHERE c.cycle_tag IS NOT NULL AND COALESCE(a.is_active, 1) = 1
ORDER BY c.cycle_tag DESC, c.account_name`;

export async function resolveDraftSmartShareAdvice(env, {
  reads = null,
  queryPrimary = null,
  accounts = [],
  draft = null,
  items = null,
  nowIso = undefined,
} = {}) {
  const list = Array.isArray(items) && items.length ? items : null;
  const first = list ? (list[0] || {}) : (draft || {});
  const accountName = String(first.account_name || "").trim();
  const personName = String(
    first.person_name
    || (list ? list.find((it) => it?.person_name)?.person_name : "")
    || "",
  ).trim();
  const amount = list
    ? list.reduce((sum, it) => sum + Number(it?.amount || 0), 0)
    : Number(first.amount || 0);
  const shareFixed = list
    ? list.reduce((sum, it) => sum + Number(it?.cashback_share_fixed || 0), 0)
    : Number(first.cashback_share_fixed || 0);
  const sharePercent = shareFixed > 0
    ? 0
    : Number(
      first.cashback_share_percent
      ?? (list ? list.find((it) => Number(it?.cashback_share_percent) > 0)?.cashback_share_percent : 0)
      ?? 0,
    );

  if (!accountName || !personName || !(amount > 0) || !(sharePercent > 0 || shareFixed > 0)) {
    return null;
  }

  const targetFolded = foldVietnameseText(accountName);
  const matchedAccount = (Array.isArray(accounts) ? accounts : []).find(
    (acc) => acc && foldVietnameseText(acc.name || acc.account_name) === targetFolded,
  );
  if (matchedAccount && String(matchedAccount.type || "").toLowerCase() !== "credit_card") {
    return null;
  }

  let rows = null;
  if (typeof reads?.listCardCycleCashback === "function") {
    rows = await reads.listCardCycleCashback(env, { nowIso }).catch(() => null);
  } else if (typeof queryPrimary === "function") {
    rows = await queryPrimary(env, CARD_CYCLE_CASHBACK_SQL).catch(() => null);
  }
  if (!Array.isArray(rows) || !rows.length) return null;

  const currentRows = selectCurrentCycleCashbackRows(rows, { nowIso });
  const cardCashbackRow = currentRows.find(
    (row) => row && foldVietnameseText(row.account_name || row.card_name) === targetFolded,
  );
  if (!cardCashbackRow) return null;

  return computeSmartShareAdvice({
    amount,
    sharePercent,
    shareFixed,
    cardCashbackRow,
    allCardCashbackRows: currentRows,
  });
}

export function applySmartShareToPending(pending, advice) {
  const smartFixed = Math.max(0, Math.round(Number(advice?.smart_fixed_share ?? 0)));
  if (pending?.type === "submit_batch") {
    const baseItems = Array.isArray(pending?.args?.transactions) ? pending.args.transactions : [];
    const totalAmt = baseItems.reduce((sum, it) => sum + Math.max(0, Number(it?.amount || 0)), 0);
    let remaining = smartFixed;
    const items = baseItems.map((item, idx) => {
      const { idempotency_key: _k, final_price: _fp, ...rest } = item || {};
      const itemAmt = Math.max(0, Number(rest.amount || 0));
      const share = idx === baseItems.length - 1
        ? remaining
        : (totalAmt > 0 ? Math.min(remaining, Math.round((smartFixed * itemAmt) / totalAmt)) : 0);
      remaining = Math.max(0, remaining - share);
      return { ...rest, cashback_share_fixed: share, cashback_share_percent: 0 };
    });
    return { approvalType: "submit_batch", items, awaitingAccount: !items.every((it) => String(it.account_name || "").trim()) };
  }
  const { idempotency_key: _k, final_price: _fp, ...baseDraft } = pending?.draft || {};
  const draft = { ...baseDraft, cashback_share_fixed: smartFixed, cashback_share_percent: 0 };
  return { approvalType: "submit_draft", draft, awaitingAccount: !String(draft.account_name || "").trim() };
}

export function appendVolunteerTag(notes) {
  const base = String(notes || "").trim();
  if (/\[volunteer\]/i.test(base)) return base;
  return base ? `${base} [volunteer]` : "[volunteer]";
}

export function applyVolunteerShareToPending(pending) {
  if (pending?.type === "submit_batch") {
    const baseItems = Array.isArray(pending?.args?.transactions) ? pending.args.transactions : [];
    const items = baseItems.map((item) => {
      const { idempotency_key: _k, ...rest } = item || {};
      return { ...rest, volunteer_share: true, notes: appendVolunteerTag(rest.notes) };
    });
    return { approvalType: "submit_batch", items, awaitingAccount: !items.every((it) => String(it.account_name || "").trim()) };
  }
  const { idempotency_key: _k, ...baseDraft } = pending?.draft || {};
  const draft = { ...baseDraft, volunteer_share: true, notes: appendVolunteerTag(baseDraft.notes) };
  return { approvalType: "submit_draft", draft, awaitingAccount: !String(draft.account_name || "").trim() };
}

export function renderDraftMessage({
  pending,
  draft,
  vision = null,
  warning = null,
  imageUrl = "",
  userPrompt = "",
  accounts = [],
  categories = [],
  people = [],
  smartShareAdvice = null,
}) {
  const effectiveDraft = pending?.draft || draft || {};
  const tx = pending?.reviewed?.transaction || effectiveDraft;
  const awaitingAccountChoice = Boolean(pending?.awaitingAccountChoice);
  const resolvedImageUrl = imageUrl || pending?.imageUrl || "";
  const resolvedPrompt = userPrompt || pending?.userPrompt || "";
  const resolvedAdvice = smartShareAdvice || pending?.smartShareAdvice || null;
  const volunteerConfirmed = Boolean(pending?.volunteer_share || pending?.volunteerConfirmed || effectiveDraft?.volunteer_share);
  const includeSmartShare = Boolean(
    resolvedAdvice
    && (resolvedAdvice.cap_hit || resolvedAdvice.severity === "loss")
    && !pending?.smartShareApplied,
  );
  const includeVolunteerShare = Boolean(
    resolvedAdvice
    && resolvedAdvice.severity === "loss"
    && !volunteerConfirmed
    && !pending?.smartShareApplied,
  );
  const displayDraft = awaitingAccountChoice && !effectiveDraft.account_name
    ? { ...effectiveDraft, account_name: "(chưa khớp Live DB)" }
    : effectiveDraft;
  return {
    embeds: [
      buildTxnDraftEmbed({
        draft: displayDraft,
        preview: awaitingAccountChoice ? null : pending?.reviewed,
        approvalId: pending?.id || "",
        vision: vision || pending?.vision || null,
        warning,
        imageUrl: resolvedImageUrl,
        userPrompt: resolvedPrompt,
        people,
        accounts,
        smartShareAdvice: resolvedAdvice,
        volunteerConfirmed,
      }),
    ],
    components: pending?.id
      ? buildDraftComponents(pending.id, {
        prefix: "discord_draft",
        accounts,
        categories,
        selectedAccountName: awaitingAccountChoice ? "" : (tx.account_name || effectiveDraft.account_name || ""),
        selectedCategoryName: tx.category_name || effectiveDraft.category_name || "",
        type: tx.type || effectiveDraft.type || "expense",
        confirmDisabled: awaitingAccountChoice,
        includeSmartShare,
        includeVolunteerShare,
      })
      : [],
  };
}

export function renderBatchDraftMessage({
  pending,
  items,
  vision = null,
  warning = null,
  imageUrl = "",
  userPrompt = "",
  accounts = [],
  categories = [],
  people = [],
  smartShareAdvice = null,
}) {
  const effectiveItems = pending?.args?.transactions || items || [];
  const first = effectiveItems[0] || {};
  const awaitingAccountChoice = Boolean(pending?.awaitingAccountChoice);
  const resolvedImageUrl = imageUrl || pending?.imageUrl || "";
  const resolvedPrompt = userPrompt || pending?.userPrompt || "";
  const resolvedAdvice = smartShareAdvice || pending?.smartShareAdvice || null;
  const volunteerConfirmed = Boolean(pending?.volunteer_share || pending?.volunteerConfirmed || first?.volunteer_share);
  const includeSmartShare = Boolean(
    resolvedAdvice
    && (resolvedAdvice.cap_hit || resolvedAdvice.severity === "loss")
    && !pending?.smartShareApplied,
  );
  const includeVolunteerShare = Boolean(
    resolvedAdvice
    && resolvedAdvice.severity === "loss"
    && !volunteerConfirmed
    && !pending?.smartShareApplied,
  );
  const displayItems = awaitingAccountChoice
    ? effectiveItems.map((item) => ({ ...item, account_name: item.account_name || "(chưa khớp Live DB)" }))
    : effectiveItems;
  return {
    embeds: [
      buildBatchDraftEmbed({
        items: displayItems,
        approvalId: pending?.id || "",
        vision: vision || pending?.vision || null,
        warning,
        imageUrl: resolvedImageUrl,
        userPrompt: resolvedPrompt,
        people,
        accounts,
        smartShareAdvice: resolvedAdvice,
        volunteerConfirmed,
      }),
    ],
    components: pending?.id
      ? buildDraftComponents(pending.id, {
        prefix: "discord_batch",
        accounts,
        categories,
        selectedAccountName: awaitingAccountChoice ? "" : (first.account_name || ""),
        selectedCategoryName: first.category_name || "",
        type: first.type || "expense",
        confirmLabel: `Xác nhận lưu ${effectiveItems.length} đơn`,
        cancelLabel: "Hủy",
        cancelEmoji: "❌",
        confirmDisabled: awaitingAccountChoice,
        includeSmartShare,
        includeVolunteerShare,
      })
      : [],
  };
}

export function createDiscordImageTxnProcessor({
  reads,
  parseImageDraft,
  fetchApi = globalThis.fetch,
  getVnDateParts,
  loadActiveAccounts,
  loadCategories,
  loadActivePeople,
  issueDraftPayload,
  issueBatchDraftPayload,
}) {
  return async function processImageAttachmentTxn(env, interaction, options, attachment) {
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

    const noteHint = collectTxnPromptText(options);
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
            description: `${noteHint ? `💬 Prompt: ${noteHint}\n` : ""}Hệ thống nhận diện đây là ảnh chụp số dư, không tạo giao dịch ghi sổ.`,
            color: DISCORD_COLORS.info,
            fields,
            thumbnail: attachment.url ? { url: attachment.url } : undefined,
            footer: snapFooter,
            timestamp: true,
          }),
        ],
      };
    }

    const [activeAccounts, categories, activePeople] = await Promise.all([
      loadActiveAccounts(env),
      loadCategories(env),
      loadActivePeople(env),
    ]);
    const promptHints = parsePromptHints(noteHint, activeAccounts, activePeople);
    const rawOptionAccount = String(options.account || "").trim();
    const matchedOptionAccount = rawOptionAccount
      ? fuzzyMatchAccount(rawOptionAccount, activeAccounts)
      : null;
    const effectiveExplicitAccount = String(
      matchedOptionAccount
      || promptHints.account_name
      || (!activeAccounts.length ? rawOptionAccount : ""),
    ).trim();
    const rawOptionPerson = String(options.person || "").trim();
    const matchedOptionPerson = rawOptionPerson
      ? resolvePersonName(rawOptionPerson, activePeople)
      : "";
    const effectiveOptionPerson = matchedOptionPerson && matchedOptionPerson !== rawOptionPerson
      ? matchedOptionPerson
      : (promptHints.person_name || matchedOptionPerson);

    const rawTxnList = Array.isArray(parsed?.transactions)
      ? parsed.transactions.filter((item) => item && Number.isFinite(Number(item.amount)) && Number(item.amount) > 0)
      : [];
    if (rawTxnList.length > 1) {
      const batchContextText = [
        parsed?.account_name,
        parsed?.shop_source,
        parsed?.notes,
        parsed?.raw_text,
        ...rawTxnList.map((item) => [item.notes, item.shop_source].filter(Boolean).join(" ")),
        noteHint,
      ].filter(Boolean).join(" ");
      const defaultType = String(options.type || parsed?.type || rawTxnList[0]?.type || "expense").trim().toLowerCase();
      const normalizedDefaultType = ["expense", "income", "transfer"].includes(defaultType) ? defaultType : "expense";

      const resolvedAcc = await resolveImageAccount(env, {
        reads,
        parsed,
        explicitAccount: effectiveExplicitAccount,
        noteHint,
        type: normalizedDefaultType,
        contextText: batchContextText,
      });
      const accountName = resolvedAcc.accountName;

      const batchItems = rawTxnList.map((item) => {
        const rawItemType = String(options.type || item.type || parsed?.type || normalizedDefaultType).trim().toLowerCase();
        const itemType = ["expense", "income", "transfer"].includes(rawItemType) ? rawItemType : "expense";
        const rawItemPerson = String(effectiveOptionPerson || item.person_name || parsed?.person_name || "").trim();
        const itemPerson = (rawItemPerson ? resolvePersonName(rawItemPerson, activePeople) : "") || undefined;
        const itemShopText = [item.notes, item.shop_source, parsed?.shop_source, parsed?.raw_text, noteHint].filter(Boolean).join(" ");
        const itemShopSource = resolveShopSource(itemShopText, item.shop_source || parsed?.shop_source || "", activeAccounts);
        const cleanedItemNote = stripPromptDirectives(item.notes || "", {
          accountName,
          personName: itemPerson,
          accounts: activeAccounts,
          people: activePeople,
        });
        const itemNotes = String(cleanedItemNote || itemShopSource || "Giao dịch từ ảnh bill").trim();
        const itemContext = [itemNotes, itemShopSource, item.category_name, noteHint].filter(Boolean).join(" ");
        const rawItemCategory = String(
          options.category
          || item.category_name
          || parsed?.category_name
          || (itemType === "expense" && isEcommerceShop(itemShopSource) ? "Online Shopping" : ""),
        ).trim();
        const itemCategory = resolveCategoryName(
          rawItemCategory,
          itemType,
          categories,
          itemContext,
        ) || undefined;
        const rawCb = promptHints.cashback_share_percent
          ?? (Number(item.cashback_share_percent) > 0 ? Number(item.cashback_share_percent) : null)
          ?? (Number(parsed?.cashback_share_percent) > 0 ? Number(parsed.cashback_share_percent) : null);
        const itemSubtype = promptHints.subtype || item.subtype || parsed?.subtype || (itemPerson ? "lent" : undefined);
        const itemOccurredAt = normalizeItemOccurredAt(item.occurred_at || parsed?.occurred_at, getVnDateParts);
        return {
          type: itemType,
          amount: Math.round(Number(item.amount)),
          account_name: accountName,
          notes: itemNotes,
          ...(itemCategory ? { category_name: itemCategory } : {}),
          ...(itemPerson ? { person_name: itemPerson, is_sync_sheet: promptHints.is_sync_sheet || true } : {}),
          ...(itemSubtype ? { subtype: itemSubtype } : {}),
          ...(Number.isFinite(rawCb) && rawCb > 0 ? { cashback_share_percent: rawCb } : {}),
          ...(itemOccurredAt ? { occurred_at: itemOccurredAt } : {}),
          ...(itemShopSource ? { shop_source: itemShopSource } : {}),
        };
      });

      if (!accountName) {
        const rawHint = parsed?.account_name ? ` (Vision đọc: \`${parsed.account_name}\`)` : "";
        const stkHint = resolvedAcc.stkCandidates.length ? ` • STK: \`${resolvedAcc.stkCandidates.join(", ")}\`` : "";
        return await issueBatchDraftPayload(env, interaction, batchItems, {
          vision: visionMeta,
          imageUrl: attachment.url,
          userPrompt: noteHint,
          awaitingAccountChoice: true,
          warning: `Chưa xác định được tài khoản trong Live DB${rawHint}${stkHint}. Hãy chọn tài khoản ở menu bên dưới để xác nhận lưu.`,
          accounts: activeAccounts,
          categories,
          people: activePeople,
        });
      }

      try {
        return await issueBatchDraftPayload(env, interaction, batchItems, {
          vision: visionMeta,
          imageUrl: attachment.url,
          userPrompt: noteHint,
          accounts: activeAccounts,
          categories,
          people: activePeople,
        });
      } catch (error) {
        if (isAccountNotFoundError(error)) {
          return await issueBatchDraftPayload(env, interaction, batchItems.map((it) => ({ ...it, account_name: "" })), {
            vision: visionMeta,
            imageUrl: attachment.url,
            userPrompt: noteHint,
            awaitingAccountChoice: true,
            warning: `Tài khoản \`${accountName}\` không khớp Live DB. Hãy chọn tài khoản ở menu bên dưới để xác nhận lưu.`,
            accounts: activeAccounts,
            categories,
            people: activePeople,
          });
        }
        throw error;
      }
    }

    const overrideAmount = options.amount != null ? Number(options.amount) : NaN;
    const rawAmount = Number.isFinite(overrideAmount) && overrideAmount > 0 ? overrideAmount : Number(parsed?.amount);
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount) : 0;
    const explicitNote = String(options.note || options.prompt || options.notes || options.text || options.description || "").trim();
    const contextText = [parsed?.account_name, parsed?.shop_source, parsed?.notes, parsed?.raw_text, noteHint].filter(Boolean).join(" ");
    const foldedContext = foldVietnameseText(contextText);
    const inferredType = options.type
      || parsed?.type
      || (/(tra lai|lai ngay|nhan tien|hoan tien)/.test(foldedContext) ? "income" : "expense");
    const type = String(inferredType || "expense").trim().toLowerCase();
    const normalizedType = ["expense", "income", "transfer"].includes(type) ? type : "expense";
    const targetAccountName = String(options.target_account || parsed?.target_account_name || "").trim() || undefined;
    const rawPerson = String(effectiveOptionPerson || parsed?.person_name || "").trim();
    const personName = (rawPerson ? resolvePersonName(rawPerson, activePeople) : "") || undefined;
    const cbPercent = promptHints.cashback_share_percent
      ?? (Number(parsed?.cashback_share_percent) > 0 ? Number(parsed.cashback_share_percent) : null);
    const subtype = promptHints.subtype || parsed?.subtype || (personName ? "lent" : undefined);
    const occurredAt = normalizeItemOccurredAt(parsed?.occurred_at, getVnDateParts);

    const resolvedAcc = await resolveImageAccount(env, {
      reads,
      parsed,
      explicitAccount: effectiveExplicitAccount,
      noteHint,
      type: normalizedType,
      contextText,
    });
    const accountName = resolvedAcc.accountName;
    const shopSource = resolveShopSource(
      [parsed?.shop_source, parsed?.notes, parsed?.raw_text, noteHint].filter(Boolean).join(" "),
      parsed?.shop_source || "",
      activeAccounts,
    );
    const cleanedVisionNote = stripPromptDirectives(parsed?.notes || "", {
      accountName,
      personName,
      accounts: activeAccounts,
      people: activePeople,
    });
    const cleanedPromptNote = stripPromptDirectives(explicitNote, {
      accountName,
      personName,
      accounts: activeAccounts,
      people: activePeople,
    });
    // Prefer Vision's clean merchant/description note over user prompt directives.
    const notes = String(cleanedVisionNote || cleanedPromptNote || shopSource || "Giao dịch từ ảnh bill").trim();
    const rawCategoryName = String(
      options.category
      || parsed?.category_name
      || (normalizedType === "expense" && isEcommerceShop(shopSource) ? "Online Shopping" : "")
      || (normalizedType === "income" && /(tra lai|lai ngay|ekash|sinh loi)/.test(foldedContext) ? "Interest & Yield" : ""),
    ).trim();
    const categoryName = resolveCategoryName(
      rawCategoryName,
      normalizedType,
      categories,
      [shopSource, notes, contextText].filter(Boolean).join(" "),
    ) || undefined;

    if (!amount) {
      return {
        embeds: [
          buildEmbed({
            title: "⚠️ Chưa đủ thông tin từ ảnh",
            description: `${noteHint ? `💬 Prompt: ${noteHint}\n` : ""}AI Vision chưa bóc tách được \`amount\`. Bạn có thể chạy lại \`/txn\` kèm ảnh và bổ sung \`amount\`.`,
            color: DISCORD_COLORS.warning,
            fields: [
              { name: "Số tiền đọc được", value: "(chưa rõ)", inline: true },
              { name: "Tài khoản đọc được", value: accountName || parsed?.account_name || "(chưa rõ)", inline: true },
              { name: "Ghi chú", value: notes || "-", inline: false },
            ],
            thumbnail: attachment.url ? { url: attachment.url } : undefined,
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
      ...(personName ? { person_name: personName, is_sync_sheet: promptHints.is_sync_sheet || true } : {}),
      ...(Number.isFinite(cbPercent) && cbPercent > 0 ? { cashback_share_percent: cbPercent } : {}),
      ...(occurredAt ? { occurred_at: occurredAt } : {}),
      ...(shopSource ? { shop_source: shopSource } : {}),
      ...(subtype ? { subtype } : {}),
    };

    if (!accountName) {
      const rawHint = parsed?.account_name ? ` (Vision đọc: \`${parsed.account_name}\`)` : "";
      const stkHint = resolvedAcc.stkCandidates.length ? ` • STK: \`${resolvedAcc.stkCandidates.join(", ")}\`` : "";
      return await issueDraftPayload(env, interaction, draft, {
        vision: visionMeta,
        imageUrl: attachment.url,
        userPrompt: noteHint,
        awaitingAccountChoice: true,
        warning: `Chưa xác định được tài khoản trong Live DB${rawHint}${stkHint}. Hãy chọn tài khoản ở menu bên dưới để xác nhận lưu.`,
        accounts: activeAccounts,
        categories,
        people: activePeople,
      });
    }

    try {
      return await issueDraftPayload(env, interaction, draft, {
        vision: visionMeta,
        imageUrl: attachment.url,
        userPrompt: noteHint,
        accounts: activeAccounts,
        categories,
        people: activePeople,
      });
    } catch (error) {
      if (isAccountNotFoundError(error)) {
        return await issueDraftPayload(env, interaction, { ...draft, account_name: "" }, {
          vision: visionMeta,
          imageUrl: attachment.url,
          userPrompt: noteHint,
          awaitingAccountChoice: true,
          warning: `Tài khoản \`${accountName}\` không khớp Live DB. Hãy chọn tài khoản ở menu bên dưới để xác nhận lưu.`,
          accounts: activeAccounts,
          categories,
          people: activePeople,
        });
      }
      throw error;
    }
  };
}
