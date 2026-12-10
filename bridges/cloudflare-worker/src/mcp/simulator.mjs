/**
 * Purpose: Provide deterministic read-only MCP simulator scenarios for Gemini UI/timeout/guard QA.
 * Owns: SIMULATOR_SCENARIOS allowlist and runFinanceSimulator execution.
 * Dependencies: core/errors.mjs, core/version.mjs.
 * Invariants: Strictly read-only; never touches Turso, D1, GAS, or any live mutation path.
 */
import { BridgeError } from "../core/errors.mjs";
import { BRIDGE_VERSION } from "../core/version.mjs";

export const SIMULATOR_SCENARIOS = Object.freeze([
  "health",
  "read_batch",
  "write_preview",
  "autopay_batch",
  "batch_sheet_prune",
  "account_crud",
  "transaction_pair",
  "all",
  "slow_timeout",
  "write_guard_reject",
]);

const ALLOWED_SCENARIOS = new Set(SIMULATOR_SCENARIOS);

export async function runFinanceSimulator(args = {}, { toolTimeoutMs = 8500 } = {}) {
  const scenario = String(args.scenario || "").trim();
  if (!ALLOWED_SCENARIOS.has(scenario)) {
    throw new BridgeError("VALIDATION_ERROR", `Unsupported simulator scenario: ${scenario || "<missing>"}`);
  }
  if (scenario === "slow_timeout") {
    await new Promise((resolve) => setTimeout(resolve, toolTimeoutMs + 100));
    return { simulated: true, scenario, database_touched: false, status: "unexpected_completion" };
  }
  const delayMs = Math.min(1500, Math.max(0, Number.parseInt(String(args.delay_ms || 0), 10) || 0));
  if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
  const scenarios = {
    health: {
      status: "ok",
      simulated: true,
      connector: "simulate",
      bridge_version: BRIDGE_VERSION,
      active_database: "simulated-turso",
      tool_count: 1,
      database_touched: false,
    },
    read_batch: {
      simulated: true,
      operation_count: 3,
      results: [
        { name: "get_finance_context", result: { accounts: 58, people: 16, categories: 40 } },
        { name: "get_finance_database_status", result: { active_database: "simulated-turso", connection_status: "connected" } },
        { name: "get_card_autopay_cycles", result: { cycle_month: "2026-11", cluster_name: "Cụm 4 thẻ VIB", due_date: "2026-11-21", status: "completed" } },
      ],
    },
    write_preview: {
      simulated: true,
      operation: "submit_finance_transaction",
      preview_only: true,
      database_touched: false,
      result: { status: "confirmation_required", fake_uuid: "simulated-no-live-id" },
    },
    autopay_batch: {
      simulated: true,
      operation: "upsert_card_autopay_batch",
      preview_only: true,
      database_touched: false,
      result: {
        status: "confirmation_required",
        cycle_month: "2026-12",
        due_date: "2026-12-15",
        cluster_name: "VCB Visa Signature",
        source_bank_name: "Vcb Salad",
        total_amount: 8608133,
        items: [{
          card_account_id: "7543fea2-abf8-421b-8419-cdd5056aa1f6",
          card_name: "VCB Visa Signature",
          statement_amount: 8608133,
        }],
      },
    },
    autopay_sheet_prune: {
      simulated: true,
      operation: "prune_autopay_sheet_rows",
      preview_only: args.confirm !== true,
      database_touched: false,
      result: args.confirm === true
        ? (args.review_token === "sim-review-only"
            ? {
                status: "completed",
                cycle_month: "2026-12",
                removed_count: 1,
                remaining_count: 2,
                review_token: "sim-review-only",
                note: "Simulator confirmation; no Live DB or GAS mutation.",
              }
            : (() => { throw new BridgeError("VALIDATION_ERROR", "Simulator confirm requires the fake preview review_token"); })())
        : {
            status: "confirmation_required",
            cycle_month: "2026-12",
            before: [{ row: 3, key: "sim-cycle:sim-card" }],
            after_preview: { removed_count: 1, remaining_count: 2 },
            review_token: "sim-review-only",
            review_token_expires_at: 4102444800000,
          },
    },
    batch_sheet_prune: {
      simulated: true,
      operation: "prune_batch_sheet_rows",
      preview_only: args.confirm !== true,
      database_touched: false,
      result: (() => {
        const bank = String(args.bank || "MBB").trim().toUpperCase();
        if (args.confirm === true) {
          if (args.review_token !== "sim-review-only") {
            throw new BridgeError("VALIDATION_ERROR", "Simulator confirm requires the fake preview review_token");
          }
          return {
            status: "completed",
            bank,
            cycle_month: "2026-12",
            requested_count: 1,
            removed_count: 1,
            remaining_count: 2,
            review_token: "sim-review-only",
            note: "Simulator batch sheet prune confirmation; no Live DB or GAS mutation.",
          };
        }
        return {
          status: "confirmation_required",
          bank,
          cycle_month: "2026-12",
          before: [{ row: 3, key: "sim-cycle:sim-card" }],
          after_preview: { removed_count: 1, remaining_count: 2 },
          review_token: "sim-review-only",
          review_token_expires_at: 4102444800000,
        };
      })(),
    },
    account_crud: {
      simulated: true,
      database_touched: false,
      lifecycle: [
        { action: "create", status: "simulated_created", fake_account_id: "sim-account-001" },
        { action: "update", status: "simulated_updated", fake_account_id: "sim-account-001" },
        { action: "delete", status: "simulated_deleted", fake_account_id: "sim-account-001" },
      ],
    },
    transaction_pair: {
      simulated: true,
      database_touched: false,
      transfer: {
        amount: 4200000,
        source: "VPBank",
        target: "VIB",
        fake_source_id: "sim-txn-source",
        fake_target_id: "sim-txn-target",
      },
    },
  };
  if (scenario === "write_guard_reject") {
    return {
      simulated: true,
      scenario,
      delay_ms: delayMs,
      result: {
        simulated: true,
        allowed: false,
        database_touched: false,
        recommended_connector: "finance_read or outside MCP",
        reason: "Read-only diagnostics, GitHub/CI checks, and Telegram webhook/sendMessage checks must not call finance_write.",
      },
      warning: "No Live DB, Turso, D1, GAS, account or transaction was touched.",
    };
  }
  const selected = scenario === "all"
    ? Object.fromEntries(Object.entries(scenarios).map(([name, value]) => [name, value]))
    : scenarios[scenario];
  return {
    simulated: true,
    scenario,
    delay_ms: delayMs,
    result: selected,
    warning: "No Live DB, Turso, D1, GAS, account or transaction was touched.",
  };
}
