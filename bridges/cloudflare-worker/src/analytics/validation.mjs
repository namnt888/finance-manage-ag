/**
 * Purpose: Pre-write argument validation shared by MCP, REST and Telegram write paths.
 * Owns: amount/type/idempotency-key rules and account/category existence checks for submit, batch submit, update,
 *       delete and seal_account_reconciliation.
 * Dependencies: core/errors.mjs; queryNeon is passed per call.
 * Invariants: read-only (SELECT lookups only, cached per call); throws VALIDATION_ERROR, ACCOUNT_NOT_FOUND or
 *             CATEGORY_NOT_FOUND with stable messages; unknown tool names pass through untouched.
 */
import { BridgeError } from "../core/errors.mjs";

const TXN_TYPES = new Set(["expense", "income", "transfer"]);
const INTERNAL_TRANSFER_CATEGORY_KEYS = new Set(["internal transfer", "internal_transfer"]);

function validateAmount(value, field) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) throw new BridgeError("VALIDATION_ERROR", `${field} must be a positive number`);
  if (amount > 1e13) throw new BridgeError("VALIDATION_ERROR", `${field} is unrealistically large`);
}

function validateType(value, field) {
  if (!TXN_TYPES.has(String(value || "").trim().toLowerCase())) {
    throw new BridgeError("VALIDATION_ERROR", `${field} must be expense, income or transfer`);
  }
}

/**
 * Validates write arguments before any confirmation preview or DML. Confirmation: runs for both confirm=false previews
 * and confirmed writes. Atomicity/idempotency/rollback/GAS: none — it only reads, so it never writes or calls GAS.
 */
