/**
 * Purpose: Dispatch the remaining legacy finance tool operations.
 * Owns: Context/alias operations and service routing for legacy tool names.
 * Dependencies: Injected finance services, query adapter and sheet sync.
 * Invariants: No transport dependency; operation names and existing confirmation policies are unchanged.
 */
import { BridgeError, PublicError } from "../core/errors.mjs";
import { isYieldPocket } from "../core/accounts.mjs";

export function createLegacyDispatcher({ queryNeon, syncPersonSheetFromWorker, reads, reconciliation, admin }) {
  const { getFinanceHealth, getFinanceStatement, getFinanceCreditPayCoverage, getFinanceDataQuality,
    getFinanceSnapshot, getFinanceTransactions } = reads;
  const { setAccountOpeningBalance } = reconciliation;
  const { getAdminAuditLog, listAdminRecords, updateAdminRecord } = admin;
  async function executeLegacyTool(env, toolName, args = {}) {
    if (toolName === "get_finance_context") {
      const [accounts, people, categories, shops, learned_aliases] = await Promise.all([
        queryNeon(env, `SELECT v.account_name, v.type, v.account_number, v.billing_day, v.own_balance, v.available_balance, a.parent_id, pa.name AS parent_account_name FROM public.v_account_available_balance v JOIN public.accounts a ON a.id = v.account_id LEFT JOIN public.accounts pa ON pa.id = a.parent_id WHERE v.is_active = true ORDER BY v.type, v.account_name`),
        queryNeon(env, "SELECT name, label FROM public.people ORDER BY name"),
        queryNeon(env, "SELECT id, name, code FROM public.categories ORDER BY name"),
        queryNeon(env, "SELECT id, name FROM public.shops ORDER BY name"),
        queryNeon(env, "SELECT alias, target_type, target_name FROM public.agent_aliases ORDER BY alias").catch(() => []),
      ]);
      return {
        accounts: accounts.map((account) => ({ ...account, is_yield_pocket: isYieldPocket(account) })),
        people,
        categories,
        shops,
        learned_aliases,
        conventions: {
          internal_transfer: "Use one type='transfer' request with category_name='Internal Transfer' and the source and target accounts; the ledger creates two reciprocal legs.",
          yield_withdraw: "Preview and approve a transfer from the Yield Pocket to its parent, then preview and approve the external expense separately on the paying account.",
          card_repay: "Transfer from Bank (expense) + Income on Credit Card, category_name='Internal Transfer'",
          category_required: "Every transaction MUST have a valid category_name (never NULL)",
        },
      };
    }
    if (toolName === "save_learned_alias") {
      const alias = String(args.alias || "").trim().toLowerCase();
      const targetName = String(args.target_name || "").trim();
      const targetType = String(args.target_type || "account").trim().toLowerCase();
      if (!alias || !targetName) throw new PublicError("alias and target_name are required");
      if (args.confirm === false) {
        return {
          status: "confirmation_required", alias, target_type: targetType, target_name: targetName,
          notes: args.notes || "Learned from chat",
          warning: "No alias was saved. Confirm to create or replace this alias.",
        };
      }
      await queryNeon(
        env,
        `INSERT INTO public.agent_aliases (alias, target_type, target_name, notes, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (alias) DO UPDATE SET
         target_type = EXCLUDED.target_type,
         target_name = EXCLUDED.target_name,
         notes = EXCLUDED.notes,
         updated_at = now()`,
        [alias, targetType, targetName, args.notes || "Learned from chat"]
      );
      return { status: "saved", alias, target_type: targetType, target_name: targetName };
    }
    if (toolName === "get_finance_health") return await getFinanceHealth(env);
    if (toolName === "get_finance_statement") return await getFinanceStatement(env, args);
    if (toolName === "get_finance_credit_pay_coverage") return await getFinanceCreditPayCoverage(env, args);
    if (toolName === "get_finance_data_quality") return await getFinanceDataQuality(env, args);
    if (toolName === "set_account_opening_balance") return await setAccountOpeningBalance(env, args);
    if (toolName === "get_finance_admin_audit") return await getAdminAuditLog(env, args);
    if (toolName === "get_finance_accounts") return await listAdminRecords(env, "account", args);
    if (toolName === "update_finance_account") return await updateAdminRecord(env, "account", args);
    if (toolName === "get_finance_cashback_rules") return await listAdminRecords(env, "cashback_rule", args);
    if (toolName === "update_finance_cashback_rule") return await updateAdminRecord(env, "cashback_rule", args);
    if (toolName === "get_finance_people") return await listAdminRecords(env, "person", args);
    if (toolName === "update_finance_person") return await updateAdminRecord(env, "person", args);
    if (toolName === "get_finance_deploy_configs") return await listAdminRecords(env, "deploy_config", args);
    if (toolName === "update_finance_deploy_config") return await updateAdminRecord(env, "deploy_config", args);
    if (toolName === "get_finance_snapshot") {
      return await getFinanceSnapshot(env, args);
    }
    if (toolName === "get_finance_transactions") {
      return await getFinanceTransactions(env, args);
    }
    if (toolName === "sync_person_sheet") {
      if (args.confirm === false) {
        if (typeof args.person_name !== "string" || !args.person_name.trim()
            || typeof args.cycle_tag !== "string" || !args.cycle_tag.trim()) {
          throw new BridgeError("VALIDATION_ERROR", "sync_person_sheet requires person_name and cycle_tag");
        }
        return {
          status: "confirmation_required",
          person_name: args.person_name,
          cycle_tag: args.cycle_tag,
          message: "No Sheet sync was performed. Confirm to rebuild the Sheet from the current database.",
        };
      }
      return await syncPersonSheetFromWorker(env, args.person_name, args.cycle_tag);
    }
    throw new BridgeError("UNKNOWN_TOOL", `Unknown tool: ${toolName}`);
  }
  return executeLegacyTool;
}
