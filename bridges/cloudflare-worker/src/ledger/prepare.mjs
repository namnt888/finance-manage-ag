/**
 * Purpose: Resolve ledger references and prepare SQL without executing it.
 * Owns: Single/batch lookup, leg preparation and sanitized previews.
 * Dependencies: Injected reads, normalization, UUID generator and core date/category helpers.
 * Invariants: Read-only, including previews; IDs in a preview are not receipts.
 */
import { BridgeError, PublicError } from "../core/errors.mjs";
import { computeCycleTagJs } from "../core/dates.mjs";
import { isYieldPocket } from "../core/accounts.mjs";
import { inferCategoryName } from "./category.mjs";

// Only server-owned templates are executable; a signed preview carries template names and bound values, never SQL.
const INSERTS = Object.freeze({
  yield_out: `INSERT INTO public.transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, persisted_cycle_tag, idempotency_key)
                VALUES ($1, $2, $2, 'expense', $3, $4, $5, $6, 'posted', $7, $8)`,
  yield_in: `INSERT INTO public.transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, persisted_cycle_tag, idempotency_key)
                VALUES ($1, $2, $2, 'income', $3, $4, $5, $6, 'posted', $7, $8)`,
  transfer_in: `INSERT INTO public.transactions (
                id, amount, final_price, type, subtype, account_id, from_account_id, person_id, shop_id, shop_source,
                occurred_at, notes, status, persisted_cycle_tag, debt_cycle_tag,
                cashback_share_percent, cashback_share_fixed, is_sync_sheet, category_id, idempotency_key
              ) VALUES ($1, $2, $2, 'income', $3, $4, $5, $6, $7, $8, $9, $10, 'posted', $11, $12, $13, $14, $15, $16, $17)`,
  transfer_out: `INSERT INTO public.transactions (
                id, amount, final_price, type, subtype, account_id, from_account_id, person_id, shop_id, shop_source,
                occurred_at, notes, status, persisted_cycle_tag, debt_cycle_tag,
                cashback_share_percent, cashback_share_fixed, is_sync_sheet, category_id, idempotency_key
              ) VALUES ($1, $2, $2, 'expense', $3, $4, $5, $6, $7, $8, $9, $10, 'posted', $11, $12, $13, $14, $15, $16, $17)`,
  ordinary: `INSERT INTO public.transactions (
              id, amount, final_price, type, subtype, account_id, person_id, shop_id, shop_source,
              occurred_at, notes, status, persisted_cycle_tag, debt_cycle_tag,
              cashback_share_percent, cashback_share_fixed, is_sync_sheet, category_id, idempotency_key,
              settlement_stage, confirmed_paid_at, settlement_ref
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'posted', $12, $13, $14, $15, $16, $17, $18,
              $19, CASE WHEN $19 = 'confirmed_paid' THEN NOW() ELSE NULL END, $20)`,
});

export function packPrepared({ statements, ...receipt }) {
  return { ...receipt, preparation_version: 2, legs: statements.map(({ sql, params }) => {
    const kind = Object.keys(INSERTS).find((name) => INSERTS[name] === sql);
    if (!kind) throw new PublicError("Unknown prepared ledger statement");
    return { kind, params };
  }) };
}

// One-based bind positions in the server's INSERT templates above. Recover these from
// *every* signed leg, including the pocket, parent and Internal Transfer category.
const yieldRefs = { accounts: [3], categories: [4] };
const transferRefs = { accounts: [4, 5], people: [6], shops: [7], categories: [16] };
const legRefs = {
  ordinary: { accounts: [6], people: [7], shops: [8], categories: [17] },
  transfer_in: transferRefs, transfer_out: transferRefs, yield_out: yieldRefs, yield_in: yieldRefs,
};

export function unpackPrepared({ legs, preparation_version, ...receipt }) {
  if (preparation_version !== 2 && legs.some((leg) => leg.kind === "yield_out" || leg.kind === "yield_in")) {
    throw new BridgeError("YIELD_WITHDRAWAL_REQUIRED", "This preview uses the old yield workflow. Create a new transfer preview and record the external expense separately.");
  }
  const refs = new Map();
  const statements = legs.map(({ kind, params }) => {
    if (!Object.hasOwn(INSERTS, kind)) throw new PublicError("Unknown signed ledger leg");
    for (const [table, positions] of Object.entries(legRefs[kind])) {
      if (!refs.has(table)) refs.set(table, new Set());
      for (const pos of positions) {
        if (params[pos - 1] != null) refs.get(table).add(params[pos - 1]);
      }
    }
    return { sql: INSERTS[kind], params };
  });
  const params = [];
  const checks = Array.from(refs).flatMap(([table, ids]) => Array.from(ids, id =>
    `EXISTS (SELECT 1 FROM public.${table} WHERE id=$${params.push(id)})`));
  // SQLite's CASE is lazy. An invalid JSON path raises a statement error, rolling back
  // the entire batch on both D1 and libSQL, including earlier items and any fence.
  const reference_check = {
    sql: `SELECT CASE WHEN ${checks.join(" AND ")} THEN 1 ELSE json_extract('{}', 'FROZEN_REFERENCE_MISSING') END`,
    params,
  };
  const pocket = legs.find(leg => leg.kind === "yield_out");
  return { ...receipt, statements, reference_check,
    summary_targets: { ...receipt.summary_targets, source: pocket?.params[2] ?? receipt.summary_targets.account } };
}