export async function validateWriteArgs(queryNeon, env, toolName, args) {
  const categoryCache = new Map();
  const accountCache = new Map();
  const assertAccount = async (name, field) => {
    const key = String(name || "").trim();
    if (!key) throw new BridgeError("VALIDATION_ERROR", `${field} is required`);
    if (!accountCache.has(key.toLowerCase())) {
      const rows = await queryNeon(env, "SELECT id FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [key]);
      accountCache.set(key.toLowerCase(), rows.length > 0);
    }
    if (!accountCache.get(key.toLowerCase())) throw new BridgeError("ACCOUNT_NOT_FOUND", `Account not found: ${key}`);
  };
  const assertCategory = async (name, field) => {
    const key = String(name || "").trim();
    if (!key) throw new BridgeError("VALIDATION_ERROR", `${field} is required`);
    if (!categoryCache.has(key.toLowerCase())) {
      const rows = await queryNeon(
        env,
        "SELECT id FROM public.categories WHERE id = $1 OR LOWER(name) = LOWER($1) OR LOWER(COALESCE(code, '')) = LOWER($1) LIMIT 1",
        [key]
      );
      categoryCache.set(key.toLowerCase(), rows.length > 0);
    }
    if (!categoryCache.get(key.toLowerCase())) throw new BridgeError("CATEGORY_NOT_FOUND", `Category not found: ${key}`);
  };
  const assertIdempotencyKey = (value, field) => {
    if (value === undefined || value === null || value === "") return;
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(String(value).trim())) {
      throw new BridgeError("VALIDATION_ERROR", `${field} must be 8-128 chars of letters, digits, '.', '_', ':' or '-'`);
    }
  };
  const assertSettlementEvidence = (item, prefix = "") => {
    if (item.settlement_stage !== "confirmed_paid") return;
    if (typeof item.settlement_ref !== "string" || !item.settlement_ref.trim() || item.settlement_ref.trim().length > 500) {
      throw new BridgeError("VALIDATION_ERROR", `${prefix}settlement_ref is required payment evidence before confirming paid`);
    }
  };

  if (toolName === "submit_finance_transaction") {
    validateAmount(args.amount, "amount");
    validateType(args.type, "type");
    assertSettlementEvidence(args);
    assertIdempotencyKey(args.idempotency_key, "idempotency_key");
    await assertAccount(args.account_name, "account_name");
    await assertCategory(args.category_name, "category_name");
    if (String(args.type).trim().toLowerCase() === "transfer") {
      const targetName = String(args.target_account_name || "").trim();
      if (args.to_account_id) {
        const targetRows = await queryNeon(env, "SELECT id FROM public.accounts WHERE id = $1 LIMIT 1", [String(args.to_account_id).trim()]);
        if (!targetRows.length) throw new BridgeError("ACCOUNT_NOT_FOUND", `Target account UUID not found: ${args.to_account_id}`);
      } else {
        await assertAccount(targetName, "target_account_name");
      }
      if (!INTERNAL_TRANSFER_CATEGORY_KEYS.has(String(args.category_name).trim().toLowerCase())) {
        throw new BridgeError("VALIDATION_ERROR", "transfer category_name must be Internal Transfer");
      }
    }
    return;
  }
  if (toolName === "seal_account_reconciliation") {
    if (args.account_id) {
      const rows = await queryNeon(env, "SELECT id FROM public.accounts WHERE id = $1 LIMIT 1", [String(args.account_id).trim()]);
      if (!rows.length) throw new BridgeError("ACCOUNT_NOT_FOUND", `Account UUID not found: ${args.account_id}`);
    } else {
      await assertAccount(args.account_name, "account_name");
    }
    if (!Number.isFinite(Number(args.verified_available_balance))) {
      throw new BridgeError("VALIDATION_ERROR", "verified_available_balance must be finite");
    }
    if (!String(args.reconciled_by || "").trim()) {
      throw new BridgeError("VALIDATION_ERROR", "reconciled_by is required");
    }
    if (args.confirm === true && args.idempotency_key) return;
    return;
  }
  if (toolName === "submit_finance_transactions_batch") {
    const items = Array.isArray(args.transactions) ? args.transactions : [];
    if (!items.length) throw new BridgeError("VALIDATION_ERROR", "transactions array is required and must be non-empty");
    if (items.length > 100) throw new BridgeError("VALIDATION_ERROR", "a batch accepts at most 100 transactions");
    assertIdempotencyKey(args.idempotency_key, "idempotency_key");
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index] || {};
      assertIdempotencyKey(item.idempotency_key, `transactions[${index}].idempotency_key`);
      validateAmount(item.amount, `transactions[${index}].amount`);
      validateType(item.type, `transactions[${index}].type`);
      assertSettlementEvidence(item, `transactions[${index}].`);
      await assertAccount(item.account_name, `transactions[${index}].account_name`);
      const category = item.category_name || item.category;
      if (!String(category || "").trim()) throw new BridgeError("VALIDATION_ERROR", `transactions[${index}].category_name is required`);
      await assertCategory(category, `transactions[${index}].category_name`);
      if (String(item.type).trim().toLowerCase() === "transfer") {
        if (item.to_account_id) {
          const targetRows = await queryNeon(env, "SELECT id FROM public.accounts WHERE id = $1 LIMIT 1", [String(item.to_account_id).trim()]);
          if (!targetRows.length) {
            throw new BridgeError("ACCOUNT_NOT_FOUND", `transactions[${index}].to_account_id not found: ${item.to_account_id}`);
          }
        } else {
          await assertAccount(item.target_account_name, `transactions[${index}].target_account_name`);
        }
        if (!INTERNAL_TRANSFER_CATEGORY_KEYS.has(String(category).trim().toLowerCase())) {
          throw new BridgeError("VALIDATION_ERROR", `transactions[${index}].category_name must be Internal Transfer`);
        }
      }
    }
    return;
  }
  if (toolName === "update_finance_transaction") {
    assertIdempotencyKey(args.idempotency_key, "idempotency_key");
    const validateUpdateFields = async (item, prefix = "") => {
      const changes = item.changes && typeof item.changes === "object" && !Array.isArray(item.changes) ? item.changes : {};
      const changeValue = (field) => Object.prototype.hasOwnProperty.call(changes, field) ? changes[field] : item[field];
      const settlementStage = changeValue("settlement_stage");
      if (settlementStage !== undefined) {
        const txnId = String(item.txn_id || item.transaction_id || "").trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(txnId)) {
          throw new BridgeError("VALIDATION_ERROR", `${prefix}settlement_stage requires an exact transaction UUID`);
        }
        if (settlementStage === "confirmed_paid") {
          assertSettlementEvidence({ settlement_stage: settlementStage, settlement_ref: changeValue("settlement_ref") }, prefix);
        }
      }
      const amountUpdate = changeValue("amount");
      const finalPriceUpdate = changeValue("final_price");
      if (amountUpdate !== undefined && amountUpdate !== null) validateAmount(amountUpdate, `${prefix}amount`);
      if (finalPriceUpdate !== undefined && finalPriceUpdate !== null) {
        const finalPrice = Number(finalPriceUpdate);
        if (!Number.isFinite(finalPrice) || finalPrice < 0) throw new BridgeError("VALIDATION_ERROR", `${prefix}final_price must be zero or a positive number`);
      }
      const typeUpdate = changeValue("type");
      if (typeUpdate !== undefined && typeUpdate !== null) validateType(typeUpdate, `${prefix}type`);
      const categoryUpdate = changeValue("category_name");
      if (categoryUpdate) await assertCategory(categoryUpdate, `${prefix}category_name`);
      const accountNameUpdate = changeValue("account_name");
      if (accountNameUpdate) await assertAccount(accountNameUpdate, `${prefix}account_name`);
      const targetAccountNameUpdate = changeValue("target_account_name");
      if (targetAccountNameUpdate) await assertAccount(targetAccountNameUpdate, `${prefix}target_account_name`);
      const persistedCycle = changeValue("persisted_cycle_tag");
      if (persistedCycle !== undefined && persistedCycle !== null && persistedCycle !== "" && !/^\d{4}-\d{2}$/.test(String(persistedCycle).trim())) {
        throw new BridgeError("VALIDATION_ERROR", `${prefix}persisted_cycle_tag must use YYYY-MM format`);
      }
      const debtCycle = changeValue("debt_cycle_tag");
      if (debtCycle !== undefined && debtCycle !== null && debtCycle !== "" && !/^\d{4}(?:-\d{2})?$/.test(String(debtCycle).trim())) {
        throw new BridgeError("VALIDATION_ERROR", `${prefix}debt_cycle_tag must use YYYY-MM format`);
      }
      for (const field of ["cashback_share_percent", "cashback_share_fixed"]) {
        const value = changeValue(field);
        if (value !== undefined && (!Number.isFinite(Number(value)) || Number(value) < 0)) {
          throw new BridgeError("VALIDATION_ERROR", `${prefix}${field} must be zero or a positive number`);
        }
      }
    };

    if (Array.isArray(args.updates)) {
      if (!args.updates.length) throw new BridgeError("VALIDATION_ERROR", "updates array must be non-empty");
      if (args.updates.length > 50) throw new BridgeError("VALIDATION_ERROR", "updates accepts at most 50 transactions per batch");
      for (let i = 0; i < args.updates.length; i += 1) {
        const item = args.updates[i] || {};
        const itemId = String(item.txn_id || item.transaction_id || "").trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(itemId)) {
          throw new BridgeError("VALIDATION_ERROR", `updates[${i}].txn_id must be a full UUID`);
        }
        if (!item.changes || typeof item.changes !== "object" || Array.isArray(item.changes) || !Object.keys(item.changes).length) {
          throw new BridgeError("VALIDATION_ERROR", `updates[${i}].changes must be a non-empty object`);
        }
        await validateUpdateFields(item, `updates[${i}].`);
      }
      return;
    }

    if (!String(args.txn_id || args.transaction_id || "").trim()) {
      const hasResolver = ["person_name", "notes", "keyword", "amount", "final_price", "account_name", "occurred_at", "cycle_tag", "shop_name", "shop_id", "shop_source"].some((key) => args[key] !== undefined);
      if (!hasResolver) throw new BridgeError("VALIDATION_ERROR", "txn_id or a transaction resolver (person_name, notes, amount, account_name, shop_name, shop_id, shop_source, occurred_at, cycle_tag) is required");
    }
    await validateUpdateFields(args);
    return;
  }
  if (toolName === "delete_finance_transaction") {
    if (Array.isArray(args.txn_ids)) {
      if (!args.txn_ids.length) throw new BridgeError("VALIDATION_ERROR", "txn_ids must not be empty");
      if (args.txn_ids.length > 100) throw new BridgeError("VALIDATION_ERROR", "txn_ids accepts at most 100 transaction IDs");
      return;
    }
    if (!String(args.txn_id || args.transaction_id || "").trim()) {
      const hasResolver = ["person_name", "notes", "keyword", "amount", "final_price", "account_name", "occurred_at", "cycle_tag"].some((key) => args[key] !== undefined);
      if (!hasResolver) throw new BridgeError("VALIDATION_ERROR", "txn_id or a transaction resolver (person_name, notes, amount, account_name, occurred_at, cycle_tag) is required");
    }
  }
}
