/** Purpose: Compose Worker routes and services; Owns: injected dispatch and cron wiring.
 * Dependencies: Worker modules and runtime bindings; Invariants: primary-only writes and explicit confirmation.
 */
import { createFinanceReads } from "./finance/reads.mjs";
import { createFinanceReconciliation } from "./finance/reconciliation.mjs";
import { createFinanceAdmin } from "./finance/admin.mjs";
import { createLegacyDispatcher } from "./finance/legacy_dispatch.mjs";
import { createBaseBridgeTools } from "./mcp/registry.mjs";
import { createHttpReads } from "./finance/http_reads.mjs";
import { createSnapshotRoutes } from "./http/routes/snapshots.mjs";
import { createSettingsRoutes } from "./http/routes/settings.mjs";
import { createDataRoutes } from "./http/routes/data.mjs";
import { createLedgerRestRoute } from "./http/routes/ledger_rest.mjs";
import { createPromptParserRoute } from "./http/routes/prompt_parser.mjs";
import { createAiModelsRoute } from "./http/routes/ai_models.mjs"; import { createBatchExportRoute } from "./http/routes/batch_export.mjs"; import { createBatchExportService } from "./finance/batch_export.mjs";
import { createSamsungWebhook } from "./http/routes/samsung_webhook.mjs";
import { handleOauthRoutes } from "./http/routes/oauth.mjs";
import { createMcpRoute } from "./http/routes/mcp.mjs";
import { renderOpenApiSpec } from "./http/openapi.mjs";
import { renderMobileWebUI } from "./ui/mobile_dashboard.mjs";
import { createTelegramCallbackRouter } from "./telegram/callback_router.mjs";
import { createTelegramFastPaths } from "./telegram/fast_paths/router.mjs";
import { createTelegramRouter } from "./telegram/router.mjs";
import { createTelegramWebhook } from "./http/routes/telegram_webhook.mjs";
import { createDiscordInteractions } from "./discord/interactions.mjs";
import { createDiscordClient } from "./discord/client.mjs"; import { buildAutopayAlertEmbed, sendDiscordAutopayAlert } from "./discord/alerts.mjs";
import { createDiscordIngestHandler } from "./discord/ingest.mjs";
import { createTelegramUpdateClaims } from "./infrastructure/telegram_updates.mjs";
import { createTelegramReads } from "./finance/telegram_reads.mjs";
import { createTelegramBalanceFastPath } from "./telegram/fast_paths/balance.mjs";
import { createTelegramDecisions } from "./telegram/callbacks.mjs";
import { createAutopayPreview } from "./telegram/autopay_preview.mjs";
import { createTelegramAgent } from "./telegram/agent/runner.mjs";
import { createTelegramImagePush } from "./telegram/image_push.mjs";
import { parseJsonObject, foldVietnameseText } from "./core/text.mjs";
import { publicErrorMessage } from "./core/errors.mjs";
import { createBridgeObserver } from "./core/observability.mjs";
import { createSamsungParser } from "./samsung/parser.mjs"; import { createSamsungAutoInterestHandler } from "./samsung/auto_interest.mjs";
import { createProviderCatalog } from "./telegram/agent/provider_catalog.mjs"; import { createVisionRouter } from "./vision/router.mjs";
import { createTelegramClient } from "./telegram/client.mjs";
import { createTelegramSessions } from "./telegram/sessions.mjs";
import { fmtVnd } from "./telegram/formatters.mjs";
import { gasSyncTimeoutMs, syncBatchSheet, syncPersonSheet } from "./infrastructure/gas.mjs"; import { createBatchSheetPruneHandler } from "./mcp/batch_sheet_prune.mjs";
import { runtimeConfig as config } from "./infrastructure/config.mjs";
import { createLedgerService } from "./ledger/service.mjs";
import { createTelegramApprovals } from "./telegram/approvals.mjs";
import { autopayTransactions, readAutopayPayment } from "./autopay/payment_service.mjs";
import { BRIDGE_VERSION } from "./core/version.mjs";
import { isoDateTodayVietnam, normalizeOccurredAt } from "./core/dates.mjs";
import { DATABASE_RUNTIME, getDbBackend, recordDatabaseSuccess, useTurso } from "./infrastructure/database/runtime.mjs";
import { executeD1 } from "./infrastructure/database/d1.mjs";
import { getTursoClient } from "./infrastructure/database/turso.mjs";
import { executeSqlTransaction, queryNeon, queryPrimary } from "./infrastructure/database/repository.mjs";
import { createFullPowerTools, runIdempotent, validateWriteArgs } from "./analytics/index.mjs"; import { executeObsidianMarkdownUpsert } from "./obsidian_write.mjs";
import { runSubmissionPipeline } from "./submission_pipeline.mjs";
import { createFinanceCreateTools } from "./finance_create.mjs";
import { createAutopayCycleTools, getVnDateParts } from "./autopay/index.mjs";
import { createSystemAutomation } from "./system_automation.mjs";
import { assertMcpToolRegistry, registryFingerprint } from "./mcp_contract.mjs";
const BRIDGE_TOOLS = createBaseBridgeTools();
const OBSERVE = createBridgeObserver({ tools: BRIDGE_TOOLS, fingerprint: () => registryFingerprint(BRIDGE_TOOLS) });
const fetchApi = (...args) => globalThis.fetch(...args);
const { buildTelegramProviderList } = createProviderCatalog({ fetch: fetchApi, config }); const visionRouter = createVisionRouter({ fetch: fetchApi, buildTelegramProviderList });
const parseSamsungDraft = createSamsungParser({ visionRouter, loadContext: (env) => telegramReads.getAgentCatalog(env) });
const { tgApi, sendTgText, editTgText } = createTelegramClient({ fetch: fetchApi, config });
const discordClient = createDiscordClient({ fetch: fetchApi, config });
const { loadTgSession, saveTgSession, getRecentChatRows } = createTelegramSessions({ queryNeon, queryPrimary }); const { claim: claimTgUpdate, complete: completeTgUpdate, release: releaseTgUpdate } = createTelegramUpdateClaims({ queryPrimary });
const telegramReads = createTelegramReads({ queryNeon, queryPrimary });
const handleTelegramBalanceFastPath = createTelegramBalanceFastPath({ reads: telegramReads });
const syncPersonSheetFromWorker = (env, person, cycle, signal, personId) =>
  syncPersonSheet({ queryPrimary, parseJsonObject }, env, person, cycle, signal, personId);
