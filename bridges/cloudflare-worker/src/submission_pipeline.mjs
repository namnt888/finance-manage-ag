/** Purpose: Assemble ledger submission receipts; Owns: post-commit summaries, checkpoint and sheet timeout.
 * Dependencies: Injected commit/read/sync callbacks; Invariants: one commit, no retry after sheet failure.
 */
function durationMs(started) {
  return Math.round(performance.now() - started);
}

function asSheetError(error, timeoutMs) {
  const timedOut = error?.code === "SHEET_SYNC_TIMEOUT"
    || error?.name === "TimeoutError"
    || /timeout|timed out|abort/i.test(String(error?.message || error));
  return {
    status: timedOut ? "timeout" : "error",
    timeout_ms: timeoutMs,
    error: timedOut ? "GAS_SYNC_TIMEOUT" : "GAS_SYNC_FAILED",
    message: timedOut
      ? `GAS không phản hồi trong ${timeoutMs}ms. Giao dịch DB đã được lưu; không tự gọi lại.`
      : "GAS sync thất bại. Giao dịch DB đã được lưu.",
  };
}

async function callSheetSync(syncSheet, result, timeoutMs) {
  let timer;
  const controller = new AbortController();
  const operation = Promise.resolve().then(() => syncSheet(result, controller.signal));
  operation.catch(() => {});
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`GAS sync timed out after ${timeoutMs}ms`);
          error.code = "SHEET_SYNC_TIMEOUT";
          controller.abort(error);
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    return asSheetError(error, timeoutMs);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runSubmissionPipeline({
  commit,
  readCommitted,
  syncSheet,
  onCommitted,
  checkpointBeforeReads = false,
  sheetEnabled = Boolean(syncSheet),
  sheetTimeoutMs = 5000,
  sheetResponseKey = "sheet_sync",
  asyncSheetSync = false,
  backgroundWaitUntil = null,
}) {
  const started = performance.now();
  const dbStarted = performance.now();
  const committed = await commit();
  const commitMs = durationMs(dbStarted);

  const earlyWarnings = [];
  if (checkpointBeforeReads && onCommitted) {
    try { await onCommitted({ ...committed, [sheetResponseKey]: sheetEnabled ? { status: "pending" } : null }); }
    catch { earlyWarnings.push("idempotency_checkpoint_failed"); }
  }
  let committedState = {};
  try {
    committedState = await readCommitted(committed);
  } catch (error) {
    committedState = {
      updated_account: null,
      updated_debt: null,
      post_commit_warnings: ["post_commit_summary_failed"],
    };
  }
  const dbMs = durationMs(dbStarted);
  const result = { ...committed, ...committedState };
  if (earlyWarnings.length) result.post_commit_warnings = [...earlyWarnings, ...(result.post_commit_warnings || [])];
  if (onCommitted && !checkpointBeforeReads) {
    const checkpointResponse = {
      ...result,
      [sheetResponseKey]: sheetEnabled && syncSheet ? { status: "pending" } : null,
      db_commit_ms: commitMs,
      db_ms: dbMs,
      sheet_ms: 0,
      duration_ms: durationMs(started),
    };
    try {
      await onCommitted(checkpointResponse);
    } catch (error) {
      result.post_commit_warnings = [
        ...(result.post_commit_warnings || []),
        "idempotency_checkpoint_failed",
      ];
    }
  }

  const sheetStarted = performance.now();
  let sheetResult = null;
  if (sheetEnabled && syncSheet) {
    if (asyncSheetSync && typeof backgroundWaitUntil === "function") {
      backgroundWaitUntil(callSheetSync(syncSheet, result, sheetTimeoutMs).catch(() => {}));
      sheetResult = sheetResponseKey === "sheet_syncs"
        ? [{ status: "queued", mode: "background" }]
        : { status: "queued", mode: "background" };
    } else {
      sheetResult = await callSheetSync(syncSheet, result, sheetTimeoutMs);
    }
  }
  const sheetMs = sheetEnabled && syncSheet ? durationMs(sheetStarted) : 0;
  if (checkpointBeforeReads && [sheetResult].flat().some((s) => ["error", "timeout"].includes((s?.result ?? s)?.status))) {
    result.post_commit_warnings = [...(result.post_commit_warnings || []), "post_commit_sheet_failed"];
  }

  return {
    ...result,
    [sheetResponseKey]: sheetResult,
    db_commit_ms: commitMs,
    db_ms: dbMs,
    sheet_ms: sheetMs,
    duration_ms: durationMs(started),
  };
}
