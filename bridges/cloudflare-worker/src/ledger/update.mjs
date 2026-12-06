/**
 * Purpose: Preview and apply a resolved transaction edit.
 * Owns: Before/after views, lock-aware UPDATE and receipt.
 * Dependencies: Injected repository, resolver, lock guard, summaries, normalization and GAS.
 * Invariants: Only literal true applies one UPDATE; no pre-commit sheet call or rollback on a post-commit timeout.
 */
import { BridgeError } from "../core/errors.mjs";
import { computeCycleTagJs, requireIsoDate } from "../core/dates.mjs";
import { bindReview, checkReview, staleMutation } from "./mutation_guard.mjs";
import { finishMutation } from "./mutation_receipt.mjs";

function dateCycleChanges(before, changes, normalizeOccurredAt) {
  if (changes.occurred_at === undefined) return {};
  if (changes.occurred_at === null || String(changes.occurred_at).trim() === "") {
    throw new BridgeError("VALIDATION_ERROR", "occurred_at must be a non-empty date.");
  }
  const dateText = String(changes.occurred_at).trim();
  const datePart = dateText.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (!datePart) throw new BridgeError("VALIDATION_ERROR", "occurred_at must start with a YYYY-MM-DD date.");
  try {
    requireIsoDate(datePart, "occurred_at");
  } catch (error) {
    throw new BridgeError("VALIDATION_ERROR", error.message);
  }
  if ((changes.account_id !== undefined || changes.account_name !== undefined || changes.person_name !== undefined)
      && (changes.persisted_cycle_tag === undefined || changes.debt_cycle_tag === undefined)) {
    throw new BridgeError("VALIDATION_ERROR", "Review account or person changes separately from occurred_at.");
  }
  const mode = changes.cycle_update_mode;
  if (mode !== undefined && !["preserve", "recalculate"].includes(mode)) {
    throw new BridgeError("VALIDATION_ERROR", "cycle_update_mode must be preserve or recalculate.");
  }
  let next;
  try {
    next = normalizeOccurredAt(changes.occurred_at);
  } catch (error) {
    if (error instanceof RangeError) throw new BridgeError("VALIDATION_ERROR", "Invalid occurred_at timestamp.");
    throw error;
  }
  const billingDay = before.account_type === "credit_card" ? before.billing_day : null;
  const oldCycle = computeCycleTagJs(before.occurred_at, billingDay);
  const nextCycle = computeCycleTagJs(next, billingDay);
  if (oldCycle === nextCycle && mode !== "recalculate") return {};
  const missingPersisted = changes.persisted_cycle_tag === undefined;
  const missingDebt = changes.debt_cycle_tag === undefined;
  if (mode === undefined && ((missingPersisted && before.persisted_cycle_tag != null)
      || (missingDebt && before.debt_cycle_tag != null))) {
    throw new BridgeError("VALIDATION_ERROR",
      `Cycle provenance is unknown; select cycle_update_mode preserve or recalculate, or explicitly provide both tags. Suggested cycle: ${nextCycle}.`);
  }
  if (mode === "preserve") return {};
  return {
    ...(missingPersisted ? { persisted_cycle_tag: nextCycle } : {}),
    ...(missingDebt && (before.person_id || before.debt_cycle_tag != null) ? { debt_cycle_tag: nextCycle } : {}),
  };
}