const syncBatchSheetFromWorker = (env, cycleMonth, opts) => syncBatchSheet({ queryPrimary, fetchApi }, env, cycleMonth, opts); const pruneBatchSheetRows = createBatchSheetPruneHandler({ syncBatchSheet: syncBatchSheetFromWorker, config });
const LEDGER = createLedgerService({
  queryNeon, queryPrimary, executeSqlTransaction, getDbBackend, normalizeOccurredAt, foldVietnameseText,
  runSubmissionPipeline, syncPersonSheet: syncPersonSheetFromWorker, gasSyncTimeoutMs, runIdempotent,
  recheckAutopay: async (env, txnId) => {
    try {
      return await AUTOPAY_CYCLE.recheckConfirmedTransaction(env, txnId);
    } catch (error) {
      OBSERVE.failure({ route: "mcp", operation: "update_finance_transaction", phase: "tool", error, startedAt: performance.now() });
      return { status: "error", error: "AUTOPAY_RECHECK_FAILED" };
    }
  },
  uuid: () => crypto.randomUUID(), clock: { now: () => performance.now(), todayVietnam: isoDateTodayVietnam },
});
const financeReads = createFinanceReads({
  queryNeon, queryPrimary, executeD1, getDbBackend, DATABASE_RUNTIME, recordDatabaseSuccess, BRIDGE_TOOLS, config,
});
const { probeFinanceDatabase, getFinanceTransactions } = financeReads;
const reconciliation = createFinanceReconciliation({ queryNeon, executeSqlTransaction, LEDGER, reads: financeReads });
const { sealAccountReconciliation } = reconciliation;
const admin = createFinanceAdmin({ queryNeon, clampLimit: financeReads.clampLimit });
const executeLegacyTool = createLegacyDispatcher({ queryNeon, syncPersonSheetFromWorker, reads: financeReads, reconciliation, admin });

const CREATE_FINANCE = createFinanceCreateTools({
  config,
  queryPrimary,
  executeSqlTransaction,
  assertPrimaryWritable: async (env) => {
    await queryPrimary(env, "SELECT 1 AS ok");
  },
});
const TG_APPROVAL = createTelegramApprovals({
  ledger: LEDGER, queryPrimary, execute: executeBridgeTool, normalizeOccurredAt, config, reads: telegramReads,
  pruneBatchSheetRows,
  validate: (env, name, args) => validateWriteArgs(queryPrimary, env, name, args),
  onAutopayCommitted: (env, m) => OBSERVE.watch(syncBatchSheetFromWorker(env, m), { route: "autopay", operation: "batch_sheet_sync", phase: "post_commit" }),
});
const { showPaymentDecision, deleteButtons, applyTelegramDecision } =
  createTelegramDecisions({ TG_APPROVAL, reads: telegramReads, loadTgSession, saveTgSession, sendTgText, editTgText, observer: OBSERVE, config });
