/**
 * Purpose: Preview and apply a resolved transaction edit.
 * Owns: Before/after views, lock-aware UPDATE and receipt.
 * Dependencies: Injected repository, resolver, lock guard, summaries, normalization and GAS.
 * Invariants: Only literal true applies one UPDATE; no pre-commit sheet call or rollback on a post-commit timeout.
 */
import { bindReview, checkReview, staleMutation } from "./mutation_guard.mjs";
import { finishMutation } from "./mutation_receipt.mjs";

export function createUpdate({
  queryPrimary, resolveTransactionForMutation, assertTransactionsUnlocked, foldVietnameseText,
  normalizeOccurredAt, getAccountCardSummary, getPersonDebtSummary, syncPersonSheet, clock, guard,
}) {
  async function updateTxnInNeon(env, args = {}, onCommitted, reviewed) {
    const changes = args.changes && typeof args.changes === "object" && !Array.isArray(args.changes)
      ? args.changes
      : {};
    const changeValue = (field) => Object.prototype.hasOwnProperty.call(changes, field)
      ? changes[field]
      : args[field];
    let txnId = String(args.txn_id || "").trim();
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
      || Object.prototype.hasOwnProperty.call(changes, field)
      || Object.prototype.hasOwnProperty.call(args, field)
    ) ? changeValue(field) : undefined;
    const { rows: [before], review } = await guard.read(env, [txnId], "update");
    if (!before) {
      if (reviewed) throw staleMutation();
      return { status: "not_found", txn_id: txnId };
    }
    await assertTransactionsUnlocked(env, [txnId], args.override_lock);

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
     RETURNING id, type, subtype, occurred_at, notes, amount, final_price, shop_id, shop_source, from_account_id, is_sync_sheet, category_id, persisted_cycle_tag, debt_cycle_tag, recon_status, reconciled_at, reconciled_by, recon_checkpoint_id`,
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
      let sheetSync = null;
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
      if (sheetTargets.size) {
        sheetSync = await Promise.all([...sheetTargets.values()].map(async ({ personId, personName, cycleTag }) => ({
            person: personName,
            cycle: cycleTag,
            ...(await syncPersonSheet(env, personName, cycleTag, undefined, personId).catch((e) => ({
              status: "error",
              error: e.message,
            }))),
          })));
      }
      const afterAccountId = resolvedAccountId !== undefined ? resolvedAccountId : before.account_id;
      const afterTargetId = resolvedTargetId !== undefined ? resolvedTargetId : before.from_account_id;
      const [updatedAccount, updatedTargetAccount] = await Promise.all([
        getAccountCardSummary(env, resolvedAccountName || before.account_name, true, afterAccountId),
        resolvedTargetName ? getAccountCardSummary(env, resolvedTargetName, true, afterTargetId) : Promise.resolve(null),
      ]);
      const debtPersonName = resolvedPersonName || before.person_name;
      const debtCycleTag = debtCycleUpdate || updated[0]?.debt_cycle_tag || updated[0]?.persisted_cycle_tag
        || before.debt_cycle_tag || before.persisted_cycle_tag;
      const updatedDebt = await getPersonDebtSummary(env, debtPersonName, debtCycleTag, true, afterPersonId);
      const afterRows = updated[0] ? await queryPrimary(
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
      ) : [];
      return {
        status: "updated",
        txn_id: txnId,
        changed_fields: changedFields,
        before,
        after: afterRows[0] || (updated[0] ? { ...updated[0], target_account_name: resolvedTargetName } : null),
        sheet_sync: sheetSync,
        updated_account: updatedAccount,
        updated_target_account: updatedTargetAccount,
        updated_debt: updatedDebt,
        warnings: updated[0]?.occurred_at && String(updated[0].occurred_at).slice(0, 10) > clock.todayVietnam()
          ? ["future_occurred_at"]
          : [],
      };
    });
  }

  return updateTxnInNeon;
}