export function createUpdate({
  queryPrimary, executeSqlTransaction, resolveTransactionForMutation, assertTransactionsUnlocked, foldVietnameseText,
  normalizeOccurredAt, getAccountCardSummary, getPersonDebtSummary, syncPersonSheet, clock, guard, recheckAutopay,
}) {
  async function updateTxnInNeon(env, args = {}, onCommitted, reviewed, ctx = null) {
    if (Array.isArray(args.updates)) {
      if (args.updates.some((item) => item?.settlement_stage !== undefined || item?.settlement_ref !== undefined
        || item?.changes?.settlement_stage !== undefined || item?.changes?.settlement_ref !== undefined)) {
        throw new BridgeError("VALIDATION_ERROR", "Settlement stage must be reviewed one transaction at a time.");
      }
      return await updateTxnsBatchInNeon(env, args, onCommitted, ctx);
    }
    let changes = args.changes && typeof args.changes === "object" && !Array.isArray(args.changes)
      ? args.changes
      : {};
    const changeValue = (field) => Object.prototype.hasOwnProperty.call(changes, field)
      ? changes[field]
      : args[field];
    let txnId = String(args.txn_id || args.transaction_id || "").trim();
    if (!txnId) {
      const resolved = await resolveTransactionForMutation(env, args);
      if (resolved.status !== "resolved") {
        return {
          status: resolved.status === "multiple" ? "multiple_matches" : "not_found",
          applied_filters: args,
          candidates: resolved.candidates,
          message: resolved.status === "multiple"
            ? "Tìm thấy nhiều giao dịch; bổ sung ngày/số tiền/tài khoản/ghi chú hoặc dùng txn_id."
            : "Không tìm thấy giao dịch phù hợp; bổ sung person_name/notes/amount/account_name/occurred_at.",
        };
      }
      txnId = resolved.txn_id;
    }
    const fieldUpdate = (field) => (
      Object.prototype.hasOwnProperty.call(args, "txn_id")
      || Object.prototype.hasOwnProperty.call(args, "transaction_id")
      || Object.prototype.hasOwnProperty.call(changes, field)
      || Object.prototype.hasOwnProperty.call(args, field)
    ) ? changeValue(field) : undefined;
    const { rows: [before], review } = await guard.read(env, [txnId], "update");
    if (!before) {
      if (reviewed) throw staleMutation();
      return { status: "not_found", txn_id: txnId };
    }
    await assertTransactionsUnlocked(env, [txnId], args.override_lock);
    const dateInput = Object.fromEntries(
      ["occurred_at", "cycle_update_mode", "persisted_cycle_tag", "debt_cycle_tag", "account_id", "account_name", "person_name"]
        .map((key) => [key, changeValue(key)]).filter(([, value]) => value !== undefined),
    );
    changes = { ...changes, ...dateCycleChanges(before, dateInput, normalizeOccurredAt) };

    let categoryId = null;
    const categoryNameUpdate = fieldUpdate("category_name");
    let categoryNameAfter = before.category_name || null;
    if (categoryNameUpdate !== undefined) {
      const cRows = await queryPrimary(
        env,
        `SELECT id, name FROM public.categories WHERE LOWER(name) = LOWER(TRIM($1)) OR LOWER(COALESCE(code,'')) = LOWER(TRIM($1)) LIMIT 1`,
        [String(categoryNameUpdate)]
      );
      if (!cRows.length) return { status: "error", message: `Category not found: ${categoryNameUpdate}` };
      categoryId = cRows[0].id;
      categoryNameAfter = cRows[0].name || String(categoryNameUpdate);
    }

    let resolvedPersonId = undefined;
    let resolvedPersonName = before.person_name || null;
    const personNameUpdate = fieldUpdate("person_name");
    if (personNameUpdate !== undefined) {
      if (personNameUpdate === null || String(personNameUpdate).trim() === "") {
        resolvedPersonId = null;
        resolvedPersonName = null;
      } else {
        const people = await queryPrimary(
          env,
          "SELECT id, name, label FROM public.people WHERE is_active = true"
        );
        const wanted = foldVietnameseText(personNameUpdate);
        const match = people.find((person) =>
          foldVietnameseText(person.name).includes(wanted)
          || foldVietnameseText(person.label || "").includes(wanted)
        );
        if (!match) return { status: "error", message: `Person not found: ${personNameUpdate}` };
        resolvedPersonId = match.id;
        resolvedPersonName = match.name;
      }
    }

    let resolvedTargetId = undefined;
    let resolvedTargetName = before.target_account_name || null;
    const directTargetId = fieldUpdate("to_account_id") !== undefined
      ? fieldUpdate("to_account_id")
      : fieldUpdate("linked_account_id");
    const targetAccountNameUpdate = fieldUpdate("target_account_name");
    if (targetAccountNameUpdate !== undefined) {
      if (targetAccountNameUpdate === null || String(targetAccountNameUpdate).trim() === "") {
        resolvedTargetId = null;
        resolvedTargetName = null;
      } else {
        const aRows = await queryPrimary(
          env,
          `SELECT id, name FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1`,
          [String(targetAccountNameUpdate)]
        );
        if (!aRows.length) return { status: "error", message: `Target account not found: ${targetAccountNameUpdate}` };
        resolvedTargetId = aRows[0].id;
        resolvedTargetName = aRows[0].name;
      }
    } else if (directTargetId !== undefined) {
      if (directTargetId === null || String(directTargetId).trim() === "") {
        resolvedTargetId = null;
        resolvedTargetName = null;
      } else {
        const aRows = await queryPrimary(
          env,
          `SELECT id, name FROM public.accounts WHERE id = $1::uuid LIMIT 1`,
          [String(directTargetId).trim()]
        );
        if (!aRows.length) return { status: "error", message: `Target account UUID not found: ${directTargetId}` };
        resolvedTargetId = aRows[0].id;
        resolvedTargetName = aRows[0].name;
      }
    }

    let resolvedAccountId = undefined;
    let resolvedAccountName = before.account_name || null;
    const accountNameUpdate = fieldUpdate("account_name");
    const accountIdUpdate = fieldUpdate("account_id");
    if (accountIdUpdate !== undefined) {
      if (accountIdUpdate === null || String(accountIdUpdate).trim() === "") {
        return { status: "error", message: "account_id cannot be null" };
      }
      const aRows = await queryPrimary(
        env,
        `SELECT id, name FROM public.accounts WHERE id = $1::uuid LIMIT 1`,
        [String(accountIdUpdate).trim()]
      );
      if (!aRows.length) return { status: "error", message: `Account UUID not found: ${accountIdUpdate}` };
      resolvedAccountId = aRows[0].id;
      resolvedAccountName = aRows[0].name;
    } else if (accountNameUpdate !== undefined) {
      if (accountNameUpdate === null || String(accountNameUpdate).trim() === "") {
        return { status: "error", message: "account_name cannot be null" };
      }
      const aRows = await queryPrimary(
        env,
        `SELECT id, name FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1`,
        [String(accountNameUpdate)]
      );
      if (!aRows.length) return { status: "error", message: `Account not found: ${accountNameUpdate}` };
      resolvedAccountId = aRows[0].id;
      resolvedAccountName = aRows[0].name;
    }

    let resolvedShopId = undefined;
    let resolvedShopName = before.shop_name || null;
    const shopIdUpdate = fieldUpdate("shop_id");
    const shopNameUpdate = fieldUpdate("shop_name");
    if (shopIdUpdate !== undefined && shopNameUpdate !== undefined) {
      if (String(shopIdUpdate || "").trim() !== "" && String(shopNameUpdate || "").trim() !== "") {
        return { status: "error", message: "provide exactly one of shop_id or shop_name" };
      }
    }
    if (shopIdUpdate !== undefined) {
      if (shopIdUpdate === null || String(shopIdUpdate).trim() === "") {
        resolvedShopId = null;
        resolvedShopName = null;
      } else {
        const sRows = await queryPrimary(env, "SELECT id, name FROM public.shops WHERE id = $1 LIMIT 1", [String(shopIdUpdate).trim()]);
        if (!sRows.length) return { status: "error", message: `Shop UUID not found: ${shopIdUpdate}` };
        resolvedShopId = sRows[0].id;
        resolvedShopName = sRows[0].name;
      }
    } else if (shopNameUpdate !== undefined) {
      if (shopNameUpdate === null || String(shopNameUpdate).trim() === "") {
        resolvedShopId = null;
        resolvedShopName = null;
      } else {
        const sRows = await queryPrimary(
          env,
          `SELECT id, name FROM public.shops
           WHERE LOWER(name) = LOWER(TRIM($1))
           LIMIT 2`,
          [String(shopNameUpdate).trim()]
        );
        if (!sRows.length) return { status: "error", message: `Shop not found: ${shopNameUpdate}` };
        if (sRows.length > 1) return { status: "error", message: `Shop lookup is ambiguous: ${shopNameUpdate}` };
        resolvedShopId = sRows[0].id;
        resolvedShopName = sRows[0].name;
      }
    }

    const sets = [];
    const params = [];
    const pushParam = (val) => { params.push(val); return `$${params.length}`; };
    const stageUpdate = fieldUpdate("settlement_stage");
    const settlementRefUpdate = fieldUpdate("settlement_ref");
    if (stageUpdate !== undefined || settlementRefUpdate !== undefined) {
      const requestedFields = Object.keys(changes).filter((key) => !["settlement_stage", "settlement_ref"].includes(key));
      const mutableRootFields = ["type", "subtype", "occurred_at", "persisted_cycle_tag", "debt_cycle_tag", "person_name", "account_name", "account_id", "target_account_name", "to_account_id", "linked_account_id", "shop_id", "shop_name", "notes", "shop_source", "amount", "final_price", "category_name", "cashback_share_percent", "cashback_share_fixed", "is_sync_sheet"];
      if (requestedFields.length || mutableRootFields.some((key) => args[key] !== undefined)
          || stageUpdate === undefined || !["disbursed_pending_paid", "confirmed_paid"].includes(stageUpdate)
          || before.type !== "income" || before.status !== "posted" || before.account_type !== "credit_card"
          || ![before.category_name, before.category_code].some((value) => ["credit pay", "credit_pay"].includes(String(value || "").trim().toLowerCase()))
          || (before.settlement_stage === "confirmed_paid" && stageUpdate !== "confirmed_paid")) {
        throw new BridgeError("VALIDATION_ERROR", "Review a posted Credit Pay card income separately; only none/pending to pending/confirmed is allowed.");
      }
      if (settlementRefUpdate != null && (typeof settlementRefUpdate !== "string" || settlementRefUpdate.length > 500)) {
        throw new BridgeError("VALIDATION_ERROR", "settlement_ref must be a string of at most 500 characters.");
      }
      sets.push(`settlement_stage = ${pushParam(stageUpdate)}`);
      sets.push(stageUpdate === "confirmed_paid" ? "confirmed_paid_at = COALESCE(confirmed_paid_at, NOW())" : "confirmed_paid_at = NULL");
      if (settlementRefUpdate !== undefined) sets.push(`settlement_ref = ${pushParam(settlementRefUpdate?.trim() || null)}`);
    }
    const typeUpdate = fieldUpdate("type");
    if (typeUpdate !== undefined) {
      const tVal = String(typeUpdate).trim().toLowerCase();
      if (!["expense", "income", "transfer"].includes(tVal)) {
        return { status: "error", message: `Invalid type: ${typeUpdate}` };
      }
      sets.push(`type = ${pushParam(tVal)}`);
    }
    const subtypeUpdate = fieldUpdate("subtype");
    if (subtypeUpdate !== undefined) {
      const stVal = subtypeUpdate === null || String(subtypeUpdate).trim() === "" ? null : String(subtypeUpdate).trim().toLowerCase();
      sets.push(`subtype = ${pushParam(stVal)}`);
    }
    const occurredAtUpdate = fieldUpdate("occurred_at");
    if (occurredAtUpdate !== undefined) {
      const normalized = normalizeOccurredAt(occurredAtUpdate);
      sets.push(`occurred_at = ${pushParam(normalized)}::timestamptz`);
    }
    const persistedCycleUpdate = fieldUpdate("persisted_cycle_tag");
    if (persistedCycleUpdate !== undefined) {
      const cycle = persistedCycleUpdate === null || String(persistedCycleUpdate).trim() === ""
        ? null
        : String(persistedCycleUpdate).trim();
      sets.push(`persisted_cycle_tag = ${pushParam(cycle)}`);
    }
    const debtCycleUpdate = fieldUpdate("debt_cycle_tag");
    if (debtCycleUpdate !== undefined) {
      const debtCycle = debtCycleUpdate === null || String(debtCycleUpdate).trim() === ""
        ? null
        : String(debtCycleUpdate).trim();
      sets.push(`debt_cycle_tag = ${pushParam(debtCycle)}`);
    }
    if (resolvedPersonId !== undefined) {
      sets.push(`person_id = ${pushParam(resolvedPersonId)}::uuid`);
    }
    const cashbackPercentUpdate = fieldUpdate("cashback_share_percent");
    if (cashbackPercentUpdate !== undefined) {
      sets.push(`cashback_share_percent = ${pushParam(Number(cashbackPercentUpdate))}`);
    }
    const cashbackFixedUpdate = fieldUpdate("cashback_share_fixed");
    if (cashbackFixedUpdate !== undefined) {
      sets.push(`cashback_share_fixed = ${pushParam(Number(cashbackFixedUpdate))}`);
    }
    if (resolvedTargetId !== undefined) {
      sets.push(`from_account_id = ${pushParam(resolvedTargetId)}::uuid`);
    }
    if (resolvedAccountId !== undefined) {
      sets.push(`account_id = ${pushParam(resolvedAccountId)}::uuid`);
    }
    if (resolvedShopId !== undefined) sets.push(`shop_id = ${pushParam(resolvedShopId)}::uuid`);
    const notesUpdate = fieldUpdate("notes");
    if (notesUpdate !== undefined) sets.push(`notes = ${pushParam(notesUpdate === null ? null : String(notesUpdate))}`);
    const shopSourceUpdate = fieldUpdate("shop_source");
    if (shopSourceUpdate !== undefined) {
      sets.push(`shop_source = ${pushParam(shopSourceUpdate === null ? null : String(shopSourceUpdate))}`);
    }
    const amountUpdate = fieldUpdate("amount");
    if (amountUpdate !== undefined) {
      const pAmt = pushParam(Number(amountUpdate));
      sets.push(`amount = ${pAmt}`);
    }
    const finalPriceUpdate = fieldUpdate("final_price");
    if (finalPriceUpdate !== undefined) {
      const finalPrice = finalPriceUpdate === null ? null : Number(finalPriceUpdate);
      if (finalPrice !== null && (!Number.isFinite(finalPrice) || finalPrice < 0)) {
        return { status: "error", message: "final_price must be zero or a positive number" };
      }
      sets.push(`final_price = ${pushParam(finalPrice)}`);
    }
    const isSyncSheetUpdate = fieldUpdate("is_sync_sheet");
    if (isSyncSheetUpdate !== undefined) {
      sets.push(`is_sync_sheet = ${pushParam(Boolean(isSyncSheetUpdate))}`);
    }
    if (categoryId) sets.push(`category_id = ${pushParam(categoryId)}::uuid`);
    if (args.override_lock === true && before.recon_status === "locked") {
      sets.push("recon_status = 'unreconciled'");
      sets.push("reconciled_at = NULL");
      sets.push("reconciled_by = NULL");
      sets.push("recon_checkpoint_id = NULL");
    }

    if (!sets.length) {
      return { status: "no_changes", before };
    }
    const changedFields = [];
    const afterPreview = { ...before };
    const setPreviewField = (field, value) => {
      if (!changedFields.includes(field)) changedFields.push(field);
      afterPreview[field] = value;
    };
    if (stageUpdate !== undefined) {
      setPreviewField("settlement_stage", stageUpdate);
      setPreviewField("confirmed_paid_at", stageUpdate === "confirmed_paid" ? (before.confirmed_paid_at || "set_on_commit") : null);
      if (settlementRefUpdate !== undefined) setPreviewField("settlement_ref", settlementRefUpdate?.trim() || null);
    }
    if (typeUpdate !== undefined) setPreviewField("type", String(typeUpdate).trim().toLowerCase());
    if (subtypeUpdate !== undefined) setPreviewField("subtype", subtypeUpdate);
    if (occurredAtUpdate !== undefined) setPreviewField("occurred_at", normalizeOccurredAt(occurredAtUpdate));
    if (persistedCycleUpdate !== undefined) setPreviewField("persisted_cycle_tag", persistedCycleUpdate);
    if (debtCycleUpdate !== undefined) setPreviewField("debt_cycle_tag", debtCycleUpdate);
    if (resolvedPersonId !== undefined) setPreviewField("person_name", resolvedPersonName);
    if (cashbackPercentUpdate !== undefined) setPreviewField("cashback_share_percent", Number(cashbackPercentUpdate));
    if (cashbackFixedUpdate !== undefined) setPreviewField("cashback_share_fixed", Number(cashbackFixedUpdate));
    if (resolvedTargetId !== undefined) setPreviewField("target_account_name", resolvedTargetName);
    if (resolvedAccountId !== undefined) {
      setPreviewField("account_name", resolvedAccountName);
      setPreviewField("account_id", resolvedAccountId);
    }
    if (notesUpdate !== undefined) setPreviewField("notes", notesUpdate);
    if (shopSourceUpdate !== undefined) setPreviewField("shop_source", shopSourceUpdate);
    if (resolvedShopId !== undefined) {
      setPreviewField("shop_id", resolvedShopId);
      setPreviewField("shop_name", resolvedShopName);
    }
    if (amountUpdate !== undefined) setPreviewField("amount", Number(amountUpdate));
    if (finalPriceUpdate !== undefined) setPreviewField("final_price", finalPriceUpdate === null ? null : Number(finalPriceUpdate));
    if (isSyncSheetUpdate !== undefined) setPreviewField("is_sync_sheet", Boolean(isSyncSheetUpdate));
    if (categoryId) setPreviewField("category_name", categoryNameAfter);
    if (args.override_lock === true && before.recon_status === "locked") {
      setPreviewField("recon_status", "unreconciled");
      setPreviewField("reconciled_at", null);
      setPreviewField("reconciled_by", null);
      setPreviewField("recon_checkpoint_id", null);
    }

    // Pin resolved IDs/values as well as the original rows, without storing executable SQL.
    review.values = [...params];
    checkReview(review, reviewed);
    if (args.confirm !== true) {
      return bindReview({
        status: "confirmation_required",
        txn_id: txnId,
        changed_fields: changedFields,
        before,
        after_preview: afterPreview,
        warning: "No data changed. Review before/after_preview, then call again with confirm=true.",
      }, review);
    }
    const idRef = pushParam(txnId);
    const lockCondition = args.override_lock === true
      ? "1=1"
      : "COALESCE(recon_status, 'unreconciled') <> 'locked'";
    const updated = await queryPrimary(
      env,
      `UPDATE public.transactions SET ${sets.join(", ")} WHERE id = ${idRef}::uuid
       AND ${lockCondition} AND ${guard.predicate(env, reviewed || review, params, args.override_lock)}
       ${guard.outerUpdateVersion(env, reviewed || review, params)}
     RETURNING id, type, subtype, occurred_at, notes, amount, final_price, shop_id, shop_source, from_account_id, is_sync_sheet, category_id, persisted_cycle_tag, debt_cycle_tag, recon_status, reconciled_at, reconciled_by, recon_checkpoint_id, settlement_stage, confirmed_paid_at, settlement_ref`,
      params
    );
    if (!updated.length) {
      // The preflight snapshot cannot establish the lock state at commit time.
      await assertTransactionsUnlocked(env, [txnId], args.override_lock);
      throw staleMutation();
    }

    const receipt = {
      status: "updated", txn_id: txnId, changed_fields: changedFields, before, after: updated[0],
      sheet_sync: null, updated_account: null, updated_target_account: null, updated_debt: null,
    };
    return finishMutation(receipt, onCommitted, async () => {
      const autopayRecheck = stageUpdate === "confirmed_paid" && recheckAutopay
        ? await recheckAutopay(env, txnId) : null;
      const sheetTargets = new Map();
      const afterPersonId = resolvedPersonId !== undefined ? resolvedPersonId : before.person_id;
      const afterSyncEnabled = isSyncSheetUpdate !== undefined ? Boolean(isSyncSheetUpdate) : Boolean(before.is_sync_sheet);
      const addSheetTarget = (personId, personName, cycleTag) => {
        if (!personId && !personName) return;
        const key = `${personId || personName}|||${cycleTag || ""}`;
        sheetTargets.set(key, { personId, personName, cycleTag });
      };
      if (before.person_name && Boolean(before.is_sync_sheet)) {
        addSheetTarget(before.person_id, before.person_name, before.debt_cycle_tag || before.persisted_cycle_tag);
      }
      if (resolvedPersonName && afterSyncEnabled) {
        const afterCycle = debtCycleUpdate || persistedCycleUpdate
          || updated[0]?.debt_cycle_tag || updated[0]?.persisted_cycle_tag
          || before.debt_cycle_tag || before.persisted_cycle_tag;
        addSheetTarget(afterPersonId, resolvedPersonName, afterCycle);
      }
      const runSheetSyncs = async () => {
        if (!sheetTargets.size) return null;
        const targets = [...sheetTargets.values()];
        if (args.async_sheet_sync === true && ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(Promise.all(targets.map(({ personId, personName, cycleTag }) =>
            syncPersonSheet(env, personName, cycleTag, undefined, personId).catch(() => {})
          )));
          return targets.map(({ personName, cycleTag }) => ({
            person: personName,
            cycle: cycleTag,
            status: "queued",
            mode: "background",
          }));
        }
        return await Promise.all(targets.map(async ({ personId, personName, cycleTag }) => ({
          person: personName,
          cycle: cycleTag,
          ...(await syncPersonSheet(env, personName, cycleTag, undefined, personId).catch((e) => ({
            status: "error",
            error: e.message,
          }))),
        })));
      };
      const afterAccountId = resolvedAccountId !== undefined ? resolvedAccountId : before.account_id;
      const afterTargetId = resolvedTargetId !== undefined ? resolvedTargetId : before.from_account_id;
      const debtPersonName = resolvedPersonName || before.person_name;
      const debtCycleTag = debtCycleUpdate || updated[0]?.debt_cycle_tag || updated[0]?.persisted_cycle_tag
        || before.debt_cycle_tag || before.persisted_cycle_tag;
      const [sheetSync, updatedAccount, updatedTargetAccount, updatedDebt, afterRows] = await Promise.all([
        runSheetSyncs(),
        getAccountCardSummary(env, resolvedAccountName || before.account_name, true, afterAccountId),
        resolvedTargetName ? getAccountCardSummary(env, resolvedTargetName, true, afterTargetId) : Promise.resolve(null),
        getPersonDebtSummary(env, debtPersonName, debtCycleTag, true, afterPersonId),
        updated[0] ? queryPrimary(
          env,
          `SELECT t.id, t.type, t.subtype, t.occurred_at, t.notes, t.amount, t.final_price, t.shop_source,
                t.from_account_id, t.account_id, t.person_id, t.cashback_share_percent, t.cashback_share_fixed,
                  t.shop_id, s.name AS shop_name,
                COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
                COALESCE(t.recon_status, 'unreconciled') AS recon_status,
                t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
                t.debt_cycle_tag, t.persisted_cycle_tag,
                a.name AS account_name, fa.name AS target_account_name,
                p.name AS person_name, c.name AS category_name
         FROM public.transactions t
         LEFT JOIN public.accounts a ON a.id = t.account_id
         LEFT JOIN public.accounts fa ON fa.id = t.from_account_id
         LEFT JOIN public.people p ON p.id = t.person_id
         LEFT JOIN public.categories c ON c.id = t.category_id
         LEFT JOIN public.shops s ON s.id=t.shop_id
         WHERE t.id = $1::uuid
         LIMIT 1`,
          [txnId]
        ) : Promise.resolve([]),
      ]);
      return {
        status: "updated",
        txn_id: txnId,
        changed_fields: changedFields,
        before,
        after: afterRows[0] || (updated[0] ? { ...updated[0], target_account_name: resolvedTargetName } : null),
        sheet_sync: sheetSync,
        ...(autopayRecheck ? { autopay_recheck: autopayRecheck } : {}),
        updated_account: updatedAccount,
        updated_target_account: updatedTargetAccount,
        updated_debt: updatedDebt,
        warnings: updated[0]?.occurred_at && String(updated[0].occurred_at).slice(0, 10) > clock.todayVietnam()
          ? ["future_occurred_at"]
          : [],
      };
    });
  }

  async function updateTxnsBatchInNeon(env, args = {}, onCommitted = null, ctx = null) {
    const started = clock.now();
    const rawItems = Array.isArray(args.updates) ? args.updates : [];
    const seen = new Set();
    const normalizedItems = rawItems.map((item) => {
      const txnId = String(item?.txn_id || item?.transaction_id || "").trim();
      if (seen.has(txnId)) throw new BridgeError("VALIDATION_ERROR", `Duplicate txn_id in updates batch: ${txnId}`);
      seen.add(txnId);
      return { txn_id: txnId, changes: item.changes || {}, override_lock: item.override_lock ?? args.override_lock };
    });
    const txnIds = normalizedItems.map((i) => i.txn_id);
    const { rows } = await guard.read(env, txnIds, "batch");
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const missingIds = txnIds.filter((id) => !byId.has(id));
    if (missingIds.length) {
      return { status: "not_found", missing_ids: missingIds, txn_ids: txnIds };
    }
    const anyOverride = normalizedItems.every((i) => i.override_lock === true);
    await assertTransactionsUnlocked(env, txnIds, anyOverride);

    const catCache = new Map();
    const acctCache = new Map();
    const shopCache = new Map();
    let peopleRows = null;

    const prepared = [];
    for (const item of normalizedItems) {
      const before = byId.get(item.txn_id);
      const c = { ...item.changes, ...dateCycleChanges(before, item.changes, normalizeOccurredAt) };
      const sets = [];
      const params = [];
      const changedFields = [];
      const afterPreview = { ...before };
      const push = (val) => { params.push(val); return `$${params.length}`; };
      const has = (k) => Object.prototype.hasOwnProperty.call(c, k);

      if (has("notes")) { sets.push(`notes = ${push(c.notes ?? "")}`); changedFields.push("notes"); afterPreview.notes = c.notes ?? ""; }
      if (has("type")) { sets.push(`type = ${push(String(c.type).trim())}`); changedFields.push("type"); afterPreview.type = String(c.type).trim(); }
      if (has("subtype")) { const v = c.subtype ? String(c.subtype).trim() : null; sets.push(`subtype = ${push(v)}`); changedFields.push("subtype"); afterPreview.subtype = v; }
      if (has("amount")) { const v = Math.round(Number(c.amount)); sets.push(`amount = ${push(v)}`); changedFields.push("amount"); afterPreview.amount = v; }
      if (has("final_price")) { const v = c.final_price === null ? null : Math.round(Number(c.final_price)); sets.push(`final_price = ${push(v)}`); changedFields.push("final_price"); afterPreview.final_price = v; }
      if (has("occurred_at")) { const v = normalizeOccurredAt(c.occurred_at); sets.push(`occurred_at = ${push(v)}`); changedFields.push("occurred_at"); afterPreview.occurred_at = v; }
      if (has("persisted_cycle_tag")) { const v = c.persisted_cycle_tag ? String(c.persisted_cycle_tag).trim() : null; sets.push(`persisted_cycle_tag = ${push(v)}`); changedFields.push("persisted_cycle_tag"); afterPreview.persisted_cycle_tag = v; }
      if (has("debt_cycle_tag")) { const v = c.debt_cycle_tag ? String(c.debt_cycle_tag).trim() : null; sets.push(`debt_cycle_tag = ${push(v)}`); changedFields.push("debt_cycle_tag"); afterPreview.debt_cycle_tag = v; }
      if (has("cashback_share_percent")) { const v = Number(c.cashback_share_percent || 0); sets.push(`cashback_share_percent = ${push(v)}`); changedFields.push("cashback_share_percent"); afterPreview.cashback_share_percent = v; }
      if (has("cashback_share_fixed")) { const v = Math.round(Number(c.cashback_share_fixed || 0)); sets.push(`cashback_share_fixed = ${push(v)}`); changedFields.push("cashback_share_fixed"); afterPreview.cashback_share_fixed = v; }
      if (has("is_sync_sheet")) { const v = Boolean(c.is_sync_sheet); sets.push(`is_sync_sheet = ${push(v)}`); changedFields.push("is_sync_sheet"); afterPreview.is_sync_sheet = v; }
      if (has("shop_source")) { const v = c.shop_source ? String(c.shop_source).trim() : null; sets.push(`shop_source = ${push(v)}`); changedFields.push("shop_source"); afterPreview.shop_source = v; }

      if (has("category_name")) {
        const key = String(c.category_name).trim().toLowerCase();
        if (!catCache.has(key)) {
          const r = await queryPrimary(env, "SELECT id, name FROM public.categories WHERE LOWER(name) = LOWER(TRIM($1)) OR LOWER(COALESCE(code,'')) = LOWER(TRIM($1)) LIMIT 1", [String(c.category_name)]);
          catCache.set(key, r[0] || null);
        }
        const cat = catCache.get(key);
        if (!cat) return { status: "error", message: `Category not found: ${c.category_name}`, txn_id: item.txn_id };
        sets.push(`category_id = ${push(cat.id)}`);
        changedFields.push("category_id");
        afterPreview.category_id = cat.id;
        afterPreview.category_name = cat.name;
      }
      if (has("person_name")) {
        if (!c.person_name || !String(c.person_name).trim()) {
          sets.push(`person_id = ${push(null)}`);
          changedFields.push("person_id");
          afterPreview.person_id = null;
          afterPreview.person_name = null;
        } else {
          if (!peopleRows) peopleRows = await queryPrimary(env, "SELECT id, name, label FROM public.people WHERE is_active = true");
          const wanted = foldVietnameseText(c.person_name);
          const match = peopleRows.find((p) => foldVietnameseText(p.name).includes(wanted) || foldVietnameseText(p.label || "").includes(wanted));
          if (!match) return { status: "error", message: `Person not found: ${c.person_name}`, txn_id: item.txn_id };
          sets.push(`person_id = ${push(match.id)}`);
          changedFields.push("person_id");
          afterPreview.person_id = match.id;
          afterPreview.person_name = match.name;
        }
      }
      if (has("account_name")) {
        const key = String(c.account_name).trim().toLowerCase();
        if (!acctCache.has(key)) {
          const r = await queryPrimary(env, "SELECT id, name FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [String(c.account_name)]);
          acctCache.set(key, r[0] || null);
        }
        const acct = acctCache.get(key);
        if (!acct) return { status: "error", message: `Account not found: ${c.account_name}`, txn_id: item.txn_id };
        sets.push(`account_id = ${push(acct.id)}`);
        changedFields.push("account_id");
        afterPreview.account_id = acct.id;
        afterPreview.account_name = acct.name;
      }
      if (has("shop_name")) {
        if (!c.shop_name || !String(c.shop_name).trim()) {
          sets.push(`shop_id = ${push(null)}`, `shop_source = ${push(null)}`);
          changedFields.push("shop_id", "shop_source");
          afterPreview.shop_id = null;
          afterPreview.shop_source = null;
        } else {
          const key = String(c.shop_name).trim().toLowerCase();
          if (!shopCache.has(key)) {
            const r = await queryPrimary(env, "SELECT id, name FROM public.shops WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [String(c.shop_name)]);
            shopCache.set(key, r[0] || null);
          }
          const shop = shopCache.get(key);
          if (!shop) return { status: "error", message: `Shop not found: ${c.shop_name}`, txn_id: item.txn_id };
          sets.push(`shop_id = ${push(shop.id)}`, `shop_source = ${push(shop.name)}`);
          changedFields.push("shop_id", "shop_source");
          afterPreview.shop_id = shop.id;
          afterPreview.shop_source = shop.name;
        }
      }
      if (!sets.length) {
        return { status: "no_changes", txn_id: item.txn_id, message: `No valid editable fields provided for ${item.txn_id}` };
      }
      if (item.override_lock === true) {
        sets.push("recon_status = 'unreconciled'", "reconciled_at = NULL", "reconciled_by = NULL", "recon_checkpoint_id = NULL");
      }
      const idRef = push(item.txn_id);
      const lockSql = item.override_lock === true ? "1=1" : "COALESCE(recon_status, 'unreconciled') <> 'locked'";
      prepared.push({
        txn_id: item.txn_id,
        changed_fields: changedFields,
        before,
        after_preview: afterPreview,
        statement: { sql: `UPDATE public.transactions SET ${sets.join(", ")} WHERE id = ${idRef}::uuid AND ${lockSql}`, params },
      });
    }

    if (args.confirm !== true) {
      return {
        status: "confirmation_required",
        batch_count: prepared.length,
        txn_ids: txnIds,
        items: prepared.map(({ txn_id, changed_fields, before, after_preview }) => ({ txn_id, changed_fields, before, after_preview })),
        warning: "No data changed. Review items, then call again with confirm=true.",
      };
    }

    await executeSqlTransaction(env, prepared.map((p) => p.statement));

    const receipt = {
      status: "updated",
      batch_count: prepared.length,
      updated_ids: txnIds,
      items: prepared.map(({ txn_id, changed_fields, before, after_preview }) => ({ txn_id, changed_fields, before, after: after_preview })),
      sheet_syncs: null,
      updated_accounts: [],
      updated_debts: [],
    };
    return finishMutation(receipt, onCommitted, async () => {
      const sheetTargets = new Map();
      const accountTargets = new Map();
      const debtTargets = new Map();
      const addSheet = (personId, personName, cycleTag) => {
        if (!personId && !personName) return;
        sheetTargets.set(`${personId || personName}|||${cycleTag || ""}`, { personId, personName, cycleTag });
      };
      for (const p of prepared) {
        if (p.before.account_id) accountTargets.set(p.before.account_id, { id: p.before.account_id, name: p.before.account_name });
        if (p.after_preview.account_id) accountTargets.set(p.after_preview.account_id, { id: p.after_preview.account_id, name: p.after_preview.account_name });
        const bCycle = p.before.debt_cycle_tag || p.before.persisted_cycle_tag;
        const aCycle = p.after_preview.debt_cycle_tag || p.after_preview.persisted_cycle_tag;
        if (p.before.person_name && Boolean(p.before.is_sync_sheet)) addSheet(p.before.person_id, p.before.person_name, bCycle);
        if (p.after_preview.person_name && Boolean(p.after_preview.is_sync_sheet)) addSheet(p.after_preview.person_id, p.after_preview.person_name, aCycle);
        if (p.after_preview.person_name) {
          debtTargets.set(`${p.after_preview.person_id || p.after_preview.person_name}|||${aCycle || ""}`, {
            personId: p.after_preview.person_id, personName: p.after_preview.person_name, cycleTag: aCycle,
          });
        }
      }
      const runSheets = async () => {
        if (!sheetTargets.size) return null;
        const targets = [...sheetTargets.values()];
        if (args.async_sheet_sync === true && ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(Promise.all(targets.map(({ personId, personName, cycleTag }) =>
            syncPersonSheet(env, personName, cycleTag, undefined, personId).catch(() => {})
          )));
          return targets.map(({ personName, cycleTag }) => ({
            person: personName, cycle: cycleTag, status: "queued", mode: "background",
          }));
        }
        return await Promise.all(targets.map(async ({ personId, personName, cycleTag }) => ({
          person: personName,
          cycle: cycleTag,
          ...(await syncPersonSheet(env, personName, cycleTag, undefined, personId).catch((e) => ({ status: "error", error: e.message }))),
        })));
      };
      const [sheetSyncs, updatedAccounts, updatedDebts] = await Promise.all([
        runSheets(),
        Promise.all([...accountTargets.values()].map(({ id, name }) => getAccountCardSummary(env, name, true, id))),
        Promise.all([...debtTargets.values()].map(async ({ personId, personName, cycleTag }) => ({
          person_name: personName,
          cycle_tag: cycleTag || null,
          debt: await getPersonDebtSummary(env, personName, cycleTag || null, true, personId),
        }))),
      ]);
      return {
        ...receipt,
        sheet_syncs: sheetSyncs,
        updated_accounts: updatedAccounts.filter(Boolean),
        updated_debts: updatedDebts,
        duration_ms: Math.round(clock.now() - started),
      };
    });
  }

  return updateTxnInNeon;
}