BRIDGE_TOOLS.push(...CREATE_FINANCE.tools);

const AUTOPAY_CYCLE = createAutopayCycleTools({
  config,
  queryPrimary,
  executeSqlTransaction,
  assertPrimaryWritable: async (env) => {
    await queryPrimary(env, "SELECT 1 AS ok");
  },
  previewPayment: async (env, chatId, msgId, cycleId) => {
    const payment = await readAutopayPayment(queryPrimary, env, cycleId);
    const transactions = autopayTransactions(payment);
    if (!transactions.length) return editTgText(env, chatId, msgId, "✅ Không còn khoản Auto-Pay cần ghi.");
    const lines = transactions.map((txn) => `• ${txn.account_name}: ${txn.type === "expense" ? "−" : "+"}${fmtVnd(txn.amount)}`);
    return showPaymentDecision(env, chatId, msgId, `Auto-Pay ${payment.cycle.cycle_month}\n${lines.join("\n")}`,
      { type: "submit_batch", args: { transactions, sync_sheet: false }, payment });
  },
  previewCreditPay: createAutopayPreview({ ledger: LEDGER, approvals: TG_APPROVAL,
    validate: (env, name, args) => validateWriteArgs(queryPrimary, env, name, args), saveTgSession, editTgText }),
  syncBatchSheet: syncBatchSheetFromWorker,
  sendTgText,
  editTgText,
  notifyDiscordAlert: (env, cluster, sourceBalance, opts) => sendDiscordAutopayAlert(env, discordClient, buildAutopayAlertEmbed(cluster, sourceBalance, opts), { config }),
});
BRIDGE_TOOLS.push(...AUTOPAY_CYCLE.tools);

const SYSTEM_AUTO = createSystemAutomation({
  config,
  queryPrimary,
  executeSqlTransaction,
  submitTxn: (env, payload) => LEDGER.executeOperation(env, "submit_finance_transaction", { ...payload, confirm: true }),
  previewPayment: (env, chatId, msgId, draft, reminderKey) => showPaymentDecision(env, chatId, msgId,
    `${draft.notes} • ${draft.account_name} • ${fmtVnd(draft.amount)} (${draft.type})`,
    { type: "submit_draft", draft, reminderKey }),
  sendTgText,
  editTgText,
});
const FULL_POWER = createFullPowerTools({
  config,
  queryNeon,
  probeDatabase: probeFinanceDatabase,
  runtime: DATABASE_RUNTIME,
  getDbBackend,
  bridgeVersion: BRIDGE_VERSION,
  listToolNames: () => BRIDGE_TOOLS.map((tool) => tool.name),
});
BRIDGE_TOOLS.push(...FULL_POWER.tools);
assertMcpToolRegistry(BRIDGE_TOOLS);
const handleMcpRoute = createMcpRoute({ BRIDGE_TOOLS, executeBridgeTool, config, observer: OBSERVE, syncBatchSheet: syncBatchSheetFromWorker });
const { runTelegramAgent } = createTelegramAgent({
  BRIDGE_TOOLS, LEDGER, executeBridgeTool, buildTelegramProviderList, parseImageDraft: parseSamsungDraft, reads: telegramReads, fetch: fetchApi, config,
});
const handleTelegramCallback = createTelegramCallbackRouter({
  tgApi, sendTgText, editTgText, reads: telegramReads, LEDGER, SYSTEM_AUTO, AUTOPAY_CYCLE,
  loadTgSession, saveTgSession, applyTelegramDecision, deleteButtons,
});
const handleTelegramFastPaths = createTelegramFastPaths({
  AUTOPAY_CYCLE, getVnDateParts, sendTgText, handleTelegramBalanceFastPath,
  reads: telegramReads, LEDGER, deleteButtons, observer: OBSERVE, config,
});
const batchExportService = createBatchExportService({ queryNeon, config, fetchApi }); const handleBatchExport = createBatchExportRoute({ batchExportService, config });
const handleTelegramUpdate = createTelegramRouter({
  handleTelegramCallback, handleTelegramFastPaths, handleTelegramBalanceFastPath,
  tgApi, sendTgText, editTgText, loadTgSession, saveTgSession, LEDGER, SYSTEM_AUTO, AUTOPAY_CYCLE,
  TG_APPROVAL, applyTelegramDecision, deleteButtons, runTelegramAgent, dispatchBatchExport: batchExportService.dispatchBatchExport, syncBatchSheet: syncBatchSheetFromWorker, pruneBatchSheetRows, fetch: fetchApi, config, observer: OBSERVE,
});
const handleTelegramWebhook = createTelegramWebhook({ handleTelegramUpdate, claimTgUpdate, completeTgUpdate, releaseTgUpdate, config, observer: OBSERVE, sendTgText });
const handleDiscordInteractions = createDiscordInteractions({ config, reads: telegramReads, approvals: TG_APPROVAL, autopay: AUTOPAY_CYCLE, sessions: { loadTgSession, saveTgSession }, ledger: LEDGER, getVnDateParts, observer: OBSERVE, parseImageDraft: parseSamsungDraft, discordClient, queryPrimary, visionRouter, fetch: fetchApi });
const handleDiscordIngest = createDiscordIngestHandler({ config, reads: telegramReads, approvals: TG_APPROVAL, visionRouter, parseImageDraft: parseSamsungDraft, discordClient, sessions: { loadTgSession, saveTgSession }, queryPrimary, getVnDateParts, observer: OBSERVE, fetch: fetchApi });
const httpReads = createHttpReads({ queryNeon, getDbBackend });
const { handleFullSnapshot, handleSnapshot, handleTransactions } = createSnapshotRoutes({ httpReads, getFinanceTransactions, config });
const { handleSettings, handleNotifyTelegram, handleNotifyLocalTask, handleTelegramWebhookAdmin } = createSettingsRoutes({ SYSTEM_AUTO, getRecentChatRows, sendTgText, tgApi, config, fetch: fetchApi });
const { handleSql, handleBackup } = createDataRoutes({ httpReads, config });
const handleLedgerRest = createLedgerRestRoute({ LEDGER, config });
const handlePromptParser = createPromptParserRoute({ httpReads, buildTelegramProviderList, fetch: fetchApi, config });
const handleAiModels = createAiModelsRoute({ fetch: fetchApi, config, visionRouter });
const handleSamsungWebhook = createSamsungWebhook({ LEDGER, config, parseWithMistral: parseSamsungDraft, reads: telegramReads,
  pushTelegramImage: createTelegramImagePush({ config, runTelegramAgent, loadTgSession, saveTgSession, sendTgText, approvals: TG_APPROVAL }),
  pushDiscordDraft: handleDiscordIngest.ingestMessage });