export function createPreparation({ queryNeon, normalizeOccurredAt, foldVietnameseText, uuid }) {
  async function loadBatchLookup(env) {
    const [accounts, people, categories, shops] = await Promise.all([
      queryNeon(env, "SELECT id, name, type, parent_id, billing_day FROM public.accounts"),
      queryNeon(env, "SELECT id, name, label FROM public.people"),
      queryNeon(env, "SELECT id, name, code FROM public.categories"),
      queryNeon(env, "SELECT id, name FROM public.shops"),
    ]);
    return {
      accountsByName: new Map(accounts.map((row) => [String(row.name).trim().toLowerCase(), row])),
      accountsById: new Map(accounts.map((row) => [String(row.id), row])),
      people,
      categoriesByName: new Map(categories.map((row) => [String(row.name).trim().toLowerCase(), row])),
      categoriesByCode: new Map(categories.filter((row) => row.code).map((row) => [String(row.code).trim().toLowerCase(), row])),
      shopsByName: new Map(shops.map((row) => [String(row.name).trim().toLowerCase(), row])),
    };
  }

  async function prepareParsedTxnToSqlite(env, parsed, lookup = null) {
    const txnId = uuid();
    const idempotencyKey = String(parsed.idempotency_key || "").trim() || null;
    const accountName = String(parsed.account_name || "").trim().toLowerCase();
    const acctRows = lookup
      ? [lookup.accountsByName.get(accountName)].filter(Boolean)
      : await queryNeon(env, "SELECT id, name, type, parent_id, billing_day FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [parsed.account_name]);
    if (!acctRows.length) throw new PublicError(`Account not found: ${parsed.account_name}`);
    let execAcct = acctRows[0];
    const amount = Math.abs(Number(parsed.amount || 0));
    const txnType = String(parsed.type || "expense").toLowerCase();
    const occurredAt = normalizeOccurredAt(parsed.occurred_at);
    const notes = String(parsed.notes || "Auto-submitted via Online Bridge").trim();
    const statements = [];

    if (isYieldPocket(execAcct) && txnType === "expense") {
      throw new BridgeError("YIELD_WITHDRAWAL_REQUIRED", "Transfer from the yield pocket to its parent first, then preview the external expense separately.");
    }
    if (execAcct.parent_id && execAcct.type !== "credit_card" && txnType === "expense") {
      const pRows = lookup
        ? [lookup.accountsById.get(String(execAcct.parent_id))].filter(Boolean)
        : await queryNeon(env, "SELECT id, name, type, billing_day FROM public.accounts WHERE id = $1 LIMIT 1", [execAcct.parent_id]);
      if (pRows.length) {
        const parentAcct = pRows[0];
        const xferCat = lookup
          ? [lookup.categoriesByName.get("internal transfer")].filter(Boolean)
          : await queryNeon(env, "SELECT id FROM public.categories WHERE LOWER(name) = 'internal transfer' LIMIT 1");
        const xferCatId = xferCat[0]?.id || null;
        if (!xferCatId) throw new BridgeError("CATEGORY_NOT_FOUND", "Category not found: Internal Transfer");
        const cycNow = computeCycleTagJs(occurredAt, null);
        statements.push(
          {
            sql: INSERTS.yield_out,
            params: [uuid(), amount, execAcct.id, xferCatId, occurredAt, `Rút ${execAcct.name} -> ${parentAcct.name} (${notes}) [txn:${txnId}]`, cycNow, idempotencyKey ? `${idempotencyKey}:yield-out` : null],
          },
          {
            sql: INSERTS.yield_in,
            params: [uuid(), amount, parentAcct.id, xferCatId, occurredAt, `Từ ${execAcct.name} chuyển sang (${notes}) [txn:${txnId}]`, cycNow, idempotencyKey ? `${idempotencyKey}:yield-in` : null],
          },
        );
        execAcct = parentAcct;
      }
    }

    let personId = null;
    if (parsed.person_name) {
      const personKey = String(parsed.person_name).trim();
      const personFold = foldVietnameseText(personKey);
      const pRows = lookup
        ? [lookup.people.find((person) =>
            foldVietnameseText(person.name) === personFold
            || foldVietnameseText(person.label || "") === personFold)].filter(Boolean)
        : await queryNeon(
            env,
            `SELECT id FROM public.people
           WHERE LOWER(name) = LOWER(TRIM($1))
              OR LOWER(COALESCE(label,'')) = LOWER(TRIM($1))
              OR LOWER(name) = $2
              OR LOWER(COALESCE(label,'')) = $2
           LIMIT 1`,
            [personKey, personFold]
          );
      if (pRows.length) personId = pRows[0].id;
    }
    let shopId = null;
    if (parsed.shop_source) {
      const shopKey = String(parsed.shop_source).trim().toLowerCase();
      const sRows = lookup
        ? [lookup.shopsByName.get(shopKey)].filter(Boolean)
        : await queryNeon(env, "SELECT id FROM public.shops WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [parsed.shop_source]);
      if (sRows.length) shopId = sRows[0].id;
    }

    const persistedCycle = parsed.persisted_cycle_tag || computeCycleTagJs(occurredAt, execAcct.type === "credit_card" ? execAcct.billing_day : null);
    const debtCycle = parsed.debt_cycle_tag || (personId ? persistedCycle : null);
    const sharePct = Number(parsed.cashback_share_percent || 0);
    const shareFix = Number(parsed.cashback_share_fixed || 0);
    const finalPrice = parsed.final_price !== undefined && parsed.final_price !== null
      ? Math.max(0, Math.round(Number(parsed.final_price)))
      : Math.max(0, Math.round(amount - (amount * sharePct / 100) - shareFix));
    const categoryName = inferCategoryName(parsed);
    const categoryKey = String(categoryName).trim().toLowerCase();
    const categoryRows = lookup
      ? [lookup.categoriesByName.get(categoryKey) || lookup.categoriesByCode.get(categoryKey)].filter(Boolean)
      : await queryNeon(
          env,
          `SELECT id, name FROM public.categories
         WHERE LOWER(name) = LOWER(TRIM($1)) OR LOWER(COALESCE(code, '')) = LOWER(TRIM($1))
         LIMIT 1`,
          [categoryName]
        );
    if (!categoryRows[0]?.id) throw new BridgeError("CATEGORY_NOT_FOUND", `Category not found: ${categoryName}`);
    const isCreditPay = txnType === "income" && execAcct.type === "credit_card"
      && [categoryRows[0].code, categoryRows[0].name, categoryKey]
        .some((value) => ["credit pay", "credit_pay"].includes(String(value || "").trim().toLowerCase()));
    const requestedStage = parsed.settlement_stage;
    if (requestedStage !== undefined && (!isCreditPay || !["disbursed_pending_paid", "confirmed_paid"].includes(requestedStage))) {
      throw new BridgeError("VALIDATION_ERROR", "settlement_stage applies only to Credit Pay card income and must be disbursed_pending_paid or confirmed_paid");
    }
    if (parsed.settlement_ref != null && (!isCreditPay || typeof parsed.settlement_ref !== "string" || parsed.settlement_ref.length > 500)) {
      throw new BridgeError("VALIDATION_ERROR", "settlement_ref applies only to Credit Pay card income and must be at most 500 characters");
    }
    const settlementStage = isCreditPay ? (requestedStage || "disbursed_pending_paid") : "none";
    let pairedTxnId = null;
    let targetAccount = null;
    if (txnType === "transfer") {
      const targetName = String(parsed.target_account_name || "").trim();
      const targetId = String(parsed.to_account_id || "").trim();
      if (!targetName && !targetId) {
        throw new BridgeError("VALIDATION_ERROR", "transfer requires target_account_name or to_account_id");
      }
      const targetRows = lookup
        ? [
            targetId
              ? lookup.accountsById.get(targetId)
              : lookup.accountsByName.get(targetName.toLowerCase()),
          ].filter(Boolean)
        : await queryNeon(
            env,
            targetId
              ? "SELECT id, name, type, parent_id, billing_day FROM public.accounts WHERE id = $1 LIMIT 1"
              : "SELECT id, name, type, parent_id, billing_day FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1",
            [targetId || targetName],
          );
      if (!targetRows.length) {
        throw new BridgeError("ACCOUNT_NOT_FOUND", `Target account not found: ${targetId || targetName}`);
      }
      targetAccount = targetRows[0];
      if (String(targetAccount.id) === String(execAcct.id)) {
        throw new BridgeError("VALIDATION_ERROR", "transfer source and target accounts must be different");
      }
      const categoryKey = `${String(categoryRows[0].name || "").trim().toLowerCase()} ${String(categoryRows[0].code || "").trim().toLowerCase()}`;
      if (!categoryKey.includes("internal transfer")) {
        throw new BridgeError("VALIDATION_ERROR", "transfer category_name must be Internal Transfer");
      }
      pairedTxnId = uuid();
      statements.push(
        {
          sql: INSERTS.transfer_in,
          params: [
            pairedTxnId, amount, parsed.subtype || null, targetAccount.id, execAcct.id,
            personId, shopId, parsed.shop_source || null, occurredAt,
            `Từ ${execAcct.name} chuyển sang (${notes}) [txn:${txnId}]`,
            persistedCycle, debtCycle, sharePct, shareFix, parsed.is_sync_sheet === false ? 0 : 1,
            categoryRows[0].id, idempotencyKey ? `${idempotencyKey}:paired` : null,
          ],
        },
        {
          sql: INSERTS.transfer_out,
          params: [
            txnId, amount, parsed.subtype || null, execAcct.id, targetAccount.id,
            personId, shopId, parsed.shop_source || null, occurredAt, notes,
            persistedCycle, debtCycle, sharePct, shareFix, parsed.is_sync_sheet === false ? 0 : 1,
            categoryRows[0].id, idempotencyKey,
          ],
        },
      );
    } else {
      statements.push({
        sql: INSERTS.ordinary,
        params: [
          txnId, amount, finalPrice, txnType, parsed.subtype || null, execAcct.id,
          personId, shopId, parsed.shop_source || null, occurredAt, notes,
          persistedCycle, debtCycle, sharePct, shareFix, parsed.is_sync_sheet === false ? 0 : 1,
          categoryRows[0].id, idempotencyKey, settlementStage, parsed.settlement_ref?.trim() || null,
        ],
      });
    }

    const primaryFingerprint = {
      account_id: execAcct.id,
      type: txnType === "transfer" ? "expense" : txnType,
      amount,
      occurred_at: occurredAt,
      notes,
      person_id: personId,
    };
    return {
      statements,
      primary_statement_index: statements.length - 1,
      primary_fingerprint: primaryFingerprint,
      summary_targets: { account: execAcct.id, source: acctRows[0].id, target: targetAccount?.id ?? null, person: personId },
      result: {
        id: txnId,
        paired_transaction_id: pairedTxnId,
        executed_account: execAcct.name,
        type: txnType,
        ledger_source_type: txnType === "transfer" ? "expense" : txnType,
        ledger_target_type: txnType === "transfer" ? "income" : null,
        target_account_name: targetAccount?.name || null,
        amount,
        final_price: finalPrice,
        category_id: categoryRows[0].id,
        category_name: categoryRows[0].name,
        ...(isCreditPay ? { settlement_stage: settlementStage, settlement_ref: parsed.settlement_ref?.trim() || null } : {}),
        persisted_cycle_tag: persistedCycle,
        debt_cycle_tag: debtCycle,
        person_name: parsed.person_name || null,
        is_sync_sheet: parsed.is_sync_sheet !== false,
        idempotency_key: idempotencyKey,
      },
    };
  }

  function sanitizeLedgerPreview(result) {
    const { id: _id, paired_transaction_id: _pairedId, ...preview } = result || {};
    return preview;
  }

  function previewSingle(prepared, args) {
    return {
      status: "confirmation_required",
      preview_only: true,
      operation: "submit_finance_transaction",
      transaction: sanitizeLedgerPreview(prepared.result),
      ledger_insert_count: prepared.statements.length,
      duplicate_policy: args.allow_duplicate === true ? "allow_duplicate" : "strict_fingerprint_guard",
      confirmation_hint: "Call again with confirm=true to write; use the same idempotency_key for retries.",
    };
  }

  async function previewLedgerSubmit(env, toolName, args) {
    if (toolName === "submit_finance_transaction") return previewSingle(await prepareParsedTxnToSqlite(env, args), args);
    const items = Array.isArray(args.transactions) ? args.transactions : [];
    const lookup = await loadBatchLookup(env);
    const prepared = await Promise.all(items.map((item) => prepareParsedTxnToSqlite(env, item, lookup)));
    return {
      status: "confirmation_required",
      preview_only: true,
      operation: toolName,
      count: prepared.length,
      ledger_insert_count: prepared.reduce((sum, entry) => sum + entry.statements.length, 0),
      transactions: prepared.map((entry, index) => ({ index, transaction: sanitizeLedgerPreview(entry.result) })),
      duplicate_policy: args.allow_duplicate === true ? "allow_duplicate" : "strict_fingerprint_guard",
      sync_sheet: args.sync_sheet !== false,
      confirmation_hint: "Call again with confirm=true to write the whole batch atomically.",
    };
  }

  return { loadBatchLookup, prepareParsedTxnToSqlite, previewSingle, previewLedgerSubmit };
}