const handleSamsungAutoInterest = createSamsungAutoInterestHandler({ config, ledger: LEDGER, reads: telegramReads, discordClient, observer: OBSERVE });
async function executeBridgeTool(env, toolName, args = {}, ctx = null) {
  if (toolName === "upsert_obsidian_markdown_page") return await executeObsidianMarkdownUpsert(env, args, config, queryPrimary);
  if (CREATE_FINANCE.handlers[toolName]) return await CREATE_FINANCE.handlers[toolName](env, args);
  if (AUTOPAY_CYCLE.handlers[toolName]) {
    const out = await AUTOPAY_CYCLE.handlers[toolName](env, args);
    if (toolName === "upsert_card_autopay_batch" && out?.status === "saved" && out.cycle_month && ctx?.waitUntil) {
      await batchExportService.finalizeAutopay(env, args, out, ctx, OBSERVE, syncBatchSheetFromWorker);
    }
    return out;
  }
  if (FULL_POWER.handlers[toolName]) return await FULL_POWER.handlers[toolName](env, args);
  if (LEDGER.handles(toolName)) {
    await validateWriteArgs(queryNeon, env, toolName, args);
    return await LEDGER.executeOperation(env, toolName, args, ctx);
  }
  if (toolName === "seal_account_reconciliation") {
    await validateWriteArgs(queryNeon, env, toolName, args);
    if (args.confirm === true && args.idempotency_key) {
      const { idempotency_key, ...writeArgs } = args;
      return await runIdempotent(queryNeon, env, toolName, args, () => sealAccountReconciliation(env, writeArgs));
    }
    return await sealAccountReconciliation(env, args);
  }
  return await executeLegacyTool(env, toolName, args);
}
export default {
  async fetch(request, env, ctx) {
    const startedAt = performance.now();
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Bridge-Token, Mcp-Session-Id, Mcp-Protocol-Version",
      "Access-Control-Expose-Headers": "Mcp-Session-Id, X-Finance-Bridge-Version, X-Finance-Schema-Version, X-Finance-Tool-Count, X-Finance-Registry-Fingerprint",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    try {
      const oauthResponse = await handleOauthRoutes(request, env, url, cors, config);
      if (oauthResponse) return oauthResponse;

      if (["/mcp", "/mcp/os", "/mcp/read", "/mcp/write", "/mcp/simulate"].includes(url.pathname)) {
        return await handleMcpRoute(request, env, cors, ctx);
      }

      if (url.pathname === "/ui") return new Response(renderMobileWebUI(), { headers: { "Content-Type": "text/html; charset=utf-8" } });
      if (url.pathname === "/openapi.json") return new Response(JSON.stringify(renderOpenApiSpec(url.origin), null, 2), { headers: { ...cors, "Content-Type": "application/json" } });

      if (url.pathname === "/api/ai-models") return await handleAiModels(request, env, url, cors); if (url.pathname === "/api/telegram-webhook" && ["GET", "POST"].includes(request.method)) return await handleTelegramWebhookAdmin(request, env, url, cors);
      if (url.pathname === "/api/full-snapshot") return await handleFullSnapshot(request, env, url, cors);
      if (url.pathname === "/api/batch-export" && request.method === "POST") return await handleBatchExport(request, env, url, cors);

      if (url.pathname === "/api/settings" && (request.method === "GET" || request.method === "POST")) return await handleSettings(request, env, url, cors);
      if (url.pathname === "/api/notify-telegram" && request.method === "POST") return await handleNotifyTelegram(request, env, url, cors);
      if (url.pathname === "/api/notify/local-task" && request.method === "POST") return await handleNotifyLocalTask(request, env, url, cors);
      if ((url.pathname === "/api/sql" || url.pathname === "/api/d1-sql") && request.method === "POST") return await handleSql(request, env, url, cors);
      if (url.pathname === "/api/export-backup") return await handleBackup(request, env, url, cors);
      if (url.pathname === "/api/snapshot") return await handleSnapshot(request, env, url, cors);
      if (url.pathname === "/api/transactions" && request.method === "GET") return await handleTransactions(request, env, url, cors);
      if (url.pathname === "/api/submit-txn" && request.method === "POST") return await handleLedgerRest(request, env, url, cors);
      if (url.pathname === "/api/parse-prompt" && request.method === "POST") return await handlePromptParser(request, env, url, cors);
      if (url.pathname === "/webhook/samsung" && request.method === "POST") return await handleSamsungWebhook(request, env, url, cors);
      if (url.pathname === "/webhook/samsung/auto-interest" && request.method === "POST") return await handleSamsungAutoInterest(request, env, url, cors);
      if (url.pathname === "/webhook/telegram" && request.method === "POST") return await handleTelegramWebhook(request, env, ctx);
      if (url.pathname === "/discord/interactions") return await handleDiscordInteractions(request, env, ctx);
      if (url.pathname === "/api/discord/ingest-message" && request.method === "POST") return await handleDiscordIngest(request, env, url, cors);

      return new Response(JSON.stringify({ service: "finance-manage-ag-bridge", ui: "/ui", openapi: "/openapi.json" }), {
        headers: { ...cors, "Content-Type": "application/json" },
      });
    } catch (err) {
      OBSERVE.failure({ route: "http", operation: "http_request", phase: "request", error: err, startedAt });
      return new Response(JSON.stringify({ error: publicErrorMessage(err, config.sensitiveValues(env)) }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }
  },
  async scheduled(event, env, ctx) {
    const tasks = [];
    // AUTOPAY_CRON_TELEGRAM=off: cron still executes, only its Telegram notifications are dropped.
    const cronEnv = config.telegramCronSendsEnabled(env) ? env : { ...env, TELEGRAM_CRON_SILENT: "1" };
    if (useTurso(env)) {
      tasks.push(OBSERVE.watch(Promise.resolve().then(() => getTursoClient(env).execute("SELECT 1 AS ok")), { route: "cron", operation: "primary_probe", phase: "scheduled" }));
    }
    const cronExpr = String(event?.cron || "");
    if (cronExpr === "0 * * * *") {
      tasks.push(OBSERVE.watch(SYSTEM_AUTO.runHourlySystemCron(cronEnv, { autopayCycle: AUTOPAY_CYCLE }), { route: "cron", operation: "hourly_cron", phase: "scheduled" }));
    } else if (cronExpr === "0 1 * * *") {
      tasks.push(OBSERVE.watch(AUTOPAY_CYCLE.runAutopayCron(cronEnv, { stage: "08h" }), { route: "cron", operation: "autopay_08h", phase: "scheduled" }));
    } else if (cronExpr === "0 10 * * *") {
      tasks.push(OBSERVE.watch(AUTOPAY_CYCLE.runAutopayCron(cronEnv, { stage: "17h" }), { route: "cron", operation: "autopay_17h", phase: "scheduled" }));
    }
    if (tasks.length) {
      ctx.waitUntil(Promise.all(tasks));
    }
  },
};
