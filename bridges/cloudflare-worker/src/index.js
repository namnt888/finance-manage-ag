import { createClient } from "@libsql/client/web";
import { translatePgToSqlite } from "./sql_compat.mjs";
import { BridgeError, SCHEMA_VERSION, createFullPowerTools, runIdempotent, validateWriteArgs } from "./fullpower.mjs";
import { runSubmissionPipeline } from "./submission_pipeline.mjs";
import { createFinanceCreateTools } from "./finance_create.mjs";
import { createAutopayCycleTools, getVnDateParts } from "./autopay_cycle.mjs";
import { createSystemAutomation } from "./system_automation.mjs";
import { MCP_CONTRACT, assertMcpToolRegistry, registryFingerprint } from "./mcp_contract.mjs";
import { extractTelegramClaimedBalance, formatTelegramBalanceCards, formatTelegramBalanceReconciliation, isTelegramBalanceReconciliation, resolveTelegramBalanceIntent } from "./telegram_balance.mjs";

/**
 * Zero-VPS Online Bridge & Mobile/iPad PWA UI (`bridges/cloudflare-worker/src/index.js`)
 * =======================================================================================
 * Endpoints:
 * 1. GET  /ui                -> Mobile & iPadOS Web Dashboard (Alternate UI, zero .env.local needed on iOS!)
 * 2. GET  /api/snapshot      -> Live JSON snapshot of 5 deterministic views (requires ?token=<BRIDGE_API_TOKEN> or Header)
 * 3. POST /api/submit-txn    -> Direct JSON transaction submission + auto Yield-Pocket routing + auto Google Sheet Sync (for Mistral Agent Function Calling)
 * 4. GET  /openapi.json      -> OpenAPI 3.1 spec for Mistral AI Studio / Le Chat Custom Connector
 * 5. POST /webhook/telegram  -> Telegram Bot (Text + Banking Screenshot Photo -> AI provider -> Turso/libSQL ledger + Sheet Sync)
 * 7. POST /mcp             -> MCP JSON-RPC (tools/list, tools/call). Database: Turso/libSQL primary, D1 read-only fallback.
 * 6. POST /webhook/samsung   -> Samsung Modes & Routines Webhook (Image base64/URL or Notification text -> Turso/libSQL ledger + Sheet Sync)
 */

function useTurso(env) {
  const mode = String(env.DB_BACKEND || "").trim().toLowerCase();
  return mode === "turso" || mode === "libsql";
}

function useD1(env) {
  const mode = String(env.DB_BACKEND || "").trim().toLowerCase();
  return mode === "d1" || (!mode && Boolean(env.DB));
}

function getDbBackend(env) {
  if (useTurso(env)) return "turso";
  if (useD1(env)) return "d1";
  return "postgres";
}

let tursoClient = null;
let tursoClientKey = null;
function getTursoClient(env) {
  const url = String(env.TURSO_DATABASE_URL || "").trim();
  const authToken = String(env.TURSO_AUTH_TOKEN || "").trim();
  if (!url || !authToken) throw new Error("Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN secret");
  const key = url + "\n" + authToken;
  if (!tursoClient || tursoClientKey !== key) {
    tursoClient = createClient({ url, authToken });
    tursoClientKey = key;
  }
  return tursoClient;
}

function resetTursoClient() {
  const staleClient = tursoClient;
  tursoClient = null;
  tursoClientKey = null;
  try {
    const closeResult = staleClient?.close();
    if (closeResult && typeof closeResult.catch === "function") closeResult.catch(() => {});
  } catch {}
}

const DATABASE_RUNTIME = {
  configuredPrimary: "turso",
  activeDatabase: null,
  fallbackActive: false,
  lastSuccessfulQueryAt: null,
  lastSuccessfulDatabase: null,
  lastError: null,
};

function isReadOnlySql(sql) {
  return /^\s*(?:SELECT|WITH|PRAGMA)\b/i.test(String(sql || ""));
}

function sanitizeDatabaseError(error) {
  const message = String(error?.message || error || "Unknown database error");
  if (/unauthorized|auth|token|credential/i.test(message)) return "database_authentication_failed";
  if (/timeout|timed out/i.test(message)) return "database_timeout";
  if (/quota|limit|blocked/i.test(message)) return "database_quota_blocked";
  if (/no such|syntax|input error/i.test(message)) return "database_query_error";
  return "database_unavailable";
}

async function withTimeout(promise, timeoutMs = 10000) {
  let timer;
  const operation = Promise.resolve(promise);
  operation.catch(() => {});
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Database query timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function recordDatabaseSuccess(backend, fallbackActive) {
  DATABASE_RUNTIME.activeDatabase = backend;
  DATABASE_RUNTIME.fallbackActive = fallbackActive;
  DATABASE_RUNTIME.lastSuccessfulQueryAt = new Date().toISOString();
  DATABASE_RUNTIME.lastSuccessfulDatabase = backend;
}

async function executeD1(env, sql, params = [], timeoutMs = 10000) {
  if (!env.DB) throw new Error("D1 fallback binding is unavailable");
  const { sql: sSql, params: sParams } = translatePgToSqlite(sql, params);
  const stmt = env.DB.prepare(sSql).bind(...sParams);
  const returnsRows = /\bRETURNING\b/i.test(sSql);
  const isWrite = /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sSql);
  if (isWrite && !returnsRows) {
    await withTimeout(stmt.run(), timeoutMs);
    return [];
  }
  const res = await withTimeout(stmt.all(), timeoutMs);
  return res.results || [];
}

async function executePostgres(env, sql, params = []) {
  const dbUrl = (env.NEON_DATABASE_URL || "").trim();
  const match = dbUrl.match(/@([^:/?]+)/);
  if (!match) throw new Error("Missing or invalid legacy Postgres URL");
  const res = await fetch(`https://${match[1]}/sql`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": dbUrl,
    },
    body: JSON.stringify({ query: sql, params }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Legacy Postgres HTTP ${res.status}`);
  const data = await res.json();
  return data.rows || [];
}

async function executeSqlTransaction(env, statements) {
  if (!Array.isArray(statements) || !statements.length) throw new Error("transaction requires statements");
  if (useTurso(env)) {
    const client = getTursoClient(env);
    let results;
    try {
      results = await withTimeout(
        client.batch(
          statements.map(({ sql, params = [] }) => {
            const translated = translatePgToSqlite(sql, params);
            return { sql: translated.sql, args: translated.params };
          }),
          "write"
        ),
        10000
      );
    } catch (error) {
      if (/timed out/i.test(String(error?.message || error))) resetTursoClient();
      throw error;
    }
    recordDatabaseSuccess("turso", false);
    return results;
  }
  if (useD1(env)) {
    const results = await withTimeout(
      env.DB.batch(statements.map(({ sql, params = [] }) => {
        const translated = translatePgToSqlite(sql, params);
        return env.DB.prepare(translated.sql).bind(...translated.params);
      })),
      10000
    );
    recordDatabaseSuccess("d1", true);
    return results;
  }
  throw new Error("atomic finance writes require Turso or D1; legacy Postgres is recovery-only");
}

async function queryPrimary(env, sql, params = [], timeoutMs = 10000) {
  if (!useTurso(env)) return await queryNeon(env, sql, params);
  const { sql: sSql, params: sParams } = translatePgToSqlite(sql, params);
  try {
    const result = await withTimeout(
      getTursoClient(env).execute({ sql: sSql, args: sParams }),
      timeoutMs
    );
    recordDatabaseSuccess("turso", false);
    return result.rows.map((row) => ({ ...row }));
  } catch (error) {
    const errorCode = sanitizeDatabaseError(error);
    if (errorCode === "database_timeout" || errorCode === "database_unavailable") resetTursoClient();
    DATABASE_RUNTIME.lastError = { code: errorCode, at: new Date().toISOString() };
    throw new Error(`${errorCode.toUpperCase()}: Turso is unavailable; stale fallback reads are disabled for post-commit sync`);
  }
}

async function queryNeon(env, sql, params = []) {
  if (useTurso(env)) {
    const { sql: sSql, params: sParams } = translatePgToSqlite(sql, params);
    try {
      const result = await withTimeout(getTursoClient(env).execute({ sql: sSql, args: sParams }), 10000);
      recordDatabaseSuccess("turso", false);
      return result.rows.map((row) => ({ ...row }));
    } catch (error) {
      const errorCode = sanitizeDatabaseError(error);
      if (errorCode === "database_timeout" || errorCode === "database_unavailable") resetTursoClient();
      DATABASE_RUNTIME.lastError = { code: errorCode, at: new Date().toISOString() };
      const allowReadFallback = String(env.DB_READ_FALLBACK_ENABLED || "true").toLowerCase() !== "false";
      if (isReadOnlySql(sql) && env.DB && allowReadFallback) {
        try {
          const fallbackRows = await executeD1(env, sql, params);
          recordDatabaseSuccess("d1", true);
          return fallbackRows;
        } catch (fallbackError) {
          DATABASE_RUNTIME.lastError = {
            code: "primary_and_fallback_unavailable",
            at: new Date().toISOString(),
            primary_error: errorCode,
            fallback_error: sanitizeDatabaseError(fallbackError),
          };
          throw new Error("PRIMARY_AND_FALLBACK_UNAVAILABLE: Turso and D1 could not serve this read request");
        }
      }
      throw new Error(`${errorCode.toUpperCase()}: Turso is unavailable; writes are not sent to D1 fallback`);
    }
  }
  if (useD1(env)) {
    const rows = await executeD1(env, sql, params);
    recordDatabaseSuccess("d1", true);
    return rows;
  }
  const rows = await executePostgres(env, sql, params);
  recordDatabaseSuccess("postgres", true);
  return rows;
}


function parseJsonObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function formatVietnamTimestamp(value) {
  if (!value) return "";
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    return String(value).replace(" ", "T").slice(0, 19);
  }
  return new Date(parsed.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 19);
}

function normalizeOccurredAt(value) {
  if (!value) return new Date().toISOString();
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(text)) {
    return new Date(`${text.replace(" ", "T")}+07:00`).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return new Date(`${text}T00:00:00+07:00`).toISOString();
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) throw new BridgeError("VALIDATION_ERROR", `Invalid occurred_at: ${value}`);
  return parsed.toISOString();
}

function foldVietnameseText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

function gasSyncTimeoutMs(env) {
  const configured = Number.parseInt(String(env.GAS_SYNC_TIMEOUT_MS || ""), 10);
  return Number.isFinite(configured) ? Math.min(5000, Math.max(3000, configured)) : 5000;
}

async function readBoundedJson(response, maxBytes = 65536) {
  const contentLength = Number.parseInt(response.headers.get("Content-Length") || "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new Error(`GAS response exceeded ${maxBytes} bytes`);
  }
  if (!response.body) return { status: response.status };
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`GAS response exceeded ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(buffer);
  try {
    return JSON.parse(text);
  } catch {
    return { status: response.status, body: text.slice(0, 512) };
  }
}

async function syncPersonSheetFromWorker(env, personName, cycleTag, externalSignal = null) {
  if (!personName) return null;
  const querySheet = (sql, params = []) => queryPrimary(env, sql, params);
  const pRows = await querySheet(
    `SELECT
       p.id, p.name,
       COALESCE(NULLIF(dc.sheet_url, ''), CASE WHEN p.sheet_url LIKE 'https://script.google.com/%' THEN p.sheet_url ELSE NULL END) AS gas_url,
       COALESCE(NULLIF(dc.spreadsheet_url, ''), p.sheet_url) AS spreadsheet_url,
       p.sheet_receipt_info,
       COALESCE(p.sheet_show_bank_account, false) AS sheet_show_bank_account,
       COALESCE(p.sheet_show_qr_image, false) AS sheet_show_qr_image
     FROM public.people p
     LEFT JOIN public.deploy_configs dc ON dc.person_id = p.id AND dc.type = 'people_sync'
     WHERE LOWER(p.name) = LOWER(TRIM($1)) OR LOWER(COALESCE(p.label, '')) = LOWER(TRIM($1))
     LIMIT 1`,
    [personName]
  );
  if (!pRows.length) {
    return {
      status: "skipped",
      reason: `Person not found: ${personName}`,
      person: personName,
      cycle_tag: cycleTag || null,
    };
  }
  if (!pRows[0].gas_url) {
    return {
      status: "skipped",
      reason: "No GAS Web App URL configured in deploy_configs or people.sheet_url",
      person: pRows[0].name,
      cycle_tag: cycleTag || null,
    };
  }
  const person = pRows[0];
  const txns = await querySheet(
    `SELECT
       t.id, t.type, t.subtype,
       t.occurred_at,
       t.notes,
       COALESCE(t.amount, 0) AS amount,
       COALESCE(t.cashback_share_percent, 0) AS cashback_share_percent,
       COALESCE(t.cashback_share_fixed, 0) AS cashback_share_fixed,
       COALESCE(t.shop_source, s.name, a.name, '') AS shop_source,
       COALESCE(t.recon, '') AS recon
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.shops s ON s.id = t.shop_id
     WHERE t.person_id = $1
       AND t.status = 'posted'
       AND COALESCE(t.is_sync_sheet, true) = true
       AND COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) = $2
     ORDER BY t.occurred_at ASC, t.created_at ASC`,
    [person.id, cycleTag]
  );

  const records = txns.map((r) => ({
    id: r.id,
    type: r.type,
    subtype: r.subtype,
    occurred_at: formatVietnamTimestamp(r.occurred_at),
    notes: r.notes || "",
    amount: Math.round(Number(r.amount || 0)),
    cashback_share_percent: Number(r.cashback_share_percent || 0) > 0 ? Number(r.cashback_share_percent) : "",
    cashback_share_fixed: Number(r.cashback_share_fixed || 0) > 0 ? Math.round(Number(r.cashback_share_fixed)) : "",
    shop_source: r.shop_source || "",
    recon: r.recon || "",
    cycle_tag: cycleTag,
  }));

  const receipt = parseJsonObject(person.sheet_receipt_info);
  const bankInfoStr =
    receipt.bank_receive && receipt.account_number && receipt.receiver_name
      ? `${receipt.bank_receive} ${receipt.account_number} ${receipt.receiver_name}`
      : "";

  const gasTimeoutMs = gasSyncTimeoutMs(env);
  try {
    const gasRes = await fetch(person.gas_url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "FULL_SYNC",
        table: "transactions",
        record: {
          cycle_tag: cycleTag,
          records,
          sheet_bank_info: bankInfoStr,
          sheet_full_img: receipt.sheet_full_img || "",
          sheet_show_bank_account: Boolean(person.sheet_show_bank_account),
          sheet_show_qr_image: Boolean(person.sheet_show_qr_image),
        },
      }),
      redirect: "follow",
      signal: externalSignal
        ? AbortSignal.any([externalSignal, AbortSignal.timeout(gasTimeoutMs)])
        : AbortSignal.timeout(gasTimeoutMs),
    });
    const gasJson = await readBoundedJson(gasRes);
    if (!gasRes.ok) {
      return {
        status: "error",
        person: person.name,
        cycle_tag: cycleTag,
        http_status: gasRes.status,
        count: records.length,
        gas: gasJson,
      };
    }
    return {
      status: "ok",
      person: person.name,
      cycle_tag: cycleTag,
      count: records.length,
      spreadsheet_url: person.spreadsheet_url || null,
      gas: gasJson,
    };
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || /timeout|timed out|abort/i.test(String(err?.message || err));
    return {
      status: timedOut ? "timeout" : "error",
      person: person.name,
      cycle_tag: cycleTag,
      count: records.length,
      timeout_ms: gasTimeoutMs,
      error: String(err?.message || err),
      message: timedOut
        ? `GAS không phản hồi trong ${gasTimeoutMs}ms. Giao dịch DB đã được giữ; không tự gọi lại.`
        : `GAS sync thất bại: ${err.message}. Giao dịch DB đã được giữ.`,
    };
  }
}

async function parseWithMistral(env, { text, imageBase64, imageUrl }) {
  const systemPrompt = `Bạn là trợ lý tài chính cho hệ thống finance-manage-ag.
Hãy bóc tách giao dịch từ tin nhắn hoặc ảnh chụp màn hình ngân hàng thành JSON duy nhất theo cấu trúc:
{
  "amount": <số tiền VND nguyên dương, ví dụ 30000000>,
  "type": "<expense | income | transfer>",
  "subtype": "<repayment | lent | null>",
  "account_name": "<tên thẻ, tài khoản hoặc hũ sinh lời, ví dụ: Vpbank Premier, VPBank, MSB Saving, MSB, Shinhan Premier, Shinhan, Shinhan Supreme, Shinhan Cashback 365, Vib Max, VPBank Diamond World, Vpbank Lady, MBB Bank, VIB>",
  "person_name": "<tên người nợ nếu có, ví dụ: Tuấn, Mom, Thái, Lâm, hoặc null>",
  "notes": "<nội dung giao dịch ngắn gọn>",
  "shop_source": "<tên merchant hoặc ngân hàng nếu có hoặc null>",
  "cashback_share_percent": <phần trăm chia cashback nếu có, mặc định 0>
}
Chỉ trả về JSON hợp lệ.`;

  const hasImage = Boolean(imageBase64 || imageUrl);
  const model = hasImage ? "pixtral-12b-2409" : "mistral-small-latest";
  const userContent = [];
  if (text) userContent.push({ type: "text", text });
  if (imageUrl) userContent.push({ type: "image_url", image_url: imageUrl });
  if (imageBase64) {
    const dataUri = imageBase64.startsWith("data:") ? imageBase64 : `data:image/jpeg;base64,${imageBase64}`;
    userContent.push({ type: "image_url", image_url: dataUri });
  }

  const res = await fetch("https://api.mistral.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.MISTRAL_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Mistral HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return JSON.parse(data.choices[0].message.content);
}

function inferCategoryName(parsed) {
  const explicit = parsed.category_name || parsed.category;
  if (explicit && String(explicit).trim()) return String(explicit).trim();
  const t = String(parsed.type || "expense").toLowerCase();
  const st = String(parsed.subtype || "").toLowerCase();
  const notes = String(parsed.notes || "");
  if (st === "repayment") return "Repayment";
  if (/hoàn tiền|refund/i.test(notes)) return "Refund";
  if (t === "transfer" || /chuyển|rút|internal transfer|pay .*sao kê/i.test(notes)) return "Internal Transfer";
  if (t === "income") {
    if (/lương|salary|salad\s*t\d+/i.test(notes)) return "Salary";
    return "Other Income";
  }
  if (/youtube|icloud|google one|tiền điện|tiền nước|internet|bill/i.test(notes)) return "Bills & Utilities";
  if (/ăn|uống|cơm|phở|bún|cafe|coffee|trà sữa|grabfood|shopeefood/i.test(notes)) return "Food & Dining";
  if (st === "lent") return "Withdraw";
  return "Uncategorized";
}

function computeCycleTagJs(isoStr, billingDay) {
  const d = isoStr ? new Date(isoStr) : new Date();
  const vn = new Date(d.getTime() + 7 * 3600 * 1000);
  let y = vn.getUTCFullYear();
  let m = vn.getUTCMonth() + 1;
  const day = vn.getUTCDate();
  if (billingDay && Number(billingDay) > 0 && day >= Number(billingDay)) {
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}

async function prepareParsedTxnToSqlite(env, parsed, lookup = null) {
  const txnId = crypto.randomUUID();
  const idempotencyKey = String(parsed.idempotency_key || "").trim() || null;
  const accountName = String(parsed.account_name || "").trim().toLowerCase();
  const acctRows = lookup
    ? [lookup.accountsByName.get(accountName)].filter(Boolean)
    : await queryNeon(env, "SELECT id, name, type, parent_id, billing_day FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [parsed.account_name]);
  if (!acctRows.length) throw new Error(`Account not found: ${parsed.account_name}`);
  let execAcct = acctRows[0];
  const amount = Math.abs(Number(parsed.amount || 0));
  const txnType = String(parsed.type || "expense").toLowerCase();
  const occurredAt = normalizeOccurredAt(parsed.occurred_at);
  const notes = String(parsed.notes || "Auto-submitted via Online Bridge").trim();
  const statements = [];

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
          sql: `INSERT INTO public.transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, persisted_cycle_tag, idempotency_key)
                VALUES ($1, $2, $2, 'expense', $3, $4, $5, $6, 'posted', $7, $8)`,
          params: [crypto.randomUUID(), amount, execAcct.id, xferCatId, occurredAt, `Rút ${execAcct.name} -> ${parentAcct.name} (${notes}) [txn:${txnId}]`, cycNow, idempotencyKey ? `${idempotencyKey}:yield-out` : null],
        },
        {
          sql: `INSERT INTO public.transactions (id, amount, final_price, type, account_id, category_id, occurred_at, notes, status, persisted_cycle_tag, idempotency_key)
                VALUES ($1, $2, $2, 'income', $3, $4, $5, $6, 'posted', $7, $8)`,
          params: [crypto.randomUUID(), amount, parentAcct.id, xferCatId, occurredAt, `Từ ${execAcct.name} chuyển sang (${notes}) [txn:${txnId}]`, cycNow, idempotencyKey ? `${idempotencyKey}:yield-in` : null],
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
    pairedTxnId = crypto.randomUUID();
    statements.push(
      {
        sql: `INSERT INTO public.transactions (
                id, amount, final_price, type, subtype, account_id, from_account_id, person_id, shop_id, shop_source,
                occurred_at, notes, status, persisted_cycle_tag, debt_cycle_tag,
                cashback_share_percent, cashback_share_fixed, is_sync_sheet, category_id, idempotency_key
              ) VALUES ($1, $2, $2, 'income', $3, $4, $5, $6, $7, $8, $9, $10, 'posted', $11, $12, $13, $14, $15, $16, $17)`,
        params: [
          pairedTxnId, amount, parsed.subtype || null, targetAccount.id, execAcct.id,
          personId, shopId, parsed.shop_source || null, occurredAt,
          `Từ ${execAcct.name} chuyển sang (${notes}) [txn:${txnId}]`,
          persistedCycle, debtCycle, sharePct, shareFix, parsed.is_sync_sheet === false ? 0 : 1,
          categoryRows[0].id, idempotencyKey ? `${idempotencyKey}:paired` : null,
        ],
      },
      {
        sql: `INSERT INTO public.transactions (
                id, amount, final_price, type, subtype, account_id, from_account_id, person_id, shop_id, shop_source,
                occurred_at, notes, status, persisted_cycle_tag, debt_cycle_tag,
                cashback_share_percent, cashback_share_fixed, is_sync_sheet, category_id, idempotency_key
              ) VALUES ($1, $2, $2, 'expense', $3, $4, $5, $6, $7, $8, $9, $10, 'posted', $11, $12, $13, $14, $15, $16, $17)`,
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
      sql: `INSERT INTO public.transactions (
              id, amount, final_price, type, subtype, account_id, person_id, shop_id, shop_source,
              occurred_at, notes, status, persisted_cycle_tag, debt_cycle_tag,
              cashback_share_percent, cashback_share_fixed, is_sync_sheet, category_id, idempotency_key
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'posted', $12, $13, $14, $15, $16, $17, $18)`,
      params: [
        txnId, amount, finalPrice, txnType, parsed.subtype || null, execAcct.id,
        personId, shopId, parsed.shop_source || null, occurredAt, notes,
        persistedCycle, debtCycle, sharePct, shareFix, parsed.is_sync_sheet === false ? 0 : 1,
        categoryRows[0].id, idempotencyKey,
      ],
    });
  }

  const primaryFingerprint = {
    account_id: execAcct.id,
    type: txnType === "transfer" ? "expense" : txnType,
    amount,
    occurred_at: occurredAt,
    notes,
  };
  return {
    statements,
    primary_statement_index: statements.length - 1,
    primary_fingerprint: primaryFingerprint,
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
      persisted_cycle_tag: persistedCycle,
      debt_cycle_tag: debtCycle,
      person_name: parsed.person_name || null,
      is_sync_sheet: parsed.is_sync_sheet !== false,
      idempotency_key: idempotencyKey,
    },
  };
}

function sqlStatementChangeCount(result) {
  return Number(result?.rowsAffected ?? result?.changes ?? result?.meta?.changes ?? 0);
}

function guardPreparedTransaction(prepared, parsed, batchAllowDuplicate = false) {
  const fingerprint = prepared.primary_fingerprint;
  const idempotencyKey = String(prepared.result?.idempotency_key || parsed.idempotency_key || "").trim() || null;
  const allowDuplicate = parsed.allow_duplicate === true || batchAllowDuplicate === true;
  if (!idempotencyKey && allowDuplicate) return { ...prepared, guarded_statements: prepared.statements };

  const guardedStatements = prepared.statements.map((statement) => {
    const values = statement.sql.match(/\bVALUES\s*\(([\s\S]*)\)\s*$/i);
    if (!values) throw new BridgeError("DUPLICATE_GUARD_ERROR", "transaction INSERT could not be guarded");
    const params = [...statement.params];
    const add = (value) => { params.push(value); return `$${params.length}`; };
    const keyRef = idempotencyKey ? add(idempotencyKey) : null;
    const accountRef = add(fingerprint.account_id);
    const typeRef = add(fingerprint.type);
    const amountRef = add(fingerprint.amount);
    const occurredRef = add(fingerprint.occurred_at);
    const notesRef = add(fingerprint.notes || "");
    const conditions = [];
    if (keyRef) conditions.push(`idempotency_key = ${keyRef}`);
    if (!allowDuplicate) {
      conditions.push(`(
        status = 'posted'
        AND account_id = ${accountRef}
        AND type = ${typeRef}
        AND amount = ${amountRef}
        AND occurred_at = ${occurredRef}
        AND COALESCE(notes, '') = ${notesRef}
        AND (
          julianday(created_at) >= julianday('now', '-10 minutes')
          OR (
            date(created_at) = date('now')
            AND julianday(occurred_at) = julianday(${occurredRef})
          )
        )
      )`);
    }
    const predicate = conditions.length ? conditions.join(" OR ") : "0";
    const prefix = statement.sql.slice(0, values.index).trimEnd();
    return {
      sql: `${prefix} SELECT ${values[1]} WHERE NOT EXISTS (
        SELECT 1 FROM public.transactions WHERE ${predicate}
      ) ON CONFLICT(idempotency_key) DO NOTHING`,
      params,
    };
  });
  return { ...prepared, guarded_statements: guardedStatements };
}

async function findDuplicateTransaction(env, prepared) {
  const fingerprint = prepared.primary_fingerprint;
  const idempotencyKey = String(prepared.result?.idempotency_key || "").trim() || null;
  const rows = await queryPrimary(
    env,
    `SELECT id, amount, type, account_id, occurred_at, notes, created_at, status,
            idempotency_key, persisted_cycle_tag, debt_cycle_tag
     FROM public.transactions
     WHERE (${idempotencyKey ? "idempotency_key = $1 OR (" : ""}
              status = 'posted'
              AND account_id = ${idempotencyKey ? "$2" : "$1"}
              AND type = ${idempotencyKey ? "$3" : "$2"}
              AND amount = ${idempotencyKey ? "$4" : "$3"}
              AND occurred_at = ${idempotencyKey ? "$5" : "$4"}
              AND COALESCE(notes, '') = ${idempotencyKey ? "$6" : "$5"}
            ${idempotencyKey ? ")" : ""}
       )
     ORDER BY created_at DESC
     LIMIT 1`,
    idempotencyKey
      ? [idempotencyKey, fingerprint.account_id, fingerprint.type, fingerprint.amount, fingerprint.occurred_at, fingerprint.notes || ""]
      : [fingerprint.account_id, fingerprint.type, fingerprint.amount, fingerprint.occurred_at, fingerprint.notes || ""],
  );
  return rows[0] || null;
}

function duplicateSubmitResult(prepared, original) {
  return {
    ...prepared.result,
    id: original?.id || prepared.result.id,
    duplicate_skipped: true,
    inserted: false,
    warning_code: "DUPLICATE_TRANSACTION_SKIPPED",
    warning: "A matching posted transaction already exists; no ledger row was inserted.",
    original_transaction: original,
  };
}

async function submitParsedTxnToSqlite(env, parsed) {
  const prepared = guardPreparedTransaction(await prepareParsedTxnToSqlite(env, parsed), parsed);
  const results = await executeSqlTransaction(env, prepared.guarded_statements);
  const primaryResult = results[prepared.primary_statement_index];
  if (sqlStatementChangeCount(primaryResult) === 0) {
    return duplicateSubmitResult(prepared, await findDuplicateTransaction(env, prepared));
  }
  return { ...prepared.result, inserted: true, duplicate_skipped: false };
}

async function submitParsedTxnToNeon(env, parsed, onCommitted = null) {
  const occurredAt = parsed.occurred_at ? normalizeOccurredAt(parsed.occurred_at) : null;
  const warnings = String(occurredAt || "").slice(0, 10) > isoDateTodayVietnam()
    ? ["future_occurred_at"]
    : [];
  return await runSubmissionPipeline({
    commit: async () => {
      let txnResult;
      if (useD1(env) || useTurso(env)) {
        txnResult = await submitParsedTxnToSqlite(env, parsed);
      } else {
        const rows = await queryNeon(
          env,
          `SELECT public.submit_agent_txn(
            $1::numeric, $2::text, $3::text, $4::text, $5::text,
            COALESCE($6::timestamptz, now()), $7::text, $8::text, $9::numeric, $10::numeric, $11::text, $12::text
          ) AS result`,
          [
            Number(parsed.amount),
            parsed.type || "expense",
            parsed.account_name,
            parsed.person_name || null,
            parsed.notes || "Auto-submitted via Online Bridge",
            occurredAt,
            parsed.subtype || null,
            parsed.shop_source || null,
            Number(parsed.cashback_share_percent || 0),
            Number(parsed.cashback_share_fixed || 0),
            parsed.persisted_cycle_tag || null,
            parsed.debt_cycle_tag || null,
          ]
        );
        txnResult = rows[0]?.result || rows[0];
        if (txnResult?.id) {
          const categoryName = inferCategoryName(parsed);
          const categoryRows = await queryNeon(
            env,
            `SELECT id, name FROM public.categories
             WHERE LOWER(name) = LOWER(TRIM($1)) OR LOWER(COALESCE(code, '')) = LOWER(TRIM($1))
             LIMIT 1`,
            [categoryName]
          );
          if (!categoryRows[0]?.id) throw new BridgeError("CATEGORY_NOT_FOUND", `Category not found: ${categoryName}`);
          await queryNeon(
            env,
            "UPDATE public.transactions SET category_id = $1::uuid WHERE id = $2::uuid",
            [categoryRows[0].id, txnResult.id]
          );
          txnResult.category_id = categoryRows[0].id;
          txnResult.category_name = categoryRows[0].name;
        }
        if (txnResult?.id && parsed.is_sync_sheet === false) {
          await queryNeon(env, "UPDATE public.transactions SET is_sync_sheet = false WHERE id = $1::uuid", [txnResult.id]);
          txnResult.is_sync_sheet = false;
        }
      }
      return { ...txnResult, warnings };
    },
    readCommitted: async (txnResult) => {
      const targetAcct = txnResult?.executed_account || parsed.account_name;
      const cycleTag = txnResult?.debt_cycle_tag || txnResult?.persisted_cycle_tag;
      const [updatedAccount, updatedTargetAccount, updatedDebt] = await Promise.all([
          parsed.skip_account_summary ? Promise.resolve(null) : getAccountCardSummary(env, targetAcct, true),
          parsed.skip_account_summary || !txnResult?.target_account_name
            ? Promise.resolve(null)
            : getAccountCardSummary(env, txnResult.target_account_name, true),
          parsed.person_name ? getPersonDebtSummary(env, parsed.person_name, cycleTag, true) : Promise.resolve(null),
      ]);
      return { updated_account: updatedAccount, updated_target_account: updatedTargetAccount, updated_debt: updatedDebt };
    },
    syncSheet: (txnResult, signal) => txnResult?.duplicate_skipped
      ? Promise.resolve({ status: "skipped_duplicate" })
      : syncPersonSheetFromWorker(
          env,
          parsed.person_name,
          txnResult?.debt_cycle_tag || txnResult?.persisted_cycle_tag,
          signal
        ),
    sheetEnabled: Boolean(parsed.person_name && !parsed.skip_sheet_sync && parsed.is_sync_sheet !== false),
    sheetTimeoutMs: gasSyncTimeoutMs(env),
    onCommitted,
  });
}

async function submitBatchTxnsToNeon(env, args = {}, onCommitted = null) {
  const items = Array.isArray(args.transactions) ? args.transactions : [];
  if (!items.length) throw new Error("transactions array is required and must be non-empty");
  const doSyncSheet = args.sync_sheet !== false;
  const syncTargets = new Set();
  const touchedAccounts = new Set();
  const debtTargets = new Set();

  return await runSubmissionPipeline({
    commit: async () => {
      const results = [];
      if (useTurso(env) || useD1(env)) {
        const [accounts, people, categories, shops] = await Promise.all([
          queryNeon(env, "SELECT id, name, type, parent_id, billing_day FROM public.accounts"),
          queryNeon(env, "SELECT id, name, label FROM public.people"),
          queryNeon(env, "SELECT id, name, code FROM public.categories"),
          queryNeon(env, "SELECT id, name FROM public.shops"),
        ]);
        const lookup = {
          accountsByName: new Map(accounts.map((row) => [String(row.name).trim().toLowerCase(), row])),
          accountsById: new Map(accounts.map((row) => [String(row.id), row])),
          people,
          categoriesByName: new Map(categories.map((row) => [String(row.name).trim().toLowerCase(), row])),
          categoriesByCode: new Map(categories.filter((row) => row.code).map((row) => [String(row.code).trim().toLowerCase(), row])),
          shopsByName: new Map(shops.map((row) => [String(row.name).trim().toLowerCase(), row])),
        };
        const prepared = await Promise.all(items.map(async (item) =>
          guardPreparedTransaction(
            await prepareParsedTxnToSqlite(env, item, lookup),
            item,
            args.allow_duplicate === true,
          )));
        const execution = await executeSqlTransaction(env, prepared.flatMap((entry) => entry.guarded_statements));
        let statementOffset = 0;
        for (let index = 0; index < prepared.length; index += 1) {
          const entry = prepared[index];
          const primaryResult = execution[statementOffset + entry.primary_statement_index];
          statementOffset += entry.guarded_statements.length;
          if (sqlStatementChangeCount(primaryResult) === 0) {
            results.push({
              index,
              transaction: duplicateSubmitResult(entry, await findDuplicateTransaction(env, entry)),
            });
          } else {
            results.push({
              index,
              transaction: { ...entry.result, inserted: true, duplicate_skipped: false },
            });
          }
        }
      } else {
        for (let index = 0; index < items.length; index += 1) {
          const transaction = await submitParsedTxnToNeon(env, {
            ...items[index],
            skip_sheet_sync: true,
            skip_account_summary: true,
          });
          results.push({
            index,
            transaction: { ...transaction, inserted: transaction?.duplicate_skipped !== true, duplicate_skipped: false },
          });
        }
      }

      for (let index = 0; index < results.length; index += 1) {
        const item = items[index];
        const result = results[index].transaction;
        if (result?.inserted && result?.executed_account) touchedAccounts.add(result.executed_account);
        if (result?.inserted && result?.target_account_name) touchedAccounts.add(result.target_account_name);
        if (result?.inserted && item.account_name) touchedAccounts.add(item.account_name);
        const cycle = result?.debt_cycle_tag || result?.persisted_cycle_tag;
        if (result?.inserted && item.person_name && cycle) {
          debtTargets.add(`${item.person_name}|||${cycle}`);
          if (doSyncSheet && item.is_sync_sheet !== false) syncTargets.add(`${item.person_name}|||${cycle}`);
        }
      }
      return {
        count: results.length,
        inserted_count: results.filter((entry) => entry.transaction?.inserted).length,
        duplicate_skipped_count: results.filter((entry) => entry.transaction?.duplicate_skipped).length,
        results,
      };
    },
    readCommitted: async (committed) => {
      const [updatedAccounts, updatedDebts] = await Promise.all([
        Promise.all([...touchedAccounts].map((name) => getAccountCardSummary(env, name, true))),
        Promise.all([...debtTargets].map((key) => {
          const [personName, cycleTag] = key.split("|||");
          return getPersonDebtSummary(env, personName, cycleTag, true)
            .then((debt) => ({ person_name: personName, cycle_tag: cycleTag, debt }));
        })),
      ]);
      const accounts = updatedAccounts.filter(Boolean);
      for (const item of committed.results) {
        const accountName = String(item.transaction?.executed_account || "").toLowerCase();
        item.transaction.updated_account = accounts.find((account) =>
          String(account.account_name || "").toLowerCase() === accountName
        ) || null;
        const targetAccountName = String(item.transaction?.target_account_name || "").toLowerCase();
        item.transaction.updated_target_account = targetAccountName
          ? accounts.find((account) => String(account.account_name || "").toLowerCase() === targetAccountName) || null
          : null;
        const personName = String(item.transaction?.person_name || items[item.index]?.person_name || "").toLowerCase();
        const cycleTag = String(item.transaction?.debt_cycle_tag || item.transaction?.persisted_cycle_tag || "");
        item.transaction.updated_debt = updatedDebts.find((entry) =>
          String(entry.person_name).toLowerCase() === personName && String(entry.cycle_tag) === cycleTag
        )?.debt || null;
      }
      return {
        updated_accounts: accounts,
        updated_debts: updatedDebts,
      };
    },
    syncSheet: async (_committed, signal) => await Promise.all([...syncTargets].map(async (key) => {
      const [person, cycle] = key.split("|||");
      return {
        person,
        cycle,
        result: await syncPersonSheetFromWorker(env, person, cycle, signal),
      };
    })),
    sheetEnabled: doSyncSheet && items.some((item) => item.person_name && item.is_sync_sheet !== false),
    sheetTimeoutMs: gasSyncTimeoutMs(env),
    sheetResponseKey: "sheet_syncs",
    onCommitted,
  });
}

async function getAccountCardSummary(env, accountName, primaryOnly = false) {
  if (!accountName) return null;
  const read = primaryOnly ? queryPrimary : queryNeon;
  const balances = await read(
    env,
    `SELECT b.account_id, b.account_name, b.type, b.own_balance, b.available_balance,
            (SELECT COALESCE(SUM(yb.own_balance), 0)
             FROM public.accounts ya
             JOIN public.v_account_available_balance yb ON yb.account_id = ya.id
             WHERE ya.parent_id = b.account_id AND ya.is_active = true) AS yield_balance,
            CASE WHEN b.type = 'credit_card'
              THEN (COALESCE(b.effective_credit_limit, 0) - COALESCE(b.available_balance, 0))
              ELSE NULL
            END AS utilized_debt,
            b.effective_credit_limit, b.billing_day, b.payment_due_day
     FROM public.v_account_available_balance b
     WHERE LOWER(b.account_name) = LOWER($1)
     LIMIT 1`,
    [accountName]
  );
  if (!balances.length) return null;
  const balance = balances[0];
  const cashback = balance.type === "credit_card"
    ? await read(
        env,
        `SELECT cycle_tag, spent_amount, est_cashback, max_cashback_cap,
                remaining_cb_cap, is_min_spend_met, min_spend_needed
         FROM public.v_card_cycle_cashback
         WHERE account_id = $1 AND cycle_tag IS NOT NULL
         ORDER BY cycle_tag DESC LIMIT 1`,
        [balance.account_id]
      )
    : [];
  return { ...balance, ...(cashback[0] || {}) };
}

async function resolveTransactionForMutation(env, args = {}) {
  const rawId = String(args.txn_id || "").trim();
  if (rawId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawId)) {
      return { status: "invalid_id", txn_id: rawId, candidates: [] };
    }
    return { status: "resolved", txn_id: rawId, candidates: [{ id: rawId }] };
  }

  const params = [];
  const predicates = ["t.status = 'posted'"];
  const add = (value) => { params.push(value); return `$${params.length}`; };
  if (args.account_name) {
    const ref = add(`%${String(args.account_name).trim()}%`);
    predicates.push(`LOWER(COALESCE(a.name, '')) LIKE LOWER(${ref})`);
  }
  if (args.person_name) {
    const ref = add(`%${String(args.person_name).trim()}%`);
    predicates.push(`(LOWER(COALESCE(p.name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(p.label, '')) LIKE LOWER(${ref}))`);
  }
  if (args.amount !== undefined) {
    const amount = Number(args.amount);
    const ref = add(amount);
    predicates.push(`(ABS(t.amount - ${ref}) < 0.01 OR ABS(t.final_price - ${ref}) < 0.01)`);
  }
  if (args.final_price !== undefined) {
    const finalPrice = Number(args.final_price);
    const ref = add(finalPrice);
    predicates.push(`ABS(t.final_price - ${ref}) < 0.01`);
  }
  if (args.notes || args.keyword) {
    const ref = add(`%${String(args.notes || args.keyword).trim()}%`);
    predicates.push(`(LOWER(COALESCE(t.notes, '')) LIKE LOWER(${ref})
      OR LOWER(COALESCE(s.name, '')) LIKE LOWER(${ref})
      OR LOWER(COALESCE(t.shop_source, '')) LIKE LOWER(${ref})
      OR LOWER(COALESCE(a.name, '')) LIKE LOWER(${ref})
      OR LOWER(COALESCE(c.name, '')) LIKE LOWER(${ref})
      OR LOWER(COALESCE(p.name, '')) LIKE LOWER(${ref})
      OR LOWER(COALESCE(p.label, '')) LIKE LOWER(${ref}))`);
  }
  if (args.occurred_at) {
    const date = String(args.occurred_at).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      predicates.push(`substr(CAST(t.occurred_at AS TEXT), 1, 10) = ${add(date)}`);
    }
  }
  if (args.cycle_tag || args.persisted_cycle_tag || args.debt_cycle_tag) {
    const cycle = String(args.cycle_tag || args.persisted_cycle_tag || args.debt_cycle_tag).trim();
    const ref = add(cycle);
    predicates.push(`(COALESCE(t.persisted_cycle_tag, '') = ${ref} OR COALESCE(t.debt_cycle_tag, '') = ${ref})`);
  }

  const limitRef = add(200);
  let rows = await queryNeon(
    env,
    `SELECT t.id, t.occurred_at, t.notes, t.amount, t.final_price,
            a.name AS account_name, p.name AS person_name, c.name AS category_name
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.people p ON p.id = t.person_id
     LEFT JOIN public.shops s ON s.id = t.shop_id
     LEFT JOIN public.categories c ON c.id = t.category_id
     WHERE ${predicates.join(" AND ")}
     ORDER BY t.occurred_at DESC, t.created_at DESC
     LIMIT ${limitRef}`,
    params
  );

  if (args.person_name) {
    const wanted = foldVietnameseText(args.person_name);
    rows = rows.filter((row) => {
      const person = foldVietnameseText(row.person_name || "");
      return person.includes(wanted) || wanted.includes(person);
    });
  }
  const unique = rows.slice(0, 10);
  if (unique.length === 1) return { status: "resolved", txn_id: unique[0].id, candidates: unique };
  if (unique.length > 1) return { status: "multiple", txn_id: null, candidates: unique };
  return { status: "not_found", txn_id: null, candidates: [] };
}

async function getPersonDebtSummary(env, personName, cycleTag, primaryOnly = false) {
  if (!personName) return null;
  const read = primaryOnly ? queryPrimary : queryNeon;
  const rows = await read(
    env,
    `SELECT person_id, person_name, person_label, debt_cycle_tag,
            total_original, total_cashback, total_final_price, total_repaid, net_debt, txn_count
     FROM public.v_person_cycle_debt
     WHERE LOWER(person_name) = LOWER(TRIM($1))
       OR LOWER(COALESCE(person_label, '')) = LOWER(TRIM($1))`,
    [personName]
  );
  const wantedFold = foldVietnameseText(personName);
  const matches = rows.filter((row) =>
    foldVietnameseText(row.person_name).includes(wantedFold)
    || foldVietnameseText(row.person_label || "").includes(wantedFold)
  );
  if (cycleTag) return matches.find((row) => String(row.debt_cycle_tag) === String(cycleTag)) || null;
  return matches.length ? matches : null;
}

async function deleteTxnFromNeon(env, txnId, confirm = false, args = {}) {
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
  const found = await queryNeon(
    env,
    `SELECT t.id, t.occurred_at, t.type, t.subtype, t.amount, t.notes,
            t.cashback_share_percent, t.cashback_share_fixed,
            t.debt_cycle_tag, t.persisted_cycle_tag, t.shop_source,
            COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
            COALESCE(t.recon_status, 'unreconciled') AS recon_status,
            t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
            a.name AS account_name, p.name AS person_name, s.name AS shop_name
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.people p ON p.id = t.person_id
     LEFT JOIN public.shops s ON s.id = t.shop_id
     WHERE t.id = $1::uuid
     LIMIT 1`,
    [String(txnId).trim()]
  );
  if (!found.length) {
    return { status: "not_found", txn_id: txnId };
  }
  const backup = found[0];
  await assertTransactionsUnlocked(env, [backup.id], args.override_lock);
  const cascadeCandidates = await queryNeon(
    env,
    `SELECT id
     FROM public.transactions
     WHERE id <> $1::uuid
       AND amount = $2::numeric
       AND ABS(EXTRACT(EPOCH FROM (occurred_at - $3::timestamptz))) <= 2
       AND (notes LIKE 'Rút % -> %' OR notes LIKE 'Từ % chuyển sang%')`,
    [backup.id, backup.amount, backup.occurred_at]
  );
  await assertTransactionsUnlocked(env, cascadeCandidates.map((row) => row.id), args.override_lock);
  if (!confirm) {
    return {
      status: "confirmation_required",
      message: "Chưa xoá! Hãy hiển thị bản backup này cho người dùng xác nhận trước khi gọi lại với confirm=true.",
      backup,
    };
  }
  const candidateIds = [backup.id, ...cascadeCandidates.map((row) => String(row.id))];
  const deleteRefs = candidateIds.map((_, index) => `$${index + 1}::uuid`).join(", ");
  const lockPredicate = args.override_lock === true
    ? "1=1"
    : "COALESCE(recon_status, 'unreconciled') <> 'locked'";
  const deleted = await executeSqlTransaction(env, [{
    sql: `DELETE FROM public.transactions
          WHERE id IN (${deleteRefs})
            AND ${lockPredicate}
            AND (
              SELECT COUNT(*)
              FROM public.transactions
              WHERE id IN (${deleteRefs})
                AND ${lockPredicate}
            ) = ${candidateIds.length}
          RETURNING id`,
    params: candidateIds,
  }]);
  const deletedRows = deleted?.[0]?.rows || deleted?.[0]?.results || [];
  if (deletedRows.length !== candidateIds.length) {
    throw new BridgeError("LOCKED_RECONCILED_TXN", "A selected or cascade transaction became locked before delete; no transaction was deleted.");
  }
  const cascadeRows = deletedRows.filter((row) => String(row.id) !== String(backup.id));
  let sheetSync = null;
  if (backup.person_name && Boolean(backup.is_sync_sheet)) {
    const cycleTag = backup.debt_cycle_tag || backup.persisted_cycle_tag;
    sheetSync = await syncPersonSheetFromWorker(env, backup.person_name, cycleTag).catch((e) => ({
      status: "error",
      error: e.message,
    }));
  }
  const updatedAccount = await getAccountCardSummary(env, backup.account_name, true);
  return {
    status: "deleted",
    deleted_backup: backup,
    cascade_deleted_count: cascadeRows.length,
    sheet_sync: sheetSync,
    updated_account: updatedAccount,
  };
}

function validateTxnIds(txnIds) {
  if (!Array.isArray(txnIds) || !txnIds.length) {
    throw new BridgeError("VALIDATION_ERROR", "txn_ids must be a non-empty UUID array");
  }
  if (txnIds.length > 100) {
    throw new BridgeError("VALIDATION_ERROR", "txn_ids accepts at most 100 transaction IDs");
  }
  const unique = [...new Set(txnIds.map((id) => String(id || "").trim()))];
  if (unique.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
    throw new BridgeError("VALIDATION_ERROR", "txn_ids must contain only full UUIDs");
  }
  return unique;
}

async function deleteTxnsBatchFromNeon(env, args = {}, onCommitted = null) {
  const started = performance.now();
  const txnIds = validateTxnIds(args.txn_ids);
  const refs = txnIds.map((_, index) => `$${index + 1}::uuid`).join(", ");
  const backups = await queryPrimary(
    env,
    `SELECT t.id, t.occurred_at, t.type, t.subtype, t.amount, t.final_price, t.notes,
            t.cashback_share_percent, t.cashback_share_fixed,
            t.debt_cycle_tag, t.persisted_cycle_tag, t.shop_source,
            COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
            COALESCE(t.recon_status, 'unreconciled') AS recon_status,
            t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
            a.name AS account_name, p.name AS person_name, s.name AS shop_name
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.people p ON p.id = t.person_id
     LEFT JOIN public.shops s ON s.id = t.shop_id
     WHERE t.id IN (${refs})`,
    txnIds
  );
  const foundIds = new Set(backups.map((row) => String(row.id)));
  const missingIds = txnIds.filter((id) => !foundIds.has(id));
  const cascadeParams = [];
  const cascadePredicates = backups.map((row) => {
    const markerRef = `$${txnIds.length + cascadeParams.push(`%[txn:${row.id}]%`)}`;
    return `(notes LIKE ${markerRef}
      AND (notes LIKE 'Rút % -> %' OR notes LIKE 'Từ % chuyển sang%'))`;
  });
  const cascadeBackups = cascadePredicates.length
    ? await queryPrimary(
        env,
        `SELECT t.id, t.occurred_at, t.type, t.subtype, t.amount, t.final_price, t.notes,
                t.cashback_share_percent, t.cashback_share_fixed,
                t.debt_cycle_tag, t.persisted_cycle_tag, t.shop_source,
                COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
                COALESCE(t.recon_status, 'unreconciled') AS recon_status,
                t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
                a.name AS account_name, p.name AS person_name, s.name AS shop_name
         FROM public.transactions t
         LEFT JOIN public.accounts a ON a.id = t.account_id
         LEFT JOIN public.people p ON p.id = t.person_id
         LEFT JOIN public.shops s ON s.id = t.shop_id
         WHERE t.id NOT IN (${refs})
           AND (${cascadePredicates.join(" OR ")})`,
        [...txnIds, ...cascadeParams]
      )
    : [];
  await assertTransactionsUnlocked(
    env,
    [...cascadeBackups, ...backups].map((row) => row.id),
    args.override_lock
  );
  if (args.confirm !== true) {
    return {
      status: "confirmation_required",
      txn_ids: txnIds,
      backup: backups,
      cascade_backup: cascadeBackups,
      deleted_preview_ids: [...cascadeBackups.map((row) => row.id), ...backups.map((row) => row.id)],
      missing_ids: missingIds,
      message: "Chưa xoá. Hãy xem backup/missing_ids, sau đó gọi lại cùng txn_ids với confirm=true.",
      duration_ms: Math.round(performance.now() - started),
    };
  }
  if (missingIds.length) {
    return {
      status: "not_found",
      txn_ids: txnIds,
      missing_ids: missingIds,
      backup: backups,
      message: "Một hoặc nhiều transaction không tồn tại; không có bản ghi nào bị xoá.",
      duration_ms: Math.round(performance.now() - started),
    };
  }

  const accountNames = new Set(
    [...backups, ...cascadeBackups].map((row) => row.account_name).filter(Boolean)
  );
  const debtTargets = new Set(backups
    .filter((row) => row.person_name)
    .map((row) => `${row.person_name}|||${row.debt_cycle_tag || row.persisted_cycle_tag || ""}`));
  const sheetTargets = new Set(backups
    .filter((row) => row.person_name && Boolean(row.is_sync_sheet))
    .map((row) => `${row.person_name}|||${row.debt_cycle_tag || row.persisted_cycle_tag || ""}`));

  return await runSubmissionPipeline({
    commit: async () => {
      const allDeleteIds = [...cascadeBackups.map((row) => String(row.id)), ...txnIds];
      const allRefs = allDeleteIds.map((_, index) => `$${index + 1}::uuid`).join(", ");
      const lockPredicate = args.override_lock === true
        ? "1=1"
        : "COALESCE(recon_status, 'unreconciled') <> 'locked'";
      const deleteGuard = `(SELECT COUNT(*) FROM public.transactions WHERE id IN (${allRefs}) AND ${lockPredicate}) = ${allDeleteIds.length}`;
      const transactionResults = await executeSqlTransaction(env, [
        {
          sql: `DELETE FROM public.transactions
                WHERE ${deleteGuard}
                  AND id IN (${allRefs})
                  AND ${lockPredicate}
                RETURNING id`,
          params: allDeleteIds,
        },
      ]);
      const deleted = (transactionResults?.[0]?.rows || transactionResults?.[0]?.results || [])
        .map((row) => String(row.id));
      if (deleted.length !== allDeleteIds.length) {
        throw new BridgeError("LOCKED_RECONCILED_TXN", "A requested or cascade transaction changed lock state before commit; no partial delete was applied.");
      }
      const requestedSet = new Set(txnIds.map(String));
      const exactDeleted = deleted.filter((id) => requestedSet.has(id));
      const cascadeDeleted = deleted.filter((id) => !requestedSet.has(id));
      return {
        status: "deleted",
        requested_ids: txnIds,
        deleted_ids: [...cascadeDeleted, ...exactDeleted],
        cascade_deleted_ids: cascadeDeleted,
        deleted_backups: [...cascadeBackups, ...backups],
      };
    },
    readCommitted: async () => {
      const [updatedAccounts, updatedDebts] = await Promise.all([
        Promise.all([...accountNames].map((name) => getAccountCardSummary(env, name, true))),
        Promise.all([...debtTargets].map(async (key) => {
          const [personName, cycleTag] = key.split("|||");
          return {
            person_name: personName,
            cycle_tag: cycleTag || null,
            debt: await getPersonDebtSummary(env, personName, cycleTag || null, true),
          };
        })),
      ]);
      return {
        updated_accounts: updatedAccounts.filter(Boolean),
        updated_debts: updatedDebts,
      };
    },
    syncSheet: async (_committed, signal) => await Promise.all([...sheetTargets].map(async (key) => {
      const [person, cycle] = key.split("|||");
      return {
        person,
        cycle,
        result: await syncPersonSheetFromWorker(env, person, cycle || null, signal),
      };
    })),
    sheetEnabled: sheetTargets.size > 0,
    sheetTimeoutMs: gasSyncTimeoutMs(env),
    sheetResponseKey: "sheet_syncs",
    onCommitted,
  });
}

async function updateTxnInNeon(env, args = {}) {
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
    Object.prototype.hasOwnProperty.call(args, "txn_id") || Object.prototype.hasOwnProperty.call(changes, field)
  ) ? changeValue(field) : undefined;
  const found = await queryNeon(
    env,
    `SELECT t.id, t.type, t.subtype, t.occurred_at, t.notes, t.amount, t.final_price, t.shop_source,
            t.from_account_id, t.account_id, t.person_id, t.cashback_share_percent, t.cashback_share_fixed,
            fa.name AS target_account_name,
            COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
            COALESCE(t.recon_status, 'unreconciled') AS recon_status,
            t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
            t.debt_cycle_tag, t.persisted_cycle_tag,
            a.name AS account_name, a.type AS account_type, a.billing_day,
            p.name AS person_name, c.name AS category_name
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.accounts fa ON fa.id = t.from_account_id
     LEFT JOIN public.people p ON p.id = t.person_id
     LEFT JOIN public.categories c ON c.id = t.category_id
     WHERE t.id = $1::uuid
     LIMIT 1`,
    [txnId]
  );
  if (!found.length) return { status: "not_found", txn_id: txnId };
  const before = found[0];
  await assertTransactionsUnlocked(env, [txnId], args.override_lock);

  let categoryId = null;
  const categoryNameUpdate = fieldUpdate("category_name");
  let categoryNameAfter = before.category_name || null;
  if (categoryNameUpdate !== undefined) {
    const cRows = await queryNeon(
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
      const people = await queryNeon(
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
      const aRows = await queryNeon(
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
      const aRows = await queryNeon(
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
    const aRows = await queryNeon(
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
    const aRows = await queryNeon(
      env,
      `SELECT id, name FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1`,
      [String(accountNameUpdate)]
    );
    if (!aRows.length) return { status: "error", message: `Account not found: ${accountNameUpdate}` };
    resolvedAccountId = aRows[0].id;
    resolvedAccountName = aRows[0].name;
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

  if (args.confirm !== true) {
    return {
      status: "confirmation_required",
      txn_id: txnId,
      changed_fields: changedFields,
      before,
      after_preview: afterPreview,
      warning: "No data changed. Review before/after_preview, then call again with confirm=true.",
    };
  }
  const idRef = pushParam(txnId);
  const lockCondition = args.override_lock === true
    ? "1=1"
    : "COALESCE(recon_status, 'unreconciled') <> 'locked'";
  const updated = await queryNeon(
    env,
    `UPDATE public.transactions SET ${sets.join(", ")} WHERE id = ${idRef}::uuid
       AND ${lockCondition}
     RETURNING id, type, subtype, occurred_at, notes, amount, final_price, shop_source, from_account_id, is_sync_sheet, category_id, persisted_cycle_tag, debt_cycle_tag, recon_status, reconciled_at, reconciled_by, recon_checkpoint_id`,
    params
  );
  if (!updated.length && before.recon_status === "locked" && args.override_lock !== true) {
    throw new BridgeError("LOCKED_RECONCILED_TXN", `Transaction ${txnId} was locked after preview; update was not applied.`);
  }

  let sheetSync = null;
  const sheetTargets = new Map();
  if (before.person_name && isSyncSheetUpdate !== false
      && (Boolean(before.is_sync_sheet) || isSyncSheetUpdate !== undefined)) {
    sheetTargets.set(before.person_name, before.debt_cycle_tag || before.persisted_cycle_tag);
  }
  if (resolvedPersonName && isSyncSheetUpdate !== false) {
    const afterCycle = debtCycleUpdate || persistedCycleUpdate
      || updated[0]?.debt_cycle_tag || updated[0]?.persisted_cycle_tag
      || before.debt_cycle_tag || before.persisted_cycle_tag;
    sheetTargets.set(resolvedPersonName, afterCycle);
  }
  if (sheetTargets.size) {
    sheetSync = await Promise.all([...sheetTargets.entries()].map(async ([personName, cycleTag]) => ({
        person: personName,
        cycle: cycleTag,
        ...(await syncPersonSheetFromWorker(env, personName, cycleTag).catch((e) => ({
          status: "error",
          error: e.message,
        }))),
      })));
  }
  const [updatedAccount, updatedTargetAccount] = await Promise.all([
    getAccountCardSummary(env, resolvedAccountName || before.account_name, true),
    resolvedTargetName ? getAccountCardSummary(env, resolvedTargetName, true) : Promise.resolve(null),
  ]);
  const debtPersonName = resolvedPersonName || before.person_name;
  const debtCycleTag = debtCycleUpdate || updated[0]?.debt_cycle_tag || updated[0]?.persisted_cycle_tag
    || before.debt_cycle_tag || before.persisted_cycle_tag;
  const updatedDebt = await getPersonDebtSummary(env, debtPersonName, debtCycleTag, true);
  const afterRows = updated[0] ? await queryPrimary(
    env,
    `SELECT t.id, t.type, t.subtype, t.occurred_at, t.notes, t.amount, t.final_price, t.shop_source,
            t.from_account_id, t.account_id, t.person_id, t.cashback_share_percent, t.cashback_share_fixed,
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
    warnings: updated[0]?.occurred_at && String(updated[0].occurred_at).slice(0, 10) > isoDateTodayVietnam()
      ? ["future_occurred_at"]
      : [],
  };
}

function clampLimit(value, defaultValue, maxValue) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.min(maxValue, Math.max(1, parsed));
}

function clampOffset(value, maxValue = 100000) {
  const parsed = Number.parseInt(String(value ?? "0"), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(maxValue, parsed);
}

function parseOrder(value) {
  const order = String(value || "desc").trim().toLowerCase();
  if (order !== "asc" && order !== "desc") throw new Error("order must be asc or desc");
  return order.toUpperCase();
}

function isoDateTodayVietnam() {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function enrichTransactionDiagnostics(row) {
  const amount = Number(row.amount || 0);
  const finalPrice = Number(row.final_price ?? row.amount ?? 0);
  const difference = Math.round((amount - finalPrice) * 100) / 100;
  const computedBack = Math.round(Number(row.computed_sum_back || 0) * 100) / 100;
  const warnings = [];
  const occurredDate = String(row.occurred_at || "").slice(0, 10);
  if (occurredDate && occurredDate > isoDateTodayVietnam()) warnings.push("future_occurred_at");
  let difference_reason = "none";
  if (Math.abs(difference) > 0.009) {
    warnings.push("amount_final_price_mismatch");
    difference_reason = Math.abs(difference - computedBack) <= 0.01
      ? "cashback_share"
      : "fee_discount_or_unclassified_adjustment";
  }
  return { ...row, amount_final_difference: difference, difference_reason, warnings };
}

function requireIsoDate(value, fieldName) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error(`${fieldName} must use YYYY-MM-DD format`);
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new Error(`${fieldName} is not a valid date`);
  }
  return text;
}

async function getFinanceTransactions(env, args = {}) {
  const limit = clampLimit(args.limit, 20, 100);
  const offset = clampOffset(args.offset);
  const order = parseOrder(args.sort_order ?? args.order);
  const sortColumns = { occurred_at: "t.occurred_at", amount: "t.amount", created_at: "tx.created_at" };
  const sortBy = String(args.sort_by || "occurred_at").trim().toLowerCase();
  if (!sortColumns[sortBy]) throw new BridgeError("VALIDATION_ERROR", "sort_by must be occurred_at, amount or created_at");
  const exactMatch = args.exact_match === true;
  const fromDate = args.from_date ?? args.start_date;
  const toDate = args.to_date ?? args.end_date;
  const appliedFilters = {};
  const params = [];
  const predicates = ["1=1"];
  const add = (value) => { params.push(value); return "$" + params.length; };

  if ((args.account_id || args.account_name) && args.after_checkpoint !== true) {
    if (args.account_id) {
      const ref = add(String(args.account_id).trim());
      predicates.push(`t.account_id = ${ref}`);
      appliedFilters.account_id = String(args.account_id).trim();
    } else if (args.account_name) {
      appliedFilters.account_name = String(args.account_name).trim();
      const accountName = String(args.account_name).trim();
      const ref = exactMatch ? add(accountName) : add(`%${accountName}%`);
      predicates.push(exactMatch
        ? `LOWER(t.account_name) = LOWER(${ref})`
        : `LOWER(t.account_name) LIKE LOWER(${ref})`);
    }
  } else if (args.after_checkpoint === true) {
    if (args.account_id) appliedFilters.account_id = String(args.account_id).trim();
    if (args.account_name) appliedFilters.account_name = String(args.account_name).trim();
  }
  if (args.person_name) {
    const wanted = foldVietnameseText(args.person_name);
    const people = await queryNeon(env, "SELECT name, label FROM public.people");
    const matchedNames = people
      .filter((person) =>
        foldVietnameseText(person.name).includes(wanted)
        || foldVietnameseText(person.label || "").includes(wanted)
        || wanted.includes(foldVietnameseText(person.name))
      )
      .flatMap((person) => [person.name, person.label].filter(Boolean));
    const personTerms = [...new Set([String(args.person_name).trim(), ...matchedNames])];
    const personPredicates = personTerms.map((term) => {
      const ref = add(`%${term}%`);
      return `(LOWER(COALESCE(t.person_name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.person_label, '')) LIKE LOWER(${ref}))`;
    });
    predicates.push(`(${personPredicates.join(" OR ")})`);
    appliedFilters.person_name = String(args.person_name).trim();
  }
  if (fromDate) {
    const value = requireIsoDate(fromDate, "from_date");
    predicates.push(`substr(CAST(t.occurred_at AS TEXT), 1, 10) >= ${add(value)}`);
    appliedFilters.from_date = value;
  }
  if (toDate) {
    const value = requireIsoDate(toDate, "to_date");
    predicates.push(`substr(CAST(t.occurred_at AS TEXT), 1, 10) <= ${add(value)}`);
    appliedFilters.to_date = value;
  }
  if (args.cycle_tag) {
    const cycleTag = String(args.cycle_tag).trim();
    if (!/^\d{4}-\d{2}$/.test(cycleTag)) throw new Error("cycle_tag must use YYYY-MM format");
    const ref = add(cycleTag);
    predicates.push(`(t.persisted_cycle_tag = ${ref} OR t.effective_debt_cycle = ${ref})`);
    appliedFilters.cycle_tag = cycleTag;
  }
  if (args.amount !== undefined || args.final_price !== undefined) {
    const amount = args.amount !== undefined ? args.amount : args.final_price;
    const numericAmount = Number(String(amount).replace(/[.\s,_đĐd]/gi, ""));
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new BridgeError("VALIDATION_ERROR", "amount/final_price must be a positive number");
    }
    const ref = add(numericAmount);
    predicates.push(args.amount !== undefined
      ? `(ABS(t.amount - ${ref}) < 0.01 OR ABS(t.final_price - ${ref}) < 0.01)`
      : `ABS(t.final_price - ${ref}) < 0.01`);
    appliedFilters[args.amount !== undefined ? "amount" : "final_price"] = numericAmount;
  }
  if (args.type) {
    const type = String(args.type).trim().toLowerCase();
    if (!["expense", "income", "transfer"].includes(type)) throw new BridgeError("VALIDATION_ERROR", "type must be expense, income or transfer");
    predicates.push(`t.type = ${add(type)}`);
    appliedFilters.type = type;
  }
  if (args.recon_status) {
    const reconStatus = String(args.recon_status).trim().toLowerCase();
    if (!["unreconciled", "reconciled", "locked"].includes(reconStatus)) {
      throw new BridgeError("VALIDATION_ERROR", "recon_status must be unreconciled, reconciled or locked");
    }
    predicates.push(`COALESCE(tx.recon_status, 'unreconciled') = ${add(reconStatus)}`);
    appliedFilters.recon_status = reconStatus;
  }
  if (args.after_checkpoint === true) {
    if (!args.account_id && !args.account_name) {
      throw new BridgeError("VALIDATION_ERROR", "account_id or account_name is required when after_checkpoint=true");
    }
    const account = await resolveFinanceAccount(env, args);
    const scope = await resolveReconciliationScope(env, account);
    const checkpointRows = await queryNeon(
      env,
      `SELECT id, checkpoint_at
       FROM public.reconciliation_checkpoints
       WHERE cluster_key = $1
       ORDER BY checkpoint_at DESC
       LIMIT 1`,
      [scope.cluster_key]
    );
    const checkpoint = checkpointRows[0] || null;
    const scopeRefs = scope.account_ids.map((id) => add(id)).join(", ");
    predicates.push(`t.account_id IN (${scopeRefs})`);
    if (checkpoint) {
      predicates.push(`(julianday(t.occurred_at) > julianday(${add(checkpoint.checkpoint_at)})
        OR COALESCE(tx.recon_status, 'unreconciled') = 'unreconciled')`);
      appliedFilters.after_checkpoint = true;
      appliedFilters.checkpoint_id = checkpoint.id;
      appliedFilters.checkpoint_at = checkpoint.checkpoint_at;
    } else {
      appliedFilters.after_checkpoint = true;
      appliedFilters.checkpoint_id = null;
      appliedFilters.checkpoint_at = null;
    }
  }
  if (args.category_name) {
    const category = String(args.category_name).trim();
    const ref = exactMatch ? add(category) : add(`%${category}%`);
    predicates.push(exactMatch
      ? `(LOWER(COALESCE(t.category_name, '')) = LOWER(${ref}) OR LOWER(COALESCE(t.category_code, '')) = LOWER(${ref}))`
      : `(LOWER(COALESCE(t.category_name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.category_code, '')) LIKE LOWER(${ref}))`);
    appliedFilters.category_name = category;
  }
  if (args.shop_source) {
    const ref = add(`%${String(args.shop_source).trim()}%`);
    predicates.push(`(LOWER(COALESCE(t.shop_source, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.shop_name, '')) LIKE LOWER(${ref}))`);
    appliedFilters.shop_source = String(args.shop_source).trim();
  }
  if (args.keyword) {
    const ref = add(`%${String(args.keyword).trim()}%`);
    predicates.push(`(LOWER(COALESCE(t.notes, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.shop_source, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.shop_name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.category_name, '')) LIKE LOWER(${ref}) OR LOWER(COALESCE(t.person_name, '')) LIKE LOWER(${ref}))`);
    appliedFilters.keyword = String(args.keyword).trim();
  }
  if (exactMatch) appliedFilters.exact_match = true;
  const countRows = await queryNeon(
    env,
    `SELECT COUNT(*) AS total_count
     FROM public.v_transactions_enriched t
     JOIN public.transactions tx ON tx.id = t.id
     WHERE ${predicates.join(" AND ")}`,
    [...params]
  );
  const limitRef = add(limit);
  const offsetRef = add(offset);
  const rows = await queryNeon(
    env,
    `SELECT t.id, t.occurred_at, t.type, t.subtype,
            t.account_id, t.account_name, t.account_type, t.person_name, t.person_label,
            t.category_name, t.shop_name, t.shop_source,
            t.amount, t.final_price, t.computed_sum_back,
            t.cashback_share_percent, t.cashback_share_fixed,
            t.notes, t.status, t.recon,
            COALESCE(tx.recon_status, 'unreconciled') AS recon_status,
            tx.reconciled_at, tx.reconciled_by, tx.recon_checkpoint_id,
            t.persisted_cycle_tag, t.effective_debt_cycle AS debt_cycle_tag,
            t.from_account_id, fa.name AS target_account_name,
            t.is_sync_sheet
     FROM public.v_transactions_enriched t
     JOIN public.transactions tx ON tx.id = t.id
     LEFT JOIN public.accounts fa ON fa.id = t.from_account_id
     WHERE ${predicates.join(" AND ")}
     ORDER BY ${sortColumns[sortBy]} ${order}, t.occurred_at ${order}, tx.created_at ${order}, t.id ${order}
     LIMIT ${limitRef} OFFSET ${offsetRef}`,
    params
  );
  const totalCount = Number(countRows[0]?.total_count || 0);
  const transactions = rows.map(enrichTransactionDiagnostics);
  return {
    count: transactions.length,
    total_count: totalCount,
    limit,
    offset,
    order: order.toLowerCase(),
    exact_match: exactMatch,
    has_more: offset + transactions.length < totalCount,
    next_offset: offset + transactions.length < totalCount ? offset + transactions.length : null,
    sort_by: sortBy,
    sort_order: order.toLowerCase(),
    applied_filters: appliedFilters,
    served_by: DATABASE_RUNTIME.activeDatabase,
    transactions,
  };
}


async function getFinanceSnapshot(env, args = {}) {
  const acctFilter = args.account_name ? String(args.account_name).trim() : null;
  const personFilter = args.person_name ? String(args.person_name).trim() : null;
  const cycleTag = args.cycle_tag ? String(args.cycle_tag).trim() : null;
  const cashbackCycles = clampLimit(args.cashback_cycles, 1, 12);
  const includeDebts = args.include_debts === true || Boolean(personFilter);

  if (cycleTag && !/^\d{4}-\d{2}$/.test(cycleTag)) {
    throw new Error("cycle_tag must use YYYY-MM format");
  }

  const balanceQuery = acctFilter
    ? [
        "SELECT account_id, parent_id, account_name, type, account_number, own_balance, available_balance, CASE WHEN type = 'credit_card' THEN (COALESCE(effective_credit_limit, 0) - COALESCE(available_balance, 0)) ELSE NULL END AS utilized_debt, CASE WHEN type = 'credit_card' THEN effective_credit_limit ELSE NULL END AS effective_credit_limit, billing_day, payment_due_day, (LOWER(account_name) = LOWER($2)) AS is_exact_match FROM public.v_account_available_balance WHERE is_active = true AND LOWER(account_name) LIKE LOWER($1) ORDER BY is_exact_match DESC, available_balance DESC",
        [`%${acctFilter}%`, acctFilter],
      ]
    : [
        "SELECT account_id, parent_id, account_name, type, account_number, own_balance, available_balance, CASE WHEN type = 'credit_card' THEN (COALESCE(effective_credit_limit, 0) - COALESCE(available_balance, 0)) ELSE NULL END AS utilized_debt, CASE WHEN type = 'credit_card' THEN effective_credit_limit ELSE NULL END AS effective_credit_limit, billing_day, payment_due_day FROM public.v_account_available_balance WHERE is_active = true ORDER BY available_balance DESC",
        [],
      ];

  const cashbackParams = [];
  const cashbackFilters = ["cycle_tag IS NOT NULL"];
  if (acctFilter) {
    cashbackParams.push(`%${acctFilter}%`);
    const ref = "$" + cashbackParams.length;
    cashbackFilters.push(`LOWER(account_name) LIKE LOWER(${ref})`);
  }
  if (cycleTag) {
    cashbackParams.push(cycleTag);
    const ref = "$" + cashbackParams.length;
    cashbackFilters.push(`cycle_tag = ${ref}`);
  }
  cashbackParams.push(cashbackCycles);
  const cycleLimitRef = "$" + cashbackParams.length;
  const cashbackQuery = `WITH ranked AS (
       SELECT account_name, cycle_tag, spent_amount, min_spend_required,
              is_min_spend_met, est_cashback, max_cashback_cap,
              remaining_cb_cap, net_vol_profit,
              ROW_NUMBER() OVER (PARTITION BY account_name ORDER BY cycle_tag DESC) AS cycle_rank
       FROM public.v_card_cycle_cashback
       WHERE ${cashbackFilters.join(" AND ")}
     )
     SELECT account_name, cycle_tag, spent_amount, min_spend_required,
            is_min_spend_met, est_cashback, max_cashback_cap,
            remaining_cb_cap, net_vol_profit
     FROM ranked
     WHERE cycle_rank <= ${cycleLimitRef}
     ORDER BY cycle_tag DESC, spent_amount DESC`;

  const debtsPromise = includeDebts
    ? (() => {
        const params = [];
        const predicates = ["net_debt <> 0"];
        if (personFilter) {
          params.push(`%${personFilter}%`);
          const ref = "$" + params.length;
          predicates.push(`(LOWER(person_name) LIKE LOWER(${ref}) OR LOWER(person_label) LIKE LOWER(${ref}))`);
        }
        if (cycleTag) {
          params.push(cycleTag);
          const ref = "$" + params.length;
          predicates.push(`debt_cycle_tag = ${ref}`);
        }
        return queryNeon(
          env,
          `SELECT person_name, debt_cycle_tag, total_original, total_cashback,
                  total_final_price, total_repaid, net_debt
           FROM public.v_person_cycle_debt
           WHERE ${predicates.join(" AND ")}
           ORDER BY debt_cycle_tag DESC, net_debt DESC`,
          params
        );
      })()
    : Promise.resolve(null);

  const [balances, cashback, debts] = await Promise.all([
    queryNeon(env, balanceQuery[0], balanceQuery[1]),
    queryNeon(env, cashbackQuery, cashbackParams),
    debtsPromise,
  ]);
  const result = { balances, cashback };
  if (debts) result.debts = debts;
  result.cashback_status = await getCashbackStatus(env, acctFilter);
  const clusterRows = balances.map((row) => ({
    row,
    cluster_key: row.type === "credit_card"
      ? `credit-card:${row.parent_id || row.account_id}`
      : `account:${row.parent_id || row.account_id}`,
  }));
  const clusterKeys = [...new Set(clusterRows.map((entry) => entry.cluster_key).filter(Boolean))];
  if (clusterKeys.length) {
    const refs = clusterKeys.map((_, index) => `$${index + 1}`).join(", ");
    const checkpoints = await queryNeon(
      env,
      `SELECT id, account_id, cluster_key, checkpoint_at, anchor_txn_id,
              verified_available_balance, verified_utilized_debt, verified_own_balance,
              reconciled_by, is_locked, notes,
              (SELECT COUNT(*)
               FROM public.transactions t
               JOIN public.accounts a ON a.id = t.account_id
               WHERE t.status = 'posted'
                 AND COALESCE(t.recon_status, 'unreconciled') = 'unreconciled'
                 AND (julianday(t.occurred_at) > julianday(reconciliation_checkpoints.checkpoint_at)
                   OR t.recon_checkpoint_id IS NULL)
                 AND (
                   COALESCE(a.parent_id, a.id) = CASE
                     WHEN substr(reconciliation_checkpoints.cluster_key, 1, 12) = 'credit-card:'
                       THEN substr(reconciliation_checkpoints.cluster_key, 13)
                     ELSE substr(reconciliation_checkpoints.cluster_key, 9)
                   END
                 )) AS unreconciled_txn_count_since
       FROM public.reconciliation_checkpoints
       WHERE cluster_key IN (${refs})
       ORDER BY checkpoint_at DESC`,
      clusterKeys
    );
    const latestByCluster = new Map();
    for (const checkpoint of checkpoints) {
      if (!latestByCluster.has(checkpoint.cluster_key)) latestByCluster.set(checkpoint.cluster_key, checkpoint);
    }
    for (const entry of clusterRows) {
      entry.row.last_reconciliation = latestByCluster.get(entry.cluster_key) || null;
    }
  } else {
    for (const balance of balances) balance.last_reconciliation = null;
  }
  const exactBalance = balances.find((row) => row.is_exact_match === 1 || row.is_exact_match === true);
  result.last_reconciliation = (exactBalance || (balances.length === 1 ? balances[0] : null))?.last_reconciliation || null;
  return result;
}

const BRIDGE_VERSION = "2026.11.23.4";

async function resolveFinanceAccount(env, args = {}) {
  const id = String(args.account_id || "").trim();
  const name = String(args.account_name || "").trim();
  if (!id && !name) throw new Error("account_id or account_name is required");
  const rows = await queryNeon(
    env,
    `SELECT id, name, type, parent_id, initial_balance, credit_limit, billing_day,
            payment_due_day, is_active, account_number
     FROM public.accounts
     WHERE ${id ? "id = $1" : "LOWER(name) = LOWER(TRIM($1))"}
     LIMIT 2`,
    [id || name]
  );
  if (!rows.length) throw new Error(`Account not found: ${id || name}`);
  if (rows.length > 1) throw new Error(`Account lookup is ambiguous: ${id || name}`);
  return rows[0];
}

async function resolveReconciliationScope(env, account) {
  const rootId = String(account.parent_id || account.id);
  const clusterKey = account.type === "credit_card" ? `credit-card:${rootId}` : `account:${rootId}`;
  const accountIds = await queryNeon(
    env,
    `SELECT id, name, type, parent_id
     FROM public.accounts
     WHERE id = $1 OR parent_id = $1`,
    [rootId]
  );
  return { root_id: rootId, cluster_key: clusterKey, accounts: accountIds, account_ids: accountIds.map((row) => row.id) };
}

async function getReconciliationBalanceAt(env, account, scope, checkpointAt) {
  const rows = await queryNeon(
    env,
    `SELECT a.id, a.name, a.type, a.parent_id, a.initial_balance, a.credit_limit,
            COALESCE(SUM(CASE WHEN t.status='posted'
              AND COALESCE(t.not_calculate_balance, false) = false
              AND t.type='income'
              AND julianday(t.occurred_at) <= julianday($${scope.account_ids.length + 1})
              THEN t.amount ELSE 0 END),0) AS income_at,
            COALESCE(SUM(CASE WHEN t.status='posted'
              AND COALESCE(t.not_calculate_balance, false) = false
              AND t.type='expense'
              AND julianday(t.occurred_at) <= julianday($${scope.account_ids.length + 1})
              THEN t.amount ELSE 0 END),0) AS expense_at
     FROM public.accounts a
     LEFT JOIN public.transactions t ON t.account_id = a.id
     WHERE a.id IN (${scope.account_ids.map((_, index) => `$${index + 1}`).join(", ")})
     GROUP BY a.id, a.name, a.type, a.parent_id, a.initial_balance, a.credit_limit`,
    [...scope.account_ids, checkpointAt]
  );
  const selected = rows.find((row) => String(row.id) === String(account.id)) || null;
  if (!selected) throw new BridgeError("ACCOUNT_NOT_FOUND", `Account missing from reconciliation scope: ${account.name}`);
  const root = rows.find((row) => String(row.id) === String(scope.root_id)) || selected;
  const familyIncome = rows.reduce((sum, row) => sum + Number(row.income_at || 0), 0);
  const familyExpense = rows.reduce((sum, row) => sum + Number(row.expense_at || 0), 0);
  const familyInitial = rows.reduce((sum, row) => sum + Number(row.initial_balance || 0), 0);
  const ownBase = Number(selected.initial_balance || 0);
  const ownBalance = selected.type === "credit_card" && Number(selected.credit_limit || 0) > 0
    ? Number(selected.credit_limit || 0) + Number(selected.income_at || 0) - Number(selected.expense_at || 0)
    : ownBase + Number(selected.income_at || 0) - Number(selected.expense_at || 0);
  if (account.type === "credit_card") {
    const creditLimit = Number(root.credit_limit || 0);
    const available = creditLimit + familyIncome - familyExpense;
    return {
      available_balance: available,
      utilized_debt: Math.max(0, creditLimit - available),
      own_balance: ownBalance,
    };
  }
  const available = familyInitial + familyIncome - familyExpense;
  return {
    available_balance: available,
    utilized_debt: null,
    own_balance: ownBalance,
  };
}

async function assertTransactionsUnlocked(env, txnIds, overrideLock = false) {
  const ids = [...new Set((txnIds || []).filter(Boolean).map(String))];
  if (!ids.length || overrideLock === true) return;
  const refs = ids.map((_, index) => `$${index + 1}::uuid`).join(", ");
  const locked = await queryNeon(
    env,
    `SELECT t.id, t.recon_status, t.reconciled_at, t.reconciled_by, t.recon_checkpoint_id,
            a.name AS account_name
     FROM public.transactions t
     LEFT JOIN public.accounts a ON a.id = t.account_id
     WHERE t.id IN (${refs})
       AND COALESCE(t.recon_status, 'unreconciled') = 'locked'`,
    ids
  );
  if (locked.length) {
    const error = new BridgeError(
      "LOCKED_RECONCILED_TXN",
      `Cannot mutate locked reconciliation transaction(s): ${locked.map((row) => row.id).join(", ")}. Repeat with override_lock=true only after explicit review.`
    );
    error.data = { locked_transactions: locked };
    throw error;
  }
}

function monthDistance(fromMonth, toMonth) {
  const from = fromMonth.match(/^(\d{4})-(\d{2})$/);
  const to = toMonth.match(/^(\d{4})-(\d{2})$/);
  if (!from || !to) return null;
  return (Number(to[1]) * 12 + Number(to[2])) - (Number(from[1]) * 12 + Number(from[2]));
}

function signedBalanceDelta(row) {
  const amount = Math.abs(Number(row.amount || 0));
  if (row.type === "income") return amount;
  if (row.type === "expense") return -amount;
  return 0;
}

function currentFinanceMonth() {
  return isoDateTodayVietnam().slice(0, 7);
}

function previousMonths(months, anchor = currentFinanceMonth()) {
  const [year, month] = anchor.split("-").map(Number);
  return Array.from({ length: months }, (_, index) => {
    const total = year * 12 + (month - 1) - index;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  }).reverse();
}

async function probeFinanceDatabase(env, { includeCounts = false } = {}) {
  const started = performance.now();
  const selection = includeCounts
    ? `SELECT
         (SELECT COUNT(*) FROM public.accounts) AS accounts_count,
         (SELECT COUNT(*) FROM public.transactions) AS transactions_count,
         (SELECT COUNT(*) FROM public.people) AS people_count,
         (SELECT GROUP_CONCAT(name, ',') FROM pragma_table_info('transactions')) AS transaction_columns,
         (SELECT GROUP_CONCAT(name, ',') FROM sqlite_master
          WHERE type = 'table'
            AND name IN ('transactions', 'admin_audit_log', 'finance_idempotency', 'transaction_audit_log', 'reconciliation_checkpoints', 'account_relationships')) AS migration_tables`
    : `SELECT
         (SELECT GROUP_CONCAT(name, ',') FROM pragma_table_info('transactions')) AS transaction_columns,
         (SELECT GROUP_CONCAT(name, ',') FROM sqlite_master
          WHERE type = 'table'
            AND name IN ('transactions', 'admin_audit_log', 'finance_idempotency', 'transaction_audit_log', 'reconciliation_checkpoints', 'account_relationships')) AS migration_tables`;
  let activeDatabase = null;
  let rows = [];
  let primaryError = null;
  let fallbackError = null;
  if (getDbBackend(env) === "turso") {
    try {
      rows = await queryPrimary(env, selection, [], 3500);
      activeDatabase = "turso";
    } catch (error) {
      primaryError = sanitizeDatabaseError(error);
      DATABASE_RUNTIME.lastError = { code: primaryError, at: new Date().toISOString() };
      const allowReadFallback = String(env.DB_READ_FALLBACK_ENABLED || "true").toLowerCase() !== "false";
      if (env.DB && allowReadFallback) {
        try {
          rows = await executeD1(env, selection, [], 1500);
          activeDatabase = "d1";
          recordDatabaseSuccess("d1", true);
        } catch (error2) {
          fallbackError = sanitizeDatabaseError(error2);
        }
      }
    }
  } else {
    try {
      rows = getDbBackend(env) === "d1"
        ? await executeD1(env, selection, [], 3500)
        : await executePostgres(env, selection);
      activeDatabase = getDbBackend(env);
      recordDatabaseSuccess(activeDatabase, activeDatabase !== "turso");
    } catch (error) {
      primaryError = sanitizeDatabaseError(error);
    }
  }
  const row = rows[0] || {};
  const duration = Math.round(performance.now() - started);
  const migrationTables = String(row.migration_tables || "").split(",").filter(Boolean);
  return {
    active_database: activeDatabase,
    connection_status: activeDatabase === "turso"
      ? "connected"
      : activeDatabase
        ? "degraded_fallback"
        : "error",
    is_primary_connected: activeDatabase === "turso",
    is_fallback_active: Boolean(activeDatabase && activeDatabase !== "turso"),
    counts: includeCounts ? {
      accounts: { count: Number(row.accounts_count || 0) },
      transactions: { count: Number(row.transactions_count || 0) },
      people: { count: Number(row.people_count || 0) },
    } : null,
    migration_tables: migrationTables,
    transaction_columns: String(row.transaction_columns || "").split(",").filter(Boolean),
    latency_ms: duration,
    db_ms: duration,
    duration_ms: duration,
    primary_error: primaryError,
    fallback_error: fallbackError,
  };
}

async function getFinanceHealth(env) {
  const probe = await probeFinanceDatabase(env, { includeCounts: true });
  const backend = probe.active_database;
  return {
    status: backend === "turso" ? "ok" : backend ? "degraded" : "error",
    backend,
    primary_backend: "turso",
    active_database: backend,
    connection_status: probe.connection_status,
    is_primary_connected: probe.is_primary_connected,
    fallback_active: probe.is_fallback_active,
    fallback_available: Boolean(env.DB || env.NEON_DATABASE_URL),
    configured_backends: [
      ...(env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN ? ["turso"] : []),
      ...(env.DB ? ["d1"] : []),
      ...(env.NEON_DATABASE_URL ? ["postgres"] : []),
    ],
    bridge_version: BRIDGE_VERSION,
    schema_version: SCHEMA_VERSION,
    latency_ms: probe.latency_ms,
    db_ms: probe.db_ms,
    duration_ms: probe.duration_ms,
    counts: probe.counts,
    primary_error: probe.primary_error,
    fallback_error: probe.fallback_error,
    registry_fingerprint: registryFingerprint(BRIDGE_TOOLS),
    tool_count: BRIDGE_TOOLS.length,
    tools: BRIDGE_TOOLS.map((tool) => tool.name),
  };
}

async function getFinanceStatement(env, args = {}) {
  const account = await resolveFinanceAccount(env, args);
  const fromDate = requireIsoDate(args.from_date, "from_date");
  const toDate = requireIsoDate(args.to_date, "to_date");
  if (fromDate > toDate) throw new Error("from_date must be before or equal to to_date");
  const order = parseOrder(args.order || "desc");
  const groupBy = String(args.group_by || "month").trim().toLowerCase();
  if (groupBy !== "month") throw new Error("group_by currently supports month only");

  const openingRows = await queryNeon(
    env,
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income_before,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense_before
     FROM public.transactions
     WHERE account_id = $1
       AND status = 'posted'
       AND COALESCE(not_calculate_balance, false) = false
       AND substr(CAST(occurred_at AS TEXT), 1, 10) < $2`,
    [account.id, fromDate]
  );
  const base = account.type === "credit_card"
    ? Number(account.credit_limit || 0)
    : Number(account.initial_balance || 0);
  const openingBalance = base
    + Number(openingRows[0]?.income_before || 0)
    - Number(openingRows[0]?.expense_before || 0);

  const rows = await queryNeon(
    env,
    `SELECT t.id, t.occurred_at, t.type, t.subtype, t.amount, t.final_price,
            t.notes, t.persisted_cycle_tag, t.debt_cycle_tag,
            t.cashback_share_percent, t.cashback_share_fixed,
            c.name AS category_name, c.code AS category_code,
            t.computed_sum_back
     FROM public.v_transactions_enriched t
     LEFT JOIN public.categories c ON c.id = t.category_id
     WHERE t.account_id = $1
       AND t.status = 'posted'
       AND COALESCE(t.not_calculate_balance, false) = false
       AND substr(CAST(t.occurred_at AS TEXT), 1, 10) >= $2
       AND substr(CAST(t.occurred_at AS TEXT), 1, 10) <= $3
     ORDER BY t.occurred_at ASC, t.created_at ASC, t.id ASC`,
    [account.id, fromDate, toDate]
  );

  let runningBalance = openingBalance;
  const monthly = new Map();
  const chronological = rows.map((raw, index) => {
    const row = enrichTransactionDiagnostics(raw);
    const delta = signedBalanceDelta(row);
    runningBalance += delta;
    const month = String(row.occurred_at || "").slice(0, 7);
    const current = monthly.get(month) || { month, income: 0, expense: 0, net: 0, transaction_count: 0 };
    current.income += row.type === "income" ? Number(row.amount || 0) : 0;
    current.expense += row.type === "expense" ? Number(row.amount || 0) : 0;
    current.net += delta;
    current.transaction_count += 1;
    monthly.set(month, current);
    return { seq: index + 1, ...row, balance_delta: delta, running_balance: runningBalance };
  });
  const transactions = order === "DESC" ? [...chronological].reverse() : chronological;
  return {
    account_id: account.id,
    account_name: account.name,
    account_type: account.type,
    from_date: fromDate,
    to_date: toDate,
    opening_balance: openingBalance,
    closing_balance: runningBalance,
    total_income: [...monthly.values()].reduce((sum, item) => sum + item.income, 0),
    total_expense: [...monthly.values()].reduce((sum, item) => sum + item.expense, 0),
    monthly: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)),
    order: order.toLowerCase(),
    transaction_count: transactions.length,
    transactions,
  };
}

async function getFinanceCreditPayCoverage(env, args = {}) {
  const months = clampLimit(args.months, 4, 24);
  const periods = previousMonths(months);
  const cards = await queryNeon(
    env,
    `SELECT account_id AS id, account_name AS name, billing_day, payment_due_day,
            own_credit_limit AS credit_limit, available_balance
     FROM public.v_account_available_balance
     WHERE type = 'credit_card' AND COALESCE(is_active, true) = true
     ORDER BY account_name`
  );
  const ledgerRows = await queryNeon(
    env,
    `SELECT t.account_id, t.persisted_cycle_tag AS period,
            COALESCE(SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END), 0) AS expense_amount,
            COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END), 0) AS income_amount
     FROM public.transactions t
     JOIN public.accounts a ON a.id = t.account_id
     WHERE a.type = 'credit_card'
       AND t.status = 'posted'
       AND t.persisted_cycle_tag IS NOT NULL
       AND t.persisted_cycle_tag <= $1
     GROUP BY t.account_id, t.persisted_cycle_tag
     ORDER BY t.account_id, t.persisted_cycle_tag`,
    [periods.at(-1)]
  );
  const payments = await queryNeon(
    env,
    `SELECT t.account_id, t.persisted_cycle_tag AS period,
            COALESCE(SUM(CASE WHEN t.type = 'income' AND LOWER(COALESCE(c.name, '')) = 'credit pay'
              THEN t.amount ELSE 0 END), 0) AS credit_pay_amount,
            COALESCE(SUM(CASE WHEN t.type = 'income' AND LOWER(COALESCE(c.name, '')) = 'credit pay'
              THEN 1 ELSE 0 END), 0) AS credit_pay_count,
            COALESCE(SUM(CASE WHEN t.type = 'income' AND LOWER(COALESCE(c.name, '')) <> 'credit pay'
              THEN t.amount ELSE 0 END), 0) AS misclassified_amount,
            COALESCE(SUM(CASE WHEN t.type = 'income' AND LOWER(COALESCE(c.name, '')) <> 'credit pay'
              THEN 1 ELSE 0 END), 0) AS misclassified_count
     FROM public.transactions t
     JOIN public.accounts a ON a.id = t.account_id
     LEFT JOIN public.categories c ON c.id = t.category_id
     WHERE a.type = 'credit_card'
       AND t.status = 'posted'
       AND t.persisted_cycle_tag >= $1
       AND t.persisted_cycle_tag <= $2
       AND t.type = 'income'
     GROUP BY t.account_id, t.persisted_cycle_tag`,
    [periods[0], periods.at(-1)]
  );
  const byKey = new Map(payments.map((row) => [`${row.account_id}|${row.period}`, row]));
  const debtByKey = new Map();
  const runningDebt = new Map();
  for (const row of ledgerRows) {
    const debt = (runningDebt.get(row.account_id) || 0)
      + Number(row.expense_amount || 0)
      - Number(row.income_amount || 0);
    runningDebt.set(row.account_id, debt);
    debtByKey.set(`${row.account_id}|${row.period}`, debt);
  }
  const coverage = [];
  const warnings = [];
  for (const card of cards) {
    for (const period of periods) {
      const payment = byKey.get(`${card.id}|${period}`) || {};
      const creditPayCount = Number(payment.credit_pay_count || 0);
      const creditPayAmount = Number(payment.credit_pay_amount || 0);
      const misclassifiedCount = Number(payment.misclassified_count || 0);
      const priorDebtRows = ledgerRows.filter((row) => row.account_id === card.id && row.period <= period);
      const endingDebt = debtByKey.get(`${card.id}|${period}`)
        ?? (priorDebtRows.length ? priorDebtRows.at(-1).period && debtByKey.get(`${card.id}|${priorDebtRows.at(-1).period}`) : 0);
      const row = {
        account_id: card.id,
        account_name: card.name,
        period,
        has_credit_pay: creditPayCount > 0,
        credit_pay_count: creditPayCount,
        credit_pay_amount: creditPayAmount,
        ending_debt: Math.max(0, Number(endingDebt || 0)),
        current_available_balance: Number(card.available_balance || 0),
        current_debt: Math.max(0, Number(card.credit_limit || 0) - Number(card.available_balance || 0)),
        misclassified_income_count: misclassifiedCount,
        misclassified_income_amount: Number(payment.misclassified_amount || 0),
      };
      coverage.push(row);
      if (misclassifiedCount > 0) {
        warnings.push({
          code: "credit_pay_category_mismatch",
          account_id: card.id,
          account_name: card.name,
          period,
          count: misclassifiedCount,
          amount: Number(payment.misclassified_amount || 0),
        });
      }
    }
  }
  return { months, periods, coverage, warnings, warning_count: warnings.length };
}


async function getFinanceDataQuality(env, args = {}) {
  const limit = clampLimit(args.limit, 50, 200);
  const today = isoDateTodayVietnam();
  const aggregateRows = await queryNeon(
    env,
    `SELECT
       SUM(CASE WHEN substr(CAST(occurred_at AS TEXT), 1, 10) > $1 THEN 1 ELSE 0 END) AS future_date_count,
       SUM(CASE WHEN ABS(COALESCE(amount, 0) - COALESCE(final_price, amount, 0)) > 0.01 THEN 1 ELSE 0 END) AS mismatch_count,
       SUM(CASE WHEN category_id IS NULL THEN 1 ELSE 0 END) AS missing_category_count,
       COUNT(*) AS posted_count
     FROM public.transactions
     WHERE status = 'posted'`,
    [today]
  );
  const rows = await queryNeon(
    env,
    `SELECT t.id, t.occurred_at, t.account_id, t.account_name, t.type, t.amount,
            t.final_price, t.computed_sum_back, t.category_name, t.notes
     FROM public.v_transactions_enriched t
     WHERE t.status = 'posted'
       AND (
         substr(CAST(t.occurred_at AS TEXT), 1, 10) > $1
         OR ABS(COALESCE(t.amount, 0) - COALESCE(t.final_price, t.amount, 0)) > 0.01
         OR t.category_id IS NULL
       )
     ORDER BY t.occurred_at DESC, t.id DESC
     LIMIT $2`,
    [today, limit]
  );
  const issues = rows.map((row) => enrichTransactionDiagnostics(row));
  const cardStatuses = await getCashbackStatus(env);
  const staleCards = cardStatuses.filter((status) => status.is_stale);
  return {
    as_of: today,
    summary: {
      future_date_count: Number(aggregateRows[0]?.future_date_count || 0),
      mismatch_count: Number(aggregateRows[0]?.mismatch_count || 0),
      missing_category_count: Number(aggregateRows[0]?.missing_category_count || 0),
      posted_count: Number(aggregateRows[0]?.posted_count || 0),
      stale_cashback_cycle_count: staleCards.length,
    },
    issues,
    stale_cashback_cycles: staleCards,
  };
}

async function getCashbackStatus(env, accountFilter = null) {
  const params = [];
  let predicate = "a.type = 'credit_card' AND COALESCE(a.is_active, true) = true";
  if (accountFilter) {
    params.push(`%${String(accountFilter).trim()}%`);
    predicate += ` AND LOWER(a.name) LIKE LOWER($1)`;
  }
  const rows = await queryNeon(
    env,
    `SELECT a.id AS account_id, a.name AS account_name, a.billing_day,
            (SELECT MAX(c.cycle_tag)
             FROM public.v_card_cycle_cashback c
             WHERE c.account_id = a.id) AS latest_cycle_tag
     FROM public.accounts a
     WHERE ${predicate}
     ORDER BY a.name`,
    params
  );
  return rows.map((row) => {
    const expected = computeCycleTagJs(new Date().toISOString(), Number(row.billing_day || 0));
    const monthsBehind = row.latest_cycle_tag ? monthDistance(row.latest_cycle_tag, expected) : null;
    return {
      ...row,
      expected_cycle_tag: expected,
      is_stale: !row.latest_cycle_tag || (monthsBehind ?? 1) > 0,
      months_behind: monthsBehind,
    };
  });
}


async function setAccountOpeningBalance(env, args = {}) {
  const account = await resolveFinanceAccount(env, args);
  const openingDate = requireIsoDate(args.opening_date, "opening_date");
  const occurredAt = String(args.occurred_at || `${openingDate}T00:00:00+07:00`).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(occurredAt) || Number.isNaN(new Date(occurredAt).getTime())) {
    throw new Error("occurred_at must be a valid ISO timestamp");
  }
  if (occurredAt.slice(0, 10) !== openingDate) throw new Error("occurred_at must use the opening_date");
  const targetBalance = Number(args.target_balance);
  if (!Number.isFinite(targetBalance)) throw new Error("target_balance must be a finite number");
  const priorRows = await queryNeon(
    env,
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS income_before,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS expense_before
     FROM public.transactions
     WHERE account_id = $1
       AND status = 'posted'
       AND COALESCE(not_calculate_balance, false) = false
       AND CAST(occurred_at AS TEXT) < $2`,
    [account.id, occurredAt]
  );
  const openingBase = account.type === "credit_card"
    ? Number(account.credit_limit || 0)
    : Number(account.initial_balance || 0);
  const balanceBefore = openingBase
    + Number(priorRows[0]?.income_before || 0)
    - Number(priorRows[0]?.expense_before || 0);
  const delta = Math.round((targetBalance - balanceBefore) * 100) / 100;
  const adjustmentType = delta >= 0 ? "income" : "expense";
  const adjustmentAmount = Math.abs(delta);
  const categoryRows = await queryNeon(
    env,
    "SELECT id, name, code FROM public.categories WHERE LOWER(name) = 'balance adjustment' LIMIT 1"
  );
  if (!categoryRows.length) {
    throw new Error("Balance Adjustment category is missing; run migration 04_add_balance_adjustment_category.sql first");
  }
  const before = {
    account_id: account.id,
    account_name: account.name,
    opening_date: openingDate,
    balance_before_date: balanceBefore,
    target_balance: targetBalance,
  };
  const proposedTransaction = {
    account_id: account.id,
    account_name: account.name,
    type: adjustmentType,
    amount: adjustmentAmount,
    final_price: adjustmentAmount,
    category_id: categoryRows[0].id,
    category_name: categoryRows[0].name,
    occurred_at: occurredAt,
    notes: `Balance Adjustment to ${targetBalance} at opening ${openingDate}`,
    is_sync_sheet: false,
  };
  if (Math.abs(delta) < 0.01) {
    return { status: "no_changes", before, projected_balance: targetBalance };
  }
  if (args.confirm !== true) {
    return {
      status: "confirmation_required",
      before,
      adjustment: proposedTransaction,
      projected_balance: targetBalance,
      warning: "No data changed. Confirm only after reviewing the proposed Balance Adjustment transaction.",
    };
  }
  if (!String(args.reason || "").trim()) {
    throw new Error("reason is required when confirm=true so the balance adjustment can be audited");
  }
  const txnId = crypto.randomUUID();
  const persistedCycle = computeCycleTagJs(proposedTransaction.occurred_at, account.billing_day || null);
  const auditId = crypto.randomUUID();
  const after = { ...proposedTransaction, id: txnId, persisted_cycle_tag: persistedCycle };
  await executeSqlTransaction(env, [
    {
      sql: `INSERT INTO public.transactions
              (id, amount, final_price, type, account_id, category_id, occurred_at, notes,
               status, persisted_cycle_tag, is_sync_sheet)
            VALUES ($1, $2, $2, $3, $4, $5, $6, $7, 'posted', $8, false)`,
      params: [
        txnId, adjustmentAmount, adjustmentType, account.id, categoryRows[0].id,
        proposedTransaction.occurred_at, proposedTransaction.notes, persistedCycle,
      ],
    },
    {
      sql: `INSERT INTO public.admin_audit_log
              (id, resource, record_id, action, before_json, after_json, reason, actor)
            VALUES ($1, 'balance_adjustment', $2, 'insert', $3, $4, $5, 'finance-mcp')`,
      params: [auditId, txnId, JSON.stringify(before), JSON.stringify(after), args.reason],
    },
  ]);
  const updatedAccount = await getAccountCardSummary(env, account.name, true);
  return {
    status: "created",
    id: txnId,
    audit_id: auditId,
    before,
    transaction: after,
    updated_account: updatedAccount,
  };
}

async function sealAccountReconciliation(env, args = {}) {
  const account = await resolveFinanceAccount(env, args);
  const scope = await resolveReconciliationScope(env, account);
  const checkpointAt = normalizeOccurredAt(args.as_of_at);
  if (Number.isNaN(new Date(checkpointAt).getTime())) {
    throw new BridgeError("VALIDATION_ERROR", "as_of_at must be a valid ISO timestamp");
  }
  if (new Date(checkpointAt).getTime() > Date.now() + 60_000) {
    throw new BridgeError("VALIDATION_ERROR", "as_of_at cannot be in the future");
  }
  const verifiedAvailable = Number(args.verified_available_balance);
  if (!Number.isFinite(verifiedAvailable)) {
    throw new BridgeError("VALIDATION_ERROR", "verified_available_balance is required and must be finite");
  }
  const requestedSummary = await getReconciliationBalanceAt(env, account, scope, checkpointAt);
  const liveSummary = await getAccountCardSummary(env, account.name, true);
  const currentAvailable = Number(requestedSummary.available_balance || 0);
  const currentDebt = requestedSummary.utilized_debt == null ? null : Number(requestedSummary.utilized_debt);
  const currentOwn = Number(requestedSummary.own_balance || 0);
  const availableMismatch = Math.round((currentAvailable - verifiedAvailable) * 100) / 100;
  const verifiedDebt = args.verified_utilized_debt === undefined || args.verified_utilized_debt === null
    ? null
    : Number(args.verified_utilized_debt);
  const verifiedOwn = args.verified_own_balance === undefined || args.verified_own_balance === null
    ? null
    : Number(args.verified_own_balance);
  if (verifiedDebt !== null && !Number.isFinite(verifiedDebt)) {
    throw new BridgeError("VALIDATION_ERROR", "verified_utilized_debt must be finite when supplied");
  }
  if (verifiedOwn !== null && !Number.isFinite(verifiedOwn)) {
    throw new BridgeError("VALIDATION_ERROR", "verified_own_balance must be finite when supplied");
  }
  const debtMismatch = verifiedDebt === null || currentDebt === null
    ? 0
    : Math.round((currentDebt - verifiedDebt) * 100) / 100;
  const ownMismatch = verifiedOwn === null
    ? 0
    : Math.round((currentOwn - verifiedOwn) * 100) / 100;
  const balanceMatches = Math.abs(availableMismatch) < 0.01
    && Math.abs(debtMismatch) < 0.01
    && Math.abs(ownMismatch) < 0.01;

  const refs = scope.account_ids.map((_, index) => `$${index + 1}`).join(", ");
  const [anchorRows, pendingRows] = await Promise.all([
    queryNeon(
      env,
      `SELECT t.id, t.occurred_at, t.amount, t.type, a.name AS account_name
       FROM public.transactions t
       JOIN public.accounts a ON a.id = t.account_id
       WHERE t.account_id IN (${refs})
         AND t.status = 'posted'
         AND julianday(t.occurred_at) <= julianday($${scope.account_ids.length + 1})
       ORDER BY t.occurred_at DESC, t.created_at DESC, t.id DESC
       LIMIT 1`,
      [...scope.account_ids, checkpointAt]
    ),
    queryNeon(
      env,
      `SELECT COUNT(*) AS count
       FROM public.transactions t
       WHERE t.account_id IN (${refs})
         AND t.status = 'posted'
           AND julianday(t.occurred_at) <= julianday($${scope.account_ids.length + 1})
         AND COALESCE(t.recon_status, 'unreconciled') = 'unreconciled'`,
      [...scope.account_ids, checkpointAt]
    ),
  ]);
  const checkpointId = crypto.randomUUID();
  const lockExisting = args.lock_existing_txns !== false;
  const reconciledBy = String(args.reconciled_by || "").trim();
  if (!reconciledBy) throw new BridgeError("VALIDATION_ERROR", "reconciled_by is required");
  const checkpoint = {
    id: checkpointId,
    account_id: account.id,
    cluster_key: scope.cluster_key,
    checkpoint_at: checkpointAt,
    anchor_txn_id: anchorRows[0]?.id || null,
    verified_available_balance: verifiedAvailable,
    verified_utilized_debt: verifiedDebt ?? currentDebt,
    verified_own_balance: verifiedOwn ?? currentOwn,
    reconciled_by: reconciledBy,
    is_locked: lockExisting,
    notes: String(args.notes || "").trim() || null,
  };
  const preview = {
    status: balanceMatches ? "confirmation_required" : "balance_mismatch",
    account: {
      id: account.id,
      name: account.name,
      type: account.type,
      parent_id: account.parent_id || null,
    },
    scope: {
      cluster_key: scope.cluster_key,
      root_id: scope.root_id,
      account_ids: scope.account_ids,
      accounts: scope.accounts.map((row) => row.name),
    },
    current: {
      live_now: {
        available_balance: Number(liveSummary?.available_balance || 0),
        utilized_debt: liveSummary?.utilized_debt == null ? null : Number(liveSummary.utilized_debt),
        own_balance: Number(liveSummary?.own_balance || 0),
      },
      available_balance: currentAvailable,
      utilized_debt: currentDebt,
      own_balance: currentOwn,
    },
    verified: {
      available_balance: verifiedAvailable,
      utilized_debt: verifiedDebt ?? currentDebt,
      own_balance: verifiedOwn ?? currentOwn,
    },
    difference: {
      available_balance: availableMismatch,
      utilized_debt: debtMismatch,
      own_balance: ownMismatch,
    },
    anchor_transaction: anchorRows[0] || null,
    transaction_count_to_lock: Number(pendingRows[0]?.count || 0),
    lock_existing_txns: lockExisting,
    checkpoint,
    warning: balanceMatches
      ? "No data changed. Review the live balance and transaction count, then repeat with confirm=true."
      : "Live DB balance does not match the verified values. Correct the ledger or verified values before sealing.",
  };
  if (args.confirm !== true) return preview;
  if (!balanceMatches) {
    throw new BridgeError(
      "RECONCILIATION_BALANCE_MISMATCH",
      `Live available balance ${currentAvailable} does not match verified balance ${verifiedAvailable}; no checkpoint was written.`
    );
  }

  const lockStatus = lockExisting ? "locked" : "reconciled";
  const checkpointInsertParams = [
    checkpoint.id,
    checkpoint.account_id,
    checkpoint.cluster_key,
    checkpoint.checkpoint_at,
    checkpoint.anchor_txn_id,
    checkpoint.verified_available_balance,
    checkpoint.verified_utilized_debt,
    checkpoint.verified_own_balance,
    checkpoint.reconciled_by,
    checkpoint.is_locked ? 1 : 0,
    checkpoint.notes,
  ];
  const updateParams = [
    lockStatus,
    checkpointAt,
    reconciledBy,
    checkpointId,
    ...scope.account_ids,
    checkpointAt,
  ];
  const transactionParamsAfterStatus = scope.account_ids.map((_, index) => `$${index + 5}`).join(", ");
  const asOfRef = `$${scope.account_ids.length + 5}`;
  const results = await executeSqlTransaction(env, [
    {
      sql: `INSERT INTO public.reconciliation_checkpoints
              (id, account_id, cluster_key, checkpoint_at, anchor_txn_id,
               verified_available_balance, verified_utilized_debt, verified_own_balance,
               reconciled_by, is_locked, notes)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      params: checkpointInsertParams,
    },
    {
      sql: `UPDATE public.transactions
            SET recon_status = $1,
                reconciled_at = $2,
                reconciled_by = $3,
                recon_checkpoint_id = $4
            WHERE account_id IN (${transactionParamsAfterStatus})
              AND status = 'posted'
              AND julianday(occurred_at) <= julianday(${asOfRef})
              AND COALESCE(recon_status, 'unreconciled') = 'unreconciled'
            RETURNING id`,
      params: updateParams,
    },
  ]);
  const lockRows = results?.[1]?.rows || results?.[1]?.results || [];
  const updatedAccount = await getAccountCardSummary(env, account.name, true);
  return {
    status: "sealed",
    id: checkpointId,
    checkpoint,
    anchored_transaction: anchorRows[0] || null,
    locked_transaction_count: lockRows.length,
    locked_transaction_ids: lockRows.map((row) => row.id),
    updated_account: updatedAccount,
  };
}


const ADMIN_RESOURCE_CONFIG = {
  account: {
    table: "accounts",
    idArg: "account_id",
    nameArg: "account_name",
    readableFields: [
      "id", "name", "type", "is_active", "status", "parent_id", "credit_limit",
      "cashback_type", "billing_day", "payment_due_day", "receiver_name", "account_number",
      "bank_receive", "bank_number", "image_url", "is_salary_account", "is_mom_salary_account",
      "annual_fee", "cashback_policy", "interest_config", "fx_fee_rate", "fx_fee_on_refund",
    ],
    fields: {
      name: { type: "text" },
      type: { type: "text" },
      is_active: { type: "boolean" },
      status: { type: "text" },
      parent_id: { type: "nullableId", referenceTable: "accounts" },
      credit_limit: { type: "nonnegative" },
      cashback_type: { type: "nullableText" },
      billing_day: { type: "day" },
      payment_due_day: { type: "day" },
      receiver_name: { type: "nullableText" },
      account_number: { type: "nullableText" },
      bank_receive: { type: "nullableText" },
      bank_number: { type: "nullableText" },
      image_url: { type: "nullableText" },
      is_salary_account: { type: "boolean" },
      is_mom_salary_account: { type: "boolean" },
      annual_fee: { type: "nonnegative" },
      cashback_policy: { type: "json" },
      interest_config: { type: "json" },
      fx_fee_rate: { type: "nullableNonnegative" },
      fx_fee_on_refund: { type: "boolean" },
    },
  },
  cashback_rule: {
    table: "cashback_rules",
    idArg: "rule_id",
    readableFields: [
      "id", "account_id", "category_id", "rate", "fixed_amount", "max_budget",
      "is_excluded", "merchant_match", "min_cycle_spend", "exclude_mcc", "sub_caps",
    ],
    fields: {
      account_id: { type: "id", referenceTable: "accounts" },
      category_id: { type: "nullableId", referenceTable: "categories" },
      rate: { type: "nullableNonnegative" },
      fixed_amount: { type: "nonnegative" },
      max_budget: { type: "nullableNonnegative" },
      is_excluded: { type: "boolean" },
      merchant_match: { type: "nullableText" },
      min_cycle_spend: { type: "nonnegative" },
      exclude_mcc: { type: "nullableText" },
      sub_caps: { type: "jsonArray" },
    },
  },
  person: {
    table: "people",
    idArg: "person_id",
    nameArg: "person_name",
    readableFields: [
      "id", "name", "label", "is_active", "image_url", "sheet_url", "has_electricity",
      "has_water", "repay_account_id", "is_favorite", "sheet_show_bank_account",
      "sheet_show_qr_image", "sheet_mode", "sheet_year_url", "disable_installment_gen",
      "sheet_receipt_info", "balance_tolerance",
    ],
    fields: {
      name: { type: "text" },
      label: { type: "nullableText" },
      is_active: { type: "boolean" },
      image_url: { type: "nullableText" },
      sheet_url: { type: "nullableUrl" },
      has_electricity: { type: "boolean" },
      has_water: { type: "boolean" },
      repay_account_id: { type: "nullableId", referenceTable: "accounts" },
      is_favorite: { type: "boolean" },
      sheet_show_bank_account: { type: "boolean" },
      sheet_show_qr_image: { type: "boolean" },
      sheet_mode: { type: "nullableText" },
      sheet_year_url: { type: "nullableUrl" },
      disable_installment_gen: { type: "boolean" },
      sheet_receipt_info: { type: "json" },
      balance_tolerance: { type: "nullableNonnegative" },
    },
  },
  deploy_config: {
    table: "deploy_configs",
    idArg: "config_id",
    readableFields: ["id", "type", "person_id", "sheet_url", "spreadsheet_url", "config_json", "updated_at"],
    fields: {
      type: { type: "text" },
      person_id: { type: "nullableId", referenceTable: "people" },
      sheet_url: { type: "nullableUrl" },
      spreadsheet_url: { type: "nullableUrl" },
      config_json: { type: "json" },
    },
  },
};

function normalizeAdminValue(field, definition, rawValue) {
  if (rawValue === null && ["nullableText", "nullableId", "nullableUrl", "nullableNonnegative", "day", "json", "jsonArray"].includes(definition.type)) {
    return null;
  }
  if (definition.type === "text" || definition.type === "nullableText") {
    const value = String(rawValue ?? "").trim();
    if (definition.type === "text" && !value) throw new Error(`${field} cannot be empty`);
    if (definition.type === "nullableText" && rawValue == null) return null;
    return value;
  }
  if (definition.type === "id" || definition.type === "nullableId") {
    const value = String(rawValue ?? "").trim();
    if (!value) {
      if (definition.type === "nullableId") return null;
      throw new Error(`${field} is required`);
    }
    return value;
  }
  if (definition.type === "boolean") {
    if (typeof rawValue !== "boolean") throw new Error(`${field} must be a boolean`);
    return rawValue;
  }
  if (["nonnegative", "nullableNonnegative"].includes(definition.type)) {
    const value = Number(rawValue);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${field} must be a non-negative number`);
    return value;
  }
  if (definition.type === "day") {
    const value = Number(rawValue);
    if (!Number.isInteger(value) || value < 1 || value > 31) throw new Error(`${field} must be an integer from 1 to 31`);
    return value;
  }
  if (definition.type === "nullableUrl") {
    const value = String(rawValue ?? "").trim();
    if (!value) return null;
    let parsed;
    try { parsed = new URL(value); } catch { throw new Error(`${field} must be a valid URL`); }
    if (parsed.protocol !== "https:") throw new Error(`${field} must use https`);
    return value;
  }
  if (definition.type === "json" || definition.type === "jsonArray") {
    const parsed = typeof rawValue === "string" ? JSON.parse(rawValue) : rawValue;
    if (definition.type === "jsonArray" && !Array.isArray(parsed)) throw new Error(`${field} must be a JSON array`);
    if (definition.type === "json" && (parsed === null || typeof parsed !== "object")) {
      if (parsed === null && rawValue === null) return null;
      throw new Error(`${field} must be a JSON object or array`);
    }
    return JSON.stringify(parsed);
  }
  throw new Error(`Unsupported admin field type for ${field}`);
}

function adminSelectFields(resource) {
  const config = ADMIN_RESOURCE_CONFIG[resource];
  const base = config.readableFields.map((field) => `t.${field}`).join(", ");
  if (resource === "cashback_rule") return `${base}, a.name AS account_name, c.name AS category_name`;
  if (resource === "deploy_config") return `${base}, p.name AS person_name`;
  return base;
}

async function findAdminRecord(env, resource, args) {
  const config = ADMIN_RESOURCE_CONFIG[resource];
  const predicates = [];
  const params = [];
  const id = String(args[config.idArg] || "").trim();
  const nameArg = config.nameArg ? String(args[config.nameArg] || "").trim() : "";
  if (id) {
    params.push(id);
    predicates.push("t.id = $1");
  } else if (nameArg) {
    params.push(nameArg);
    predicates.push("LOWER(t.name) = LOWER(TRIM($1))");
  } else if (resource === "cashback_rule") {
    if (!args.account_name || !args.category_name) {
      throw new Error("cashback rule lookup requires rule_id, or both account_name and category_name");
    }
    params.push(String(args.account_name).trim(), String(args.category_name).trim());
    predicates.push("LOWER(a.name) = LOWER(TRIM($1))");
    predicates.push("LOWER(c.name) = LOWER(TRIM($2))");
  } else if (resource === "deploy_config") {
    if (!args.person_name || !args.type) {
      throw new Error("deploy config lookup requires config_id, or both person_name and type");
    }
    params.push(String(args.person_name).trim(), String(args.type).trim());
    predicates.push("LOWER(p.name) = LOWER(TRIM($1))");
    predicates.push("LOWER(t.type) = LOWER(TRIM($2))");
  } else {
    throw new Error(`${config.idArg} or ${config.nameArg || "exact lookup fields"} is required`);
  }

  const joins = resource === "cashback_rule"
    ? "LEFT JOIN public.accounts a ON a.id = t.account_id LEFT JOIN public.categories c ON c.id = t.category_id"
    : resource === "deploy_config"
      ? "LEFT JOIN public.people p ON p.id = t.person_id"
      : "";
  const rows = await queryNeon(
    env,
    `SELECT ${adminSelectFields(resource)} FROM public.${config.table} t ${joins}
     WHERE ${predicates.join(" AND ")}`,
    params
  );
  if (rows.length === 0) throw new Error(`${resource} not found`);
  if (rows.length > 1) throw new Error(`${resource} lookup is ambiguous; use ${config.idArg}`);
  return rows[0];
}

async function listAdminRecords(env, resource, args = {}) {
  const config = ADMIN_RESOURCE_CONFIG[resource];
  const predicates = ["1=1"];
  const params = [];
  let joins = "";
  if (resource === "cashback_rule") joins = "LEFT JOIN public.accounts a ON a.id = t.account_id LEFT JOIN public.categories c ON c.id = t.category_id";
  if (resource === "deploy_config") joins = "LEFT JOIN public.people p ON p.id = t.person_id";

  if (args.account_name) {
    params.push(`%${String(args.account_name).trim()}%`);
    const ref = "$" + params.length;
    if (resource === "cashback_rule") predicates.push(`LOWER(a.name) LIKE LOWER(${ref})`);
    else predicates.push(`LOWER(t.name) LIKE LOWER(${ref})`);
  }
  if (args.person_name) {
    params.push(`%${String(args.person_name).trim()}%`);
    const ref = "$" + params.length;
    if (resource === "deploy_config") predicates.push(`LOWER(p.name) LIKE LOWER(${ref})`);
    else predicates.push(`LOWER(t.name) LIKE LOWER(${ref})`);
  }
  if (args.type) {
    params.push(String(args.type).trim());
    const ref = "$" + params.length;
    predicates.push(`LOWER(t.type) = LOWER(${ref})`);
  }
  if (args.include_inactive !== true && resource === "account") predicates.push("COALESCE(t.is_active, true) = true");
  if (args.include_inactive !== true && resource === "person") predicates.push("COALESCE(t.is_active, true) = true");
  if (args.limit !== undefined) {
    params.push(clampLimit(args.limit, 50, 200));
  } else {
    params.push(resource === "cashback_rule" || resource === "deploy_config" ? 200 : 100);
  }
  const rows = await queryNeon(
    env,
    `SELECT ${adminSelectFields(resource)} FROM public.${config.table} t ${joins}
     WHERE ${predicates.join(" AND ")}
     ORDER BY t.id LIMIT $${params.length}`,
    params
  );
  return { count: rows.length, [resource + "s"]: rows };
}

async function validateAdminReferences(env, updates) {
  for (const [field, definition, value] of updates) {
    if (!definition.referenceTable || value === null) continue;
    const rows = await queryNeon(env, `SELECT id FROM public.${definition.referenceTable} WHERE id = $1 LIMIT 1`, [value]);
    if (!rows.length) throw new Error(`${field} references a missing record in ${definition.referenceTable}`);
  }
}

async function getAdminAuditLog(env, args = {}) {
  const limit = clampLimit(args.limit, 50, 200);
  const params = [];
  const predicates = ["1=1"];
  if (args.resource) {
    params.push(String(args.resource).trim());
    const ref = "$" + params.length;
    predicates.push(`resource = ${ref}`);
  }
  if (args.record_id) {
    params.push(String(args.record_id).trim());
    const ref = "$" + params.length;
    predicates.push(`record_id = ${ref}`);
  }
  params.push(limit);
  const rows = await queryNeon(
    env,
    `SELECT id, resource, record_id, action, before_json, after_json, reason, actor, created_at
     FROM public.admin_audit_log
     WHERE ${predicates.join(" AND ")}
     ORDER BY created_at DESC LIMIT $${params.length}`,
    params
  );
  return {
    count: rows.length,
    entries: rows.map((row) => ({
      ...row,
      before_json: parseJsonObject(row.before_json),
      after_json: parseJsonObject(row.after_json),
    })),
  };
}

async function updateAdminRecord(env, resource, args = {}) {
  const config = ADMIN_RESOURCE_CONFIG[resource];
  const supplied = args.changes;
  if (!supplied || typeof supplied !== "object" || Array.isArray(supplied)) {
    throw new Error("changes must be a non-empty object");
  }
  const updates = [];
  for (const [field, rawValue] of Object.entries(supplied)) {
    const definition = config.fields[field];
    if (!definition) throw new Error(`Field is not writable for ${resource}: ${field}`);
    updates.push([field, definition, normalizeAdminValue(field, definition, rawValue)]);
  }
  if (!updates.length) throw new Error("changes must contain at least one writable field");

  const before = await findAdminRecord(env, resource, args);
  const preview = {};
  for (const [field, , value] of updates) preview[field] = value;
  if (args.confirm !== true) {
    return {
      status: "confirmation_required",
      resource,
      record_id: before.id,
      before,
      changes: preview,
      warning: "No data changed. Review before/changes and call again with confirm=true.",
    };
  }

  if (!String(args.reason || "").trim()) {
    throw new Error("reason is required when confirm=true so the change can be audited");
  }
  await validateAdminReferences(env, updates);
  const params = [];
  const sets = updates.map(([field, , value]) => {
    params.push(value);
    return `${field} = $${params.length}`;
  });
  if (resource === "deploy_config") {
    params.push(new Date().toISOString());
    sets.push(`updated_at = $${params.length}`);
  }
  params.push(before.id);
  await queryNeon(
    env,
    `UPDATE public.${config.table} SET ${sets.join(", ")} WHERE id = $${params.length}`,
    params
  );

  const after = await findAdminRecord(env, resource, { [config.idArg]: before.id });
  const auditId = crypto.randomUUID();
  await queryNeon(
    env,
    `INSERT INTO public.admin_audit_log
       (id, resource, record_id, action, before_json, after_json, reason, actor)
     VALUES ($1, $2, $3, 'update', $4, $5, $6, $7)`,
    [auditId, resource, before.id, JSON.stringify(before), JSON.stringify(after), args.reason || null, "finance-mcp"]
  );
  return {
    status: "updated",
    resource,
    record_id: before.id,
    audit_id: auditId,
    changed_fields: updates.map(([field]) => field),
    before,
    after,
  };
}


const BRIDGE_TOOLS = [
  {
    name: "get_finance_context",
    description: "One-shot preflight context: returns all active accounts (with billing_day & parent), people, categories (with UUID), shops, and naming conventions in a single call. Call this ONCE before submitting transactions.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_finance_snapshot",
    description: "Get a compact live balance snapshot with additive cashback_status/stale-cycle metadata. Optionally filter one account/person/cycle; debts are omitted unless include_debts=true or person_name is supplied.",
    inputSchema: {
      type: "object",
      properties: {
        account_name: { type: "string", description: "Optional exact or partial account/card name" },
        person_name: { type: "string", description: "Optional person filter; automatically includes debts" },
        cycle_tag: { type: "string", description: "Optional YYYY-MM cycle filter" },
        include_debts: { type: "boolean", default: false },
        cashback_cycles: { type: "integer", default: 1, minimum: 1, maximum: 12 },
      },
    },
  },
  {
    name: "get_finance_transactions",
    description: "Research the live ledger (Turso/libSQL) with filters and stable pagination. Response: transactions, count, total_count (live COUNT for the filters), limit, offset, next_offset, has_more, sort_by, sort_order, applied_filters, served_by. Each row adds amount_final_difference, difference_reason and warnings. Defaults to 20 rows, maximum 100. Read-only. Examples: {\"limit\":5}; {\"account_name\":\"ACB Platinum\",\"exact_match\":true}; {\"keyword\":\"grab\",\"start_date\":\"2026-11-01\",\"end_date\":\"2026-11-30\"}; next page: {\"limit\":20,\"offset\":20}. Errors: VALIDATION_ERROR, DATABASE_*.",
    inputSchema: {
      type: "object",
      properties: {
        account_name: { type: "string", description: "Optional exact or partial account/card name" },
        person_name: { type: "string", description: "Optional exact or partial person name/label" },
        from_date: { type: "string", description: "Inclusive YYYY-MM-DD date" },
        to_date: { type: "string", description: "Inclusive YYYY-MM-DD date" },
        cycle_tag: { type: "string", description: "Optional YYYY-MM card/debt cycle" },
        account_id: { type: "string", description: "Exact account UUID; takes precedence over account_name" },
        exact_match: { type: "boolean", default: false },
        amount: { type: "number", description: "Exact original/final amount; supports numeric VND values" },
        final_price: { type: "number", description: "Exact final/debt amount" },
        offset: { type: "integer", default: 0, minimum: 0 },
        order: { type: "string", enum: ["asc", "desc"], default: "desc" },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 100 },
        start_date: { type: "string", description: "Alias of from_date (YYYY-MM-DD)" },
        end_date: { type: "string", description: "Alias of to_date (YYYY-MM-DD)" },
        type: { type: "string", enum: ["expense", "income", "transfer"] },
        category_name: { type: "string", description: "Partial category name/code (exact when exact_match=true)" },
        shop_source: { type: "string", description: "Partial shop/source name" },
        keyword: { type: "string", description: "Search notes, shop, category and person" },
        sort_by: { type: "string", enum: ["occurred_at", "amount", "created_at"], default: "occurred_at" },
        sort_order: { type: "string", enum: ["asc", "desc"], description: "Alias of order" },
        recon_status: { type: "string", enum: ["unreconciled", "reconciled", "locked"] },
        after_checkpoint: { type: "boolean", default: false, description: "Only transactions after the latest reconciliation checkpoint for the selected account/family" },
      },
    },
  },
  {
    name: "get_finance_health",
    description: "Diagnose Bridge/backend health, configured fallback availability, record counts, schema version, db_ms/duration_ms latency, and current tool list. Read-only; never returns secrets.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_finance_statement",
    description: "Build an account statement with opening/closing own balance, chronologically assigned seq numbers, per-transaction running balance, and monthly income/expense totals.",
    inputSchema: {
      type: "object",
      required: ["from_date", "to_date"],
      properties: {
        account_id: { type: "string" },
        account_name: { type: "string" },
        from_date: { type: "string", description: "Inclusive YYYY-MM-DD" },
        to_date: { type: "string", description: "Inclusive YYYY-MM-DD" },
        group_by: { type: "string", enum: ["month"], default: "month" },
        order: { type: "string", enum: ["asc", "desc"], default: "desc" },
      },
    },
  },
  {
    name: "get_finance_credit_pay_coverage",
    description: "Report credit-card payment coverage for recent statement periods and warn when card income is categorized differently from Credit Pay.",
    inputSchema: {
      type: "object",
      properties: {
        months: { type: "integer", default: 4, minimum: 1, maximum: 24 },
      },
    },
  },
  {
    name: "get_finance_data_quality",
    description: "Find posted transactions with future dates, amount/final_price mismatches, missing categories, and stale cashback cycles. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", default: 50, minimum: 1, maximum: 200 },
      },
    },
  },
  {
    name: "seal_account_reconciliation",
    description: "Preview/seal an account or shared credit-card family reconciliation checkpoint. Verifies the Live DB available/debt/own balance, anchors the latest posted transaction at as_of_at, and optionally locks all prior unreconciled transactions. confirm=false never writes.",
    inputSchema: {
      type: "object",
      required: ["verified_available_balance", "reconciled_by"],
      additionalProperties: false,
      properties: {
        account_id: { type: "string" },
        account_name: { type: "string" },
        verified_available_balance: { type: "number" },
        verified_utilized_debt: { type: "number" },
        verified_own_balance: { type: "number" },
        as_of_at: { type: "string", description: "ISO timestamp; defaults to now" },
        reconciled_by: { type: "string", description: "gemini-mcp, claude-code, manual, or another audit actor" },
        lock_existing_txns: { type: "boolean", default: true },
        notes: { type: "string" },
        confirm: { type: "boolean", default: false },
        idempotency_key: { type: "string", description: "Optional 8-128 char client key for confirm=true" },
      },
    },
  },
  {
    name: "set_account_opening_balance",
    description: "Set an account balance at the start of a date by previewing and, after approval, inserting an append-only Balance Adjustment transaction. initial_balance is never changed.",
    inputSchema: {
      type: "object",
      required: ["opening_date", "target_balance"],
      properties: {
        account_id: { type: "string" },
        account_name: { type: "string" },
        opening_date: { type: "string", description: "YYYY-MM-DD opening-adjustment date" },
        occurred_at: { type: "string", description: "Optional exact ISO timestamp on opening_date, e.g. 2026-08-22T06:59:00+07:00" },
        target_balance: { type: "number", description: "Desired own balance immediately after the opening adjustment" },
        reason: { type: "string", description: "Required for confirm=true and audit" },
        confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "get_finance_accounts",
    description: "Read account configuration safely. Filter by account_name/type and include_inactive; this does not expose or modify ledger balances.",
    inputSchema: {
      type: "object",
      properties: {
        account_name: { type: "string" },
        type: { type: "string" },
        include_inactive: { type: "boolean", default: false },
        limit: { type: "integer", default: 100, minimum: 1, maximum: 200 },
      },
    },
  },
  {
    name: "get_finance_admin_audit",
    description: "Read the audit trail for approved admin configuration updates. Filter by resource and/or record_id; this tool is read-only.",
    inputSchema: {
      type: "object",
      properties: {
        resource: { type: "string", enum: ["account", "cashback_rule", "person", "category", "shop", "deploy_config", "balance_adjustment"] },
        record_id: { type: "string" },
        limit: { type: "integer", default: 50, minimum: 1, maximum: 200 },
      },
    },
  },
  {
    name: "update_finance_account",
    description: "Safely update allowlisted account configuration. First call with confirm=false to preview; only call confirm=true after explicit user approval. Ledger and initial_balance are never writable.",
    inputSchema: {
      type: "object",
      required: ["changes"],
      properties: {
        account_id: { type: "string" },
        account_name: { type: "string", description: "Exact account name; account_id is preferred" },
        changes: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { type: "string" }, type: { type: "string" }, is_active: { type: "boolean" }, status: { type: "string" },
            parent_id: { type: ["string", "null"] }, credit_limit: { type: "number", minimum: 0 },
            cashback_type: { type: ["string", "null"] }, billing_day: { type: ["integer", "null"], minimum: 1, maximum: 31 },
            payment_due_day: { type: ["integer", "null"], minimum: 1, maximum: 31 }, receiver_name: { type: ["string", "null"] },
            account_number: { type: ["string", "null"] }, bank_receive: { type: ["string", "null"] }, bank_number: { type: ["string", "null"] },
            image_url: { type: ["string", "null"] }, is_salary_account: { type: "boolean" }, is_mom_salary_account: { type: "boolean" },
            annual_fee: { type: "number", minimum: 0 }, cashback_policy: { type: ["object", "array", "null"] },
            interest_config: { type: ["object", "array", "null"] }, fx_fee_rate: { type: ["number", "null"], minimum: 0 },
            fx_fee_on_refund: { type: "boolean" },
          },
        },
        reason: { type: "string" },
        confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "get_finance_cashback_rules",
    description: "Read cashback configuration by account/category without changing rules.",
    inputSchema: {
      type: "object",
      properties: { account_name: { type: "string" }, limit: { type: "integer", default: 200, minimum: 1, maximum: 200 } },
    },
  },
  {
    name: "update_finance_cashback_rule",
    description: "Safely update an allowlisted cashback rule. Resolve its UUID with get_finance_cashback_rules, preview with confirm=false, then use confirm=true only after approval.",
    inputSchema: {
      type: "object",
      required: ["changes"],
      properties: {
        rule_id: { type: "string" },
        account_name: { type: "string" },
        category_name: { type: "string" },
        changes: {
          type: "object",
          additionalProperties: false,
          properties: {
            account_id: { type: "string" }, category_id: { type: ["string", "null"] }, rate: { type: ["number", "null"], minimum: 0 },
            fixed_amount: { type: "number", minimum: 0 }, max_budget: { type: ["number", "null"], minimum: 0 },
            is_excluded: { type: "boolean" }, merchant_match: { type: ["string", "null"] },
            min_cycle_spend: { type: "number", minimum: 0 }, exclude_mcc: { type: ["string", "null"] }, sub_caps: { type: "array" },
          },
        },
        reason: { type: "string" }, confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "get_finance_people",
    description: "Read people and Google Sheet synchronization configuration without changing it.",
    inputSchema: {
      type: "object",
      properties: { person_name: { type: "string" }, include_inactive: { type: "boolean", default: false }, limit: { type: "integer", default: 100, minimum: 1, maximum: 200 } },
    },
  },
  {
    name: "update_finance_person",
    description: "Safely update allowlisted person or Sheet-sync configuration. Always preview with confirm=false before an approved confirm=true call.",
    inputSchema: {
      type: "object",
      required: ["changes"],
      properties: {
        person_id: { type: "string" }, person_name: { type: "string" },
        changes: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { type: "string" }, label: { type: ["string", "null"] }, is_active: { type: "boolean" }, image_url: { type: ["string", "null"] },
            sheet_url: { type: ["string", "null"] }, has_electricity: { type: "boolean" }, has_water: { type: "boolean" },
            repay_account_id: { type: ["string", "null"] }, is_favorite: { type: "boolean" }, sheet_show_bank_account: { type: "boolean" },
            sheet_show_qr_image: { type: "boolean" }, sheet_mode: { type: ["string", "null"] }, sheet_year_url: { type: ["string", "null"] },
            disable_installment_gen: { type: "boolean" }, sheet_receipt_info: { type: ["object", "array", "null"] },
            balance_tolerance: { type: ["number", "null"], minimum: 0 },
          },
        },
        reason: { type: "string" }, confirm: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "get_finance_deploy_configs",
    description: "Read safe deployment/Sheet endpoint configuration metadata by person and type.",
    inputSchema: {
      type: "object",
      properties: { person_name: { type: "string" }, type: { type: "string" }, limit: { type: "integer", default: 200, minimum: 1, maximum: 200 } },
    },
  },
  {
    name: "update_finance_deploy_config",
    description: "Safely update allowlisted deployment/Sheet endpoint configuration. Preview with confirm=false, then require approval before confirm=true.",
    inputSchema: {
      type: "object",
      required: ["changes"],
      properties: {
        config_id: { type: "string" }, person_name: { type: "string" }, type: { type: "string" },
        changes: {
          type: "object",
          additionalProperties: false,
          properties: {
            type: { type: "string" }, person_id: { type: ["string", "null"] }, sheet_url: { type: ["string", "null"] },
            spreadsheet_url: { type: ["string", "null"] }, config_json: { type: ["object", "array", "null"] },
          },
        },
        reason: { type: "string" }, confirm: { type: "boolean", default: false },
      },
    },
  },
    {
    name: "submit_finance_transaction",
      description: "Preview or atomically submit one transaction to Turso/libSQL. confirm defaults false and never writes. type=transfer requires target_account_name/to_account_id and creates linked expense+income legs in one confirmed batch. Duplicate fingerprints are rejected unless allow_duplicate=true.",
    inputSchema: {
      type: "object",
      required: ["amount", "type", "account_name", "category_name"],
      properties: {
        amount: { type: "number", description: "Positive amount in VND" },
        type: { type: "string", enum: ["expense", "income", "transfer"] },
        account_name: { type: "string", description: "Exact account, card, or yield pocket name (e.g. Shinhan Supreme, Vpbank Premier)" },
        target_account_name: { type: "string", description: "Required destination account for type=transfer" },
        to_account_id: { type: "string", description: "Destination account UUID for type=transfer (takes precedence over target_account_name)" },
        category_name: { type: "string", description: "Exact category name or code from public.categories (e.g. Other Income, Salary, Food & Dining, Internal Transfer, Bills & Utilities, Repayment, Refund, Uncategorized)" },
        person_name: { type: "string", description: "Person name for debt/repayment (optional)" },
        notes: { type: "string", description: "Transaction note" },
        occurred_at: { type: "string", description: "Optional ISO timestamp e.g. 2026-11-17T09:00:00+07:00" },
        subtype: { type: "string", description: "lent or repayment (optional)" },
        shop_source: { type: "string", description: "Shop or bank name (optional)" },
        cashback_share_percent: { type: "number", default: 0 },
        cashback_share_fixed: { type: "number", default: 0 },
        final_price: { type: "number", minimum: 0, description: "Optional final debt/share amount; when omitted it is calculated from amount and cashback share" },
        persisted_cycle_tag: { type: "string", description: "Optional YYYY-MM card cycle; defaults from occurred_at and account billing day" },
        debt_cycle_tag: { type: "string", description: "Optional YYYY-MM person-debt cycle; defaults to persisted cycle for person transactions" },
        is_sync_sheet: { type: "boolean", default: true },
        allow_duplicate: { type: "boolean", default: false, description: "Explicit override for the 10-minute/exact-timestamp duplicate guard" },
        confirm: { type: "boolean", default: false, description: "Preview only unless true" },
        idempotency_key: { type: "string", description: "Optional 8-128 char client key; repeating the same key+payload returns the stored result instead of writing twice" },
      },
    },
  },
  {
    name: "submit_finance_transactions_batch",
    description: "Atomically submit multiple transactions in ONE Turso/libSQL batch, then consolidate Google Sheet sync. Returns all UUIDs, updated balances/debts, timings and idempotent replay status; never writes D1 fallback when Turso is unavailable.",
    inputSchema: {
      type: "object",
      required: ["transactions"],
      properties: {
        transactions: {
          type: "array",
          items: {
            type: "object",
            required: ["amount", "type", "account_name"],
            properties: {
              amount: { type: "number" },
              type: { type: "string", enum: ["expense", "income", "transfer"] },
              account_name: { type: "string" },
              target_account_name: { type: "string", description: "Required destination account for type=transfer" },
              to_account_id: { type: "string", description: "Destination account UUID for type=transfer" },
              person_name: { type: "string" },
              notes: { type: "string" },
              occurred_at: { type: "string", description: "ISO timestamp e.g. 2026-11-03T12:00:00+07:00" },
              category_name: { type: "string", description: "Exact category name or code from get_finance_context" },
              subtype: { type: "string" },
              shop_source: { type: "string" },
              cashback_share_percent: { type: "number", default: 0 },
              cashback_share_fixed: { type: "number", default: 0 },
              is_sync_sheet: { type: "boolean", default: true },
              allow_duplicate: { type: "boolean", default: false, description: "Override duplicate guard for this transaction only" },
              idempotency_key: { type: "string", description: "Optional unique key stored on this transaction" },
            },
          },
        },
        sync_sheet: { type: "boolean", default: true },
        allow_duplicate: { type: "boolean", default: false, description: "Override duplicate guard for the full batch" },
        confirm: { type: "boolean", default: false, description: "Preview only unless true" },
        idempotency_key: { type: "string", description: "Optional 8-128 char client key; repeating the same key+payload returns the stored result instead of writing twice" },
      },
    },
  },
  {
    name: "update_finance_transaction",
    description: "Update all transaction fields by txn_id or smart context. Call confirm=false for before/after_preview (default), then confirm=true after approval. amount and final_price are independent: either field updates only that field. Use changes for no-UUID updates.",
    inputSchema: {
      type: "object",
      properties: {
        txn_id: { type: "string", description: "Full UUID of the transaction to update (optional when smart resolver is unambiguous)" },
        person_name: { type: "string", description: "Person resolver/filter or new person_name when updating" },
        keyword: { type: "string", description: "Resolver keyword matched against notes/shop/category/person" },
        notes: { type: "string", description: "New note or resolver keyword" },
        account_name: { type: "string", description: "New source account/card name (e.g. Vib Max)" },
        account_id: { type: "string", description: "New source account UUID" },
        amount: { type: "number", description: "New original amount or resolver amount" },
        final_price: { type: "number", minimum: 0, description: "New final/debt amount or resolver amount" },
        occurred_at: { type: "string", description: "New ISO timestamp or resolver date/time" },
        cycle_tag: { type: "string", description: "Resolver YYYY-MM cycle" },
        persisted_cycle_tag: { type: "string", description: "New persisted card cycle YYYY-MM" },
        debt_cycle_tag: { type: ["string", "null"], description: "New person debt cycle YYYY-MM or null" },
        cashback_share_percent: { type: "number", minimum: 0, description: "New cashback share percent" },
        cashback_share_fixed: { type: "number", minimum: 0, description: "New fixed cashback share" },
        type: { type: "string", enum: ["expense", "income", "transfer"], description: "Convert transaction type (optional)" },
        subtype: { type: ["string", "null"], description: "Update or clear subtype e.g. lent, repayment, or null (optional)" },
        target_account_name: { type: ["string", "null"], description: "Destination account for transfer ONLY" },
        to_account_id: { type: ["string", "null"], description: "Direct target account UUID for from_account_id (optional)" },
        linked_account_id: { type: ["string", "null"], description: "Alias for to_account_id (optional)" },
        shop_source: { type: "string", description: "Merchant/shop name only (Shopee/Lazada)" },
        category_name: { type: "string", description: "Exact category name or code from public.categories (optional)" },
        is_sync_sheet: { type: "boolean", description: "Set false to hide this txn from Person Google Sheet while keeping DB balanced, or true to show (optional)" },
        changes: {
          type: "object",
          additionalProperties: false,
          description: "Explicit partial update mask for smart resolution. Only listed fields are changed.",
          properties: {
            amount: { type: "number", minimum: 0 },
            final_price: { type: ["number", "null"], minimum: 0 },
            type: { type: "string", enum: ["expense", "income", "transfer"] },
            subtype: { type: ["string", "null"] },
            account_name: { type: "string" },
            account_id: { type: "string" },
            target_account_name: { type: ["string", "null"] },
            to_account_id: { type: ["string", "null"] },
            linked_account_id: { type: ["string", "null"] },
            person_name: { type: ["string", "null"] },
            category_name: { type: "string" },
            notes: { type: ["string", "null"] },
            shop_source: { type: ["string", "null"] },
            occurred_at: { type: "string" },
            persisted_cycle_tag: { type: ["string", "null"] },
            debt_cycle_tag: { type: ["string", "null"] },
            cashback_share_percent: { type: "number", minimum: 0 },
            cashback_share_fixed: { type: "number", minimum: 0 },
            is_sync_sheet: { type: "boolean" },
          },
        },
        confirm: { type: "boolean", default: false, description: "false = preview only; true = apply after explicit user approval" },
        idempotency_key: { type: "string", description: "Optional 8-128 char client key; repeating the same key+payload returns the stored result instead of writing twice" },
        override_lock: { type: "boolean", default: false, description: "Allow one reviewed mutation of a locked reconciled transaction; mutation clears its reconciliation lock metadata" },
      },
    },
  },
  {
    name: "delete_finance_transaction",
    description: "Safely delete one UUID/smart match, or many UUIDs with txn_ids. confirm=false previews backups; confirm=true deletes the list atomically in one DB transaction and returns deleted_ids, updated_accounts, timings and Sheet sync status.",
    inputSchema: {
      type: "object",
      properties: {
        txn_id: { type: "string", description: "Full UUID (optional when smart resolver is unambiguous)" },
        txn_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100, description: "Full transaction UUIDs for one atomic preview/delete operation; preferred for cleanup" },
        person_name: { type: "string", description: "Resolver person name" },
        notes: { type: "string", description: "Resolver note/keyword" },
        keyword: { type: "string", description: "Resolver keyword" },
        account_name: { type: "string", description: "Resolver account/card name" },
        amount: { type: "number", description: "Resolver original or final amount" },
        final_price: { type: "number", description: "Resolver final/debt amount" },
        occurred_at: { type: "string", description: "Resolver date/timestamp" },
        cycle_tag: { type: "string", description: "Resolver YYYY-MM cycle" },
        confirm: { type: "boolean", default: false, description: "false = dry-run returning backup for user confirmation; true = actually delete and return backup + updated balance" },
        override_lock: { type: "boolean", default: false, description: "Allow deletion of a locked reconciled transaction after explicit review" },
        idempotency_key: { type: "string", description: "Optional 8-128 char client key; repeating the same key+payload returns the stored result instead of writing twice" },
      },
    },
  },
  {
    name: "sync_person_sheet",
    description: "Manually trigger Google Sheet FULL_SYNC for a specific person and cycle tag (e.g. 2026-11).",
    inputSchema: {
      type: "object",
      required: ["person_name", "cycle_tag"],
      properties: {
        person_name: { type: "string", description: "Person name (e.g. Lam, Tuan, Mom)" },
        cycle_tag: { type: "string", description: "Cycle tag YYYY-MM (e.g. 2026-11)" },
      },
    },
  },
  {
    name: "save_learned_alias",
    description: "Save a user abbreviation / alias permanently in Live DB (e.g. 'sh pre' -> 'Shinhan Premier') so Telegram, Mistral, and Claude all remember it in future sessions.",
    inputSchema: {
      type: "object",
      required: ["alias", "target_name"],
      properties: {
        alias: { type: "string", description: "Short abbreviation or nickname typed by user (lowercase trimmed)" },
        target_type: { type: "string", enum: ["account", "person", "category", "shop", "rule"], default: "account" },
        target_name: { type: "string", description: "Exact canonical name in DB (e.g. Shinhan Premier, Vpbank Premier)" },
        notes: { type: "string", description: "Optional context" },
      },
    },
  },
];

const CREATE_FINANCE = createFinanceCreateTools({
  queryPrimary,
  executeSqlTransaction,
  assertPrimaryWritable: async (env) => {
    await queryPrimary(env, "SELECT 1 AS ok");
  },
});
BRIDGE_TOOLS.push(...CREATE_FINANCE.tools);

const AUTOPAY_CYCLE = createAutopayCycleTools({
  queryPrimary,
  executeSqlTransaction,
  assertPrimaryWritable: async (env) => {
    await queryPrimary(env, "SELECT 1 AS ok");
  },
  submitRepayLeg: (env, payload) => submitParsedTxnToNeon(env, payload),
  sendTgText,
  editTgText,
});
BRIDGE_TOOLS.push(...AUTOPAY_CYCLE.tools);

const SYSTEM_AUTO = createSystemAutomation({
  queryPrimary,
  executeSqlTransaction,
  submitTxn: (env, payload) => submitParsedTxnToNeon(env, payload),
  sendTgText,
  editTgText,
});

const FULL_POWER = createFullPowerTools({
  queryNeon,
  probeDatabase: probeFinanceDatabase,
  runtime: DATABASE_RUNTIME,
  getDbBackend,
  bridgeVersion: BRIDGE_VERSION,
  listToolNames: () => BRIDGE_TOOLS.map((tool) => tool.name),
});
BRIDGE_TOOLS.push(...FULL_POWER.tools);
const MCP_REGISTRY = assertMcpToolRegistry(BRIDGE_TOOLS);

const IDEMPOTENT_WRITE_TOOLS = new Set([
  "submit_finance_transaction",
  "submit_finance_transactions_batch",
  "update_finance_transaction",
  "delete_finance_transaction",
  "seal_account_reconciliation",
]);

function sanitizeLedgerPreview(result) {
  const { id: _id, paired_transaction_id: _pairedId, ...preview } = result || {};
  return preview;
}

async function previewLedgerSubmit(env, toolName, args) {
  if (toolName === "submit_finance_transaction") {
    const prepared = await prepareParsedTxnToSqlite(env, args);
    return {
      status: "confirmation_required",
      preview_only: true,
      operation: toolName,
      transaction: sanitizeLedgerPreview(prepared.result),
      ledger_insert_count: prepared.statements.length,
      duplicate_policy: args.allow_duplicate === true ? "allow_duplicate" : "strict_fingerprint_guard",
      confirmation_hint: "Call again with confirm=true to write; use the same idempotency_key for retries.",
    };
  }
  const items = Array.isArray(args.transactions) ? args.transactions : [];
  const [accounts, people, categories, shops] = await Promise.all([
    queryNeon(env, "SELECT id, name, type, parent_id, billing_day FROM public.accounts"),
    queryNeon(env, "SELECT id, name, label FROM public.people"),
    queryNeon(env, "SELECT id, name, code FROM public.categories"),
    queryNeon(env, "SELECT id, name FROM public.shops"),
  ]);
  const lookup = {
    accountsByName: new Map(accounts.map((row) => [String(row.name).trim().toLowerCase(), row])),
    accountsById: new Map(accounts.map((row) => [String(row.id), row])),
    people,
    categoriesByName: new Map(categories.map((row) => [String(row.name).trim().toLowerCase(), row])),
    categoriesByCode: new Map(categories.filter((row) => row.code).map((row) => [String(row.code).trim().toLowerCase(), row])),
    shopsByName: new Map(shops.map((row) => [String(row.name).trim().toLowerCase(), row])),
  };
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

async function executeBridgeTool(env, toolName, args = {}) {
  if (CREATE_FINANCE.handlers[toolName]) return await CREATE_FINANCE.handlers[toolName](env, args);
  if (AUTOPAY_CYCLE.handlers[toolName]) return await AUTOPAY_CYCLE.handlers[toolName](env, args);
  if (FULL_POWER.handlers[toolName]) return await FULL_POWER.handlers[toolName](env, args);
  if (IDEMPOTENT_WRITE_TOOLS.has(toolName)) {
    await validateWriteArgs(queryNeon, env, toolName, args);
    if (["submit_finance_transaction", "submit_finance_transactions_batch"].includes(toolName) && args.confirm !== true) {
      return await previewLedgerSubmit(env, toolName, args);
    }
    const isDryRunWrite = args.confirm !== true && [
      "delete_finance_transaction",
      "update_finance_transaction",
      "seal_account_reconciliation",
    ].includes(toolName);
    if (!isDryRunWrite && args.idempotency_key) {
      const { idempotency_key: _key, ...writeArgs } = args;
      const ledgerArgs = toolName === "submit_finance_transaction"
        ? { ...writeArgs, idempotency_key: args.idempotency_key }
        : writeArgs;
      return await runIdempotent(
        queryNeon,
        env,
        toolName,
        args,
        (onCommitted) => executeLedgerWrite(env, toolName, ledgerArgs, onCommitted)
      );
    }
    return await executeLedgerWrite(env, toolName, args);
  }
  return await executeLegacyTool(env, toolName, args);
}

async function executeLedgerWrite(env, toolName, args, onCommitted = null) {
  if (toolName === "submit_finance_transaction") return await submitParsedTxnToNeon(env, args, onCommitted);
  if (toolName === "submit_finance_transactions_batch") return await submitBatchTxnsToNeon(env, args, onCommitted);
  if (toolName === "update_finance_transaction") return await updateTxnInNeon(env, args);
  if (toolName === "seal_account_reconciliation") return await sealAccountReconciliation(env, args);
  if (toolName === "delete_finance_transaction" && Array.isArray(args.txn_ids)) {
    return await deleteTxnsBatchFromNeon(env, args, onCommitted);
  }
  return await deleteTxnFromNeon(env, args.txn_id, Boolean(args.confirm), args);
}

async function executeLegacyTool(env, toolName, args = {}) {
  if (toolName === "get_finance_context") {
    const [accounts, people, categories, shops, learned_aliases] = await Promise.all([
      queryNeon(env, `SELECT v.account_name, v.type, v.account_number, v.billing_day, v.own_balance, v.available_balance, pa.name AS parent_account_name FROM public.v_account_available_balance v JOIN public.accounts a ON a.id = v.account_id LEFT JOIN public.accounts pa ON pa.id = a.parent_id WHERE v.is_active = true ORDER BY v.type, v.account_name`),
      queryNeon(env, "SELECT name, label FROM public.people ORDER BY name"),
      queryNeon(env, "SELECT id, name, code FROM public.categories ORDER BY name"),
      queryNeon(env, "SELECT id, name FROM public.shops ORDER BY name"),
      queryNeon(env, "SELECT alias, target_type, target_name FROM public.agent_aliases ORDER BY alias").catch(() => []),
    ]);
    return {
      accounts,
      people,
      categories,
      shops,
      learned_aliases,
      conventions: {
        internal_transfer: "Use type='transfer' (or expense/income legs), category_name='Internal Transfer', notes='Chuyển <Src> -> <Dst>'",
        yield_withdraw: "Submit expense on Yield Pocket (e.g. 'Vpbank Premier') -> RPC auto-creates 2 legs ('Rút ... -> ...' & 'Từ ... chuyển sang')",
        card_repay: "Transfer from Bank (expense) + Income on Credit Card, category_name='Internal Transfer'",
        category_required: "Every transaction MUST have a valid category_name (never NULL)",
      },
    };
  }
  if (toolName === "save_learned_alias") {
    const alias = String(args.alias || "").trim().toLowerCase();
    const targetName = String(args.target_name || "").trim();
    const targetType = String(args.target_type || "account").trim().toLowerCase();
    if (!alias || !targetName) throw new Error("alias and target_name are required");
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
  if (toolName === "submit_finance_transaction") {
    return await submitParsedTxnToNeon(env, args);
  }
  if (toolName === "submit_finance_transactions_batch") {
    return await submitBatchTxnsToNeon(env, args);
  }
  if (toolName === "update_finance_transaction") {
    return await updateTxnInNeon(env, args);
  }
  if (toolName === "delete_finance_transaction") {
    return await deleteTxnFromNeon(env, args.txn_id, Boolean(args.confirm), args);
  }
  if (toolName === "sync_person_sheet") {
    return await syncPersonSheetFromWorker(env, args.person_name, args.cycle_tag);
  }
  throw new BridgeError("UNKNOWN_TOOL", `Unknown tool: ${toolName}`);
}

const _modelDiscoveryCache = new Map();

async function fetchJsonCached(cacheKey, url, headers = {}, ttlMs = 300000) {
  const cached = _modelDiscoveryCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ttlMs) return cached.data;
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(3500) });
    if (!res.ok) return null;
    const data = await res.json();
    _modelDiscoveryCache.set(cacheKey, { ts: Date.now(), data });
    return data;
  } catch (e) {
    return null;
  }
}

async function discoverGeminiModels(apiKey) {
  const data = await fetchJsonCached(
    "gemini_models",
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
  );
  const list = Array.isArray(data?.models) ? data.models : [];
  const flash = list
    .filter((m) =>
      Array.isArray(m.supportedGenerationMethods) &&
      m.supportedGenerationMethods.includes("generateContent") &&
      /flash/i.test(m.name || "") &&
      !/(tts|image|audio|lite|8b|exp|preview-0|omni|robotics|computer-use|2\.5-flash|2\.0-flash)/i.test(m.name || "")
    )
    .map((m) => String(m.name).replace(/^models\//, ""))
    .sort((a, b) => {
      const score = (id) => (/^gemini-3\.\d+-flash$/i.test(id) ? 5 : /gemini-3.*flash/i.test(id) ? 4 : /flash-latest/i.test(id) ? 3 : /flash/i.test(id) ? 2 : 1);
      return score(b) - score(a) || b.localeCompare(a);
    });
  return flash.slice(0, 2);
}

async function discoverGroqModels(apiKey) {
  const data = await fetchJsonCached(
    "groq_models",
    "https://api.groq.com/openai/v1/models",
    { Authorization: `Bearer ${apiKey}` }
  );
  const list = Array.isArray(data?.data) ? data.data : [];
  const chat = list
    .filter((m) => m.id && !/(whisper|guard|safeguard|tts|distil|playai|orpheus)/i.test(m.id))
    .map((m) => m.id)
    .sort((a, b) => {
      const score = (id) => (/llama-3\.3-70b/i.test(id) ? 4 : /llama-3\.1-8b|llama-4/i.test(id) ? 3 : /qwen|gpt-oss-120b/i.test(id) ? 2 : 1);
      return score(b) - score(a);
    });
  return chat.slice(0, 2);
}

async function discoverNvidiaModels(apiKey) {
  const data = await fetchJsonCached(
    "nvidia_models",
    "https://integrate.api.nvidia.com/v1/models",
    { Authorization: `Bearer ${apiKey}` }
  );
  const list = Array.isArray(data?.data) ? data.data : [];
  const chat = list
    .filter((m) => m.id && !/(embed|rerank|guard|safety|parse|ocr|flux|sdxl|cosmos|audio|riva|ultra|550b|405b)/i.test(m.id))
    .map((m) => m.id)
    .sort((a, b) => {
      const score = (id) => {
        if (/llama-3\.3-70b|qwen.*(32b|72b|3\.5)|deepseek-v3/i.test(id)) return 3;
        if (/llama-3\.1-70b|mistral/i.test(id)) return 2;
        return 1;
      };
      return score(b) - score(a);
    });
  return chat.slice(0, 2);
}

async function discoverOpenRouterFreeModels(hasImage) {
  const data = await fetchJsonCached("openrouter_free_models", "https://openrouter.ai/api/v1/models");
  const list = Array.isArray(data?.data) ? data.data : [];
  const freeTool = list.filter((m) => {
    const p = m?.pricing;
    if (!p || String(p.prompt) !== "0" || String(p.completion) !== "0") return false;
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    if (!params.includes("tools")) return false;
    if (hasImage) {
      const mods = m?.architecture?.input_modalities || [];
      if (!mods.includes("image")) return false;
    }
    return true;
  });
  freeTool.sort((a, b) => {
    const score = (id) => {
      if (/qwen.*(72b|32b|coder|3)|gemini|llama-3\.3|mistral|deepseek/i.test(id)) return 3;
      if (/llama|gemma|stepfun|arcee/i.test(id)) return 2;
      return 1;
    };
    return score(b.id) - score(a.id);
  });
  const picked = ["openrouter/free"];
  for (const m of freeTool) {
    if (m.id && !picked.includes(m.id) && !/gemma-4|ling-3/i.test(m.id)) {
      picked.push(m.id);
      if (picked.length >= 2) break;
    }
  }
  return picked;
}

async function buildTelegramProviderList(env, hasImage) {
  const providers = [];
  if (env.AI_PROVIDERS_JSON) {
    try {
      const parsed = JSON.parse(env.AI_PROVIDERS_JSON);
      if (Array.isArray(parsed)) {
        for (const p of parsed) {
          if (p && p.key && p.url && p.model) providers.push(p);
        }
      }
    } catch (e) {}
  }
  if (env.AI_API_KEY && env.AI_BASE_URL && env.AI_MODEL) {
    providers.push({ name: "custom", url: env.AI_BASE_URL.trim(), key: env.AI_API_KEY.trim(), model: env.AI_MODEL.trim() });
  }
  if (env.GROQ_API_KEY) {
    const key = env.GROQ_API_KEY.trim();
    const models = env.GROQ_MODEL
      ? [env.GROQ_MODEL.trim()]
      : await discoverGroqModels(key);
    for (const m of (models.length ? models : ["llama-3.3-70b-versatile"])) {
      providers.push({ name: "groq", url: "https://api.groq.com/openai/v1/chat/completions", key, model: m });
    }
  }
  if (env.MISTRAL_API_KEY) {
    providers.push({ name: "mistral", url: "https://api.mistral.ai/v1/chat/completions", key: env.MISTRAL_API_KEY.trim(), model: (env.MISTRAL_MODEL || (hasImage ? "pixtral-12b-2409" : "mistral-small-latest")).trim() });
  }
  if (env.DEEPSEEK_API_KEY) {
    providers.push({ name: "deepseek", url: "https://api.deepseek.com/chat/completions", key: env.DEEPSEEK_API_KEY.trim(), model: (env.DEEPSEEK_MODEL || "deepseek-chat").trim() });
  }
  if (env.GITHUB_TOKEN) {
    providers.push({ name: "github", url: "https://models.github.ai/inference/chat/completions", key: env.GITHUB_TOKEN.trim(), model: (env.GITHUB_MODEL || "openai/gpt-4o-mini").trim() });
  }
  if (env.GEMINI_API_KEY) {
    const key = env.GEMINI_API_KEY.trim();
    const models = env.GEMINI_MODEL
      ? [env.GEMINI_MODEL.trim()]
      : await discoverGeminiModels(key);
    for (const m of (models.length ? models : ["gemini-3.8-flash"])) {
      providers.push({ name: "gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", key, model: m });
    }
  }
  if (env.OPENROUTER_API_KEY) {
    const orKey = env.OPENROUTER_API_KEY.trim();
    const liveFree = await discoverOpenRouterFreeModels(hasImage);
    for (const m of liveFree) {
      providers.push({ name: "openrouter", url: "https://openrouter.ai/api/v1/chat/completions", key: orKey, model: m });
    }
  }
  if (env.NVIDIA_API_KEY) {
    const key = env.NVIDIA_API_KEY.trim();
    const models = env.NVIDIA_MODEL
      ? [env.NVIDIA_MODEL.trim()]
      : await discoverNvidiaModels(key);
    for (const m of (models.length ? models : ["meta/llama-3.3-70b-instruct"])) {
      providers.push({ name: "nvidia", url: "https://integrate.api.nvidia.com/v1/chat/completions", key, model: m });
    }
  }
  return providers;
}

function fmtVnd(n) {
  return Math.round(Number(n || 0)).toLocaleString("vi-VN") + " ₫";
}

function formatDeleteResultMessage(res) {
  if (!res || res.status === "not_found") {
    return `⚠️ Không tìm thấy giao dịch \`${res?.txn_id || ""}\` (có thể đã được xoá trước đó).`;
  }
  if (res.status !== "deleted") {
    return `⚠️ Không thể xoá: ${res?.message || JSON.stringify(res)}`;
  }
  const b = res.deleted_backup || {};
  const ua = res.updated_account;
  const ss = res.sheet_sync;
  const lines = [
    `✅ *Đã xoá giao dịch thành công!*`,
    `• ID: \`${b.id}\``,
    `• Số tiền: *${fmtVnd(b.amount)}* (${b.type || ""}${b.subtype ? " / " + b.subtype : ""})`,
    `• Thẻ/TK: *${b.account_name || "-"}*${b.person_name ? " • Người: *" + b.person_name + "*" : ""}${b.debt_cycle_tag ? " • Kỳ: `" + b.debt_cycle_tag + "`" : ""}`,
    `• Nguồn: ${b.shop_name || b.shop_source || "-"} • Ghi chú: ${b.notes || "-"}`,
  ];
  if (ua) {
    lines.push("");
    if (ua.type === "credit_card") {
      lines.push(`💳 *${ua.account_name}* (SK ngày ${ua.billing_day || "-"} • Hạn TT ngày ${ua.payment_due_day || "-"})`);
      lines.push(`• Khả dụng: *${fmtVnd(ua.available_balance)}* | Dư nợ: *${fmtVnd(ua.utilized_debt)}* | HM: ${fmtVnd(ua.effective_credit_limit)}`);
    } else {
      lines.push(`🏦 *${ua.account_name}*`);
      const yBal = ua.yield_balance != null ? ` | Hũ: *${fmtVnd(ua.yield_balance)}*` : "";
      lines.push(`• Số dư riêng: *${fmtVnd(ua.own_balance)}*${yBal} | Tổng: *${fmtVnd(ua.available_balance)}*`);
    }
  }
  if (ss) {
    lines.push(ss.status === "ok" || ss.ok ? `📄 Google Sheet (${b.person_name}): Đã đồng bộ lại ✅` : `⚠️ Sheet sync: ${ss.error || JSON.stringify(ss)}`);
  }
  return lines.join("\n");
}

async function tgApi(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json().catch(() => ({ ok: false }));
}

function extractUniqueUuids(text = "", maxCount = 6) {
  const matches = String(text || "").match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
  const seen = new Set();
  const out = [];
  for (const m of matches) {
    const id = m.toLowerCase();
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

function attachAutoCopyUuidButtons(text, replyMarkup = null) {
  const uuids = extractUniqueUuids(text, 6);
  if (!uuids.length) return replyMarkup;
  const existingRows = Array.isArray(replyMarkup?.inline_keyboard)
    ? replyMarkup.inline_keyboard.map((row) => [...row])
    : [];
  const hasCopyAlready = existingRows.some((row) => row.some((btn) => btn && btn.copy_text));
  if (hasCopyAlready) return { inline_keyboard: existingRows };

  if (uuids.length === 1) {
    existingRows.unshift([{ text: "📎 Copy ID", copy_text: { text: uuids[0] } }]);
  } else {
    const copyRows = [];
    for (let i = 0; i < uuids.length; i += 2) {
      const row = [];
      for (const offset of [0, 1]) {
        const id = uuids[i + offset];
        if (!id) break;
        row.push({ text: `📎 Copy #${i + offset + 1} (${id.slice(0, 6)})`, copy_text: { text: id } });
      }
      if (row.length) copyRows.push(row);
    }
    existingRows.push(...copyRows);
  }
  return { inline_keyboard: existingRows };
}

function stripCopyTextButtons(replyMarkup = null) {
  if (!Array.isArray(replyMarkup?.inline_keyboard)) return null;
  const rows = replyMarkup.inline_keyboard
    .map((row) => row.filter((btn) => btn && !btn.copy_text))
    .filter((row) => row.length > 0);
  return rows.length ? { inline_keyboard: rows } : null;
}

async function sendTgText(env, chatId, text, replyMarkup = null) {
  const enrichedMarkup = attachAutoCopyUuidButtons(text, replyMarkup);
  const payload = { chat_id: chatId, text, parse_mode: "Markdown" };
  if (enrichedMarkup) payload.reply_markup = enrichedMarkup;
  let data = await tgApi(env, "sendMessage", payload);
  if (!data.ok) {
    const plain = { chat_id: chatId, text };
    if (enrichedMarkup) plain.reply_markup = enrichedMarkup;
    data = await tgApi(env, "sendMessage", plain);
  }
  if (!data.ok && enrichedMarkup) {
    const fallbackMarkup = stripCopyTextButtons(replyMarkup);
    const fallbackPayload = { chat_id: chatId, text };
    if (fallbackMarkup) fallbackPayload.reply_markup = fallbackMarkup;
    data = await tgApi(env, "sendMessage", fallbackPayload);
  }
  return data?.result?.message_id || null;
}

async function editTgText(env, chatId, messageId, text, replyMarkup = null) {
  if (!messageId) return sendTgText(env, chatId, text, replyMarkup);
  const enrichedMarkup = attachAutoCopyUuidButtons(text, replyMarkup);
  const payload = { chat_id: chatId, message_id: messageId, text, parse_mode: "Markdown" };
  if (enrichedMarkup) payload.reply_markup = enrichedMarkup;
  let data = await tgApi(env, "editMessageText", payload);
  if (!data.ok) {
    const plain = { chat_id: chatId, message_id: messageId, text };
    if (enrichedMarkup) plain.reply_markup = enrichedMarkup;
    data = await tgApi(env, "editMessageText", plain);
  }
  if (!data.ok && enrichedMarkup) {
    const fallbackMarkup = stripCopyTextButtons(replyMarkup);
    const fallbackPayload = { chat_id: chatId, message_id: messageId, text };
    if (fallbackMarkup) fallbackPayload.reply_markup = fallbackMarkup;
    data = await tgApi(env, "editMessageText", fallbackPayload);
  }
  if (!data.ok) {
    return sendTgText(env, chatId, text, replyMarkup);
  }
  return messageId;
}

function parseJsonColumn(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

async function loadTgSession(env, chatId) {
  try {
    const rows = await queryNeon(
      env,
      `SELECT history, pending_action FROM public.telegram_sessions WHERE chat_id = $1 LIMIT 1`,
      [String(chatId)]
    );
    if (!rows.length) return { history: [], pending_action: null };
    const parsedHistory = parseJsonColumn(rows[0].history, []);
    const parsedPending = parseJsonColumn(rows[0].pending_action, null);
    return {
      history: Array.isArray(parsedHistory) ? parsedHistory : [],
      pending_action: parsedPending && typeof parsedPending === "object" ? parsedPending : null,
    };
  } catch (e) {
    return { history: [], pending_action: null };
  }
}

async function saveTgSession(env, chatId, history, pendingAction) {
  try {
    const trimmed = (Array.isArray(history) ? history : []).slice(-8);
    await queryNeon(
      env,
      `INSERT INTO public.telegram_sessions (chat_id, history, pending_action, updated_at)
       VALUES ($1, $2::jsonb, $3::jsonb, now())
       ON CONFLICT (chat_id) DO UPDATE SET
         history = EXCLUDED.history,
         pending_action = EXCLUDED.pending_action,
         updated_at = now()`,
      [String(chatId), JSON.stringify(trimmed), pendingAction ? JSON.stringify(pendingAction) : null]
    );
  } catch (e) {}
}

function needsToolGrounding(text) {
  return /(\d+|xoá|xóa|delete|sửa|update|số dư|hạn mức|khả dụng|công nợ|nợ|cashback|hoàn tiền|nhập|chi|thu|chuyển|lãi|interest|yield|hũ|bank|card|thẻ|stk|tk|vpbank|vpb|vcb|vib|acb|shinhan|sh|mbb|msb|bidv|techcombank|tcb|hdbank|sacombank|today|hôm nay|qua|repay|trả nợ|sync|sheet|giao dịch|txn|viết tắt|nhớ|learn|alias|là )/i.test(text || "");
}

async function handleTelegramBalanceFastPath(env, text, startedAt = Date.now()) {
  if (isTelegramBalanceReconciliation(text)) {
    const claimedBalance = extractTelegramClaimedBalance(text);
    if (!claimedBalance || !/(^|\s)vib(\s|$)/i.test(text)) {
      return {
        handled: true,
        text: "🔎 Gửi số từ app để đối soát, ví dụ:\n`/trace VIB 224284848`\nMình sẽ tự so với Live DB, không sửa dữ liệu.",
      };
    }
    const [balanceRows, aggregateRows, recentRows] = await Promise.all([
      queryNeon(
        env,
        `SELECT MAX(available_balance) AS available_balance
         FROM public.v_account_available_balance
         WHERE LOWER(account_name) IN ('vib max', 'vib online 2in1', 'vib super card', 'vib travel elite')`,
      ),
      queryNeon(
        env,
        `SELECT
           COALESCE(SUM(CASE WHEN t.type='income'
             AND LOWER(COALESCE(t.notes,'')) LIKE '%thanh toán sao kê%'
             AND substr(t.occurred_at,1,10)>='2026-11-21' THEN t.amount ELSE 0 END),0) AS recent_payments,
           COALESCE(SUM(CASE WHEN COALESCE(t.not_calculate_balance,0)=1
             AND t.type='expense' THEN t.amount ELSE 0 END),0) AS excluded_installment_expenses
         FROM public.transactions t
         JOIN public.accounts a ON a.id=t.account_id
         WHERE t.status='posted'
           AND a.name IN ('Vib Max','VIB Online 2in1','VIB Super Card','VIB Travel Elite')`,
      ),
      queryNeon(
        env,
        `SELECT t.id,t.type,t.amount,substr(t.occurred_at,1,16) AS occurred_at,t.notes,a.name AS account_name
         FROM public.transactions t
         JOIN public.accounts a ON a.id=t.account_id
         WHERE t.status='posted'
           AND a.name IN ('Vib Max','VIB Online 2in1','VIB Super Card','VIB Travel Elite')
         ORDER BY t.occurred_at DESC,t.created_at DESC
         LIMIT 6`,
      ),
    ]);
    const dbBalance = Number(balanceRows[0]?.available_balance || 0);
    const gap = claimedBalance - dbBalance;
    const recentPayments = Number(aggregateRows[0]?.recent_payments || 0);
    return {
      handled: true,
      text: formatTelegramBalanceReconciliation({
        claimedBalance,
        dbBalance,
        gap,
        recentPayments,
        residualGap: gap - recentPayments,
        excludedInstallmentExpenses: Number(aggregateRows[0]?.excluded_installment_expenses || 0),
        latestTransactions: recentRows,
        elapsedMs: Date.now() - startedAt,
      }),
    };
  }
  const accounts = await queryNeon(
    env,
    "SELECT id, name, type FROM public.accounts WHERE is_active = 1 ORDER BY type, name",
  );
  const intent = resolveTelegramBalanceIntent(text, accounts);
  if (!intent) return null;
  if (intent.ambiguous) {
    return {
      handled: true,
      text: `💬 ${intent.reason}`,
    };
  }

  const names = intent.matchedAccounts.map((account) => account.name);
  const placeholders = names.map((_, index) => `$${index + 1}`);
  const rows = await queryNeon(
    env,
    `WITH ranked_cb AS (
       SELECT account_name, remaining_cb_cap,
              ROW_NUMBER() OVER (PARTITION BY account_name ORDER BY cycle_tag DESC) AS rn
       FROM public.v_card_cycle_cashback
       WHERE cycle_tag IS NOT NULL
     )
     SELECT v.account_name, v.type, v.own_balance, v.available_balance,
            CASE WHEN v.type = 'credit_card'
              THEN (COALESCE(v.effective_credit_limit, 0) - COALESCE(v.available_balance, 0))
              ELSE NULL
            END AS utilized_debt,
            CASE WHEN v.type = 'credit_card' THEN v.effective_credit_limit ELSE NULL END AS effective_credit_limit,
            cb.remaining_cb_cap
     FROM public.v_account_available_balance v
     LEFT JOIN ranked_cb cb ON cb.account_name = v.account_name AND cb.rn = 1
     WHERE v.is_active = 1
       AND LOWER(v.account_name) IN (${placeholders.map((placeholder) => `LOWER(${placeholder})`).join(", ")})
     ORDER BY v.type, v.account_name`,
    names,
  );
  if (!rows.length) {
    return {
      handled: true,
      text: "⚠️ Live DB không trả về số dư cho lựa chọn này. Bạn nhắn lại tên tài khoản/thẻ đầy đủ để mình kiểm tra.",
    };
  }
  return {
    handled: true,
    text: formatTelegramBalanceCards(rows, Date.now() - startedAt),
  };
}

function extractWriteReceipts(fnName, fnArgs, out) {
  if (!out || out.error) return [];
  if (fnName === "submit_finance_transaction" && out.id) {
    return [{
      action: "submit",
      id: out.id,
      type: out.type || fnArgs.type,
      amount: out.amount ?? fnArgs.amount,
      account: out.executed_account || fnArgs.account_name,
      category: out.category_name || fnArgs.category_name || null,
      notes: fnArgs.notes || out.notes || null,
      person: fnArgs.person_name || null,
      cycle: out.persisted_cycle_tag || null,
      updated_account: out.updated_account || null,
    }];
  }
  if (fnName === "submit_finance_transactions_batch" && Array.isArray(out.results)) {
    return out.results
      .map((r) => (r && r.transaction ? r.transaction : r))
      .filter((tx) => tx && tx.id && !tx.error)
      .map((tx) => ({
        action: "batch_submit",
        id: tx.id,
        type: tx.type,
        amount: tx.amount,
        account: tx.executed_account,
        cycle: tx.persisted_cycle_tag || null,
        updated_account: tx.updated_account || null,
      }));
  }
  if (fnName === "set_account_opening_balance" && out.id) {
    return [{
      action: "balance_adjustment",
      id: out.id,
      type: out.transaction?.type || null,
      amount: out.transaction?.amount || 0,
      account: out.transaction?.account_name || out.before?.account_name || null,
      category: out.transaction?.category_name || "Balance Adjustment",
      cycle: out.transaction?.persisted_cycle_tag || null,
      updated_account: out.updated_account || null,
    }];
  }
  if (fnName === "update_finance_transaction" && out.after?.id) {
    return [{
      action: "update",
      id: out.after.id,
      type: out.after.type,
      amount: out.after.amount,
      account: out.updated_account?.account_name || null,
      cycle: out.after.persisted_cycle_tag || null,
      updated_account: out.updated_account || null,
    }];
  }
  if (fnName === "delete_finance_transaction" && out.status === "deleted") {
    return [{
      action: "delete",
      id: fnArgs.txn_id || out.id || "deleted",
      type: out.deleted_backup?.type || null,
      amount: out.deleted_backup?.amount ?? null,
      account: out.deleted_backup?.account_name || null,
      updated_account: out.updated_account || null,
    }];
  }
  return [];
}

function formatCompactWriteSummary(receipts) {
  if (!receipts.length) return "";
  if (receipts.length > 1) {
    const lines = receipts.map((r) => `• *${fmtVnd(r.amount)}* (${r.account || "-"}) — \`${r.id}\``);
    return `✅ *Đã ghi ${receipts.length} giao dịch:*\n${lines.join("\n")}`;
  }
  const r = receipts[0];
  const actLabel = r.action === "update" ? "Đã cập nhật" : (r.action === "delete" ? "Đã xoá" : "Đã ghi");
  const catTxt = r.category ? ` (\`${r.category}\`)` : "";
  const noteTxt = r.notes ? ` (\`${r.notes}\`)` : "";
  const personTxt = r.person ? ` • 👤 *${r.person}*` : "";
  const lines = [
    `✅ *${actLabel}:* *${fmtVnd(r.amount)}* • ${r.type || ""}${catTxt}`,
    `🏦 *${r.account || "-"}*${noteTxt}${personTxt}`,
  ];
  const u = r.updated_account;
  if (u && u.available_balance != null) {
    if (u.type === "credit_card") {
      lines.push(`💳 Khả dụng: *${fmtVnd(u.available_balance)}* | Dư nợ: *${fmtVnd(u.utilized_debt)}*`);
    } else {
      const yld = u.yield_balance != null ? ` | Hũ: *${fmtVnd(u.yield_balance)}*` : "";
      lines.push(`💰 Riêng: *${fmtVnd(u.own_balance)}*${yld} | Tổng: *${fmtVnd(u.available_balance)}*`);
    }
  }
  lines.push(`🆔 \`${r.id}\``);
  return lines.join("\n");
}

function formatWriteReceiptsBlock(receipts) {
  if (!receipts.length) return "";
  const lines = receipts.map((r) => {
    const amt = r.amount != null ? `${Number(r.amount).toLocaleString("en-US")} ₫` : "";
    const meta = [r.action, r.type, amt, r.account, r.category ? `cat: ${r.category}` : null, r.cycle ? `cycle ${r.cycle}` : null].filter(Boolean).join(" • ");
    let line = `• \`${r.id}\`${meta ? ` (${meta})` : ""}`;
    if (r.updated_account && r.updated_account.available_balance != null) {
      const u = r.updated_account;
      const avail = Number(u.available_balance).toLocaleString("en-US");
      if (u.type === "credit_card") {
        const debt = u.utilized_debt != null ? ` | Dư nợ: ${Number(u.utilized_debt).toLocaleString("en-US")} ₫` : "";
        line += `\n  ↳ DB thực tế *${u.account_name}*: Khả dụng ${avail} ₫${debt}`;
      } else {
        const own = u.own_balance != null ? `Số dư riêng ${Number(u.own_balance).toLocaleString("en-US")} ₫` : "";
        const yld = u.yield_balance != null ? ` | Hũ ${Number(u.yield_balance).toLocaleString("en-US")} ₫` : "";
        line += `\n  ↳ DB thực tế *${u.account_name}*: ${own}${yld} | Tổng ${avail} ₫`;
      }
    }
    return line;
  });
  return `\n\n🧾 *Live DB Receipt (verified):*\n${lines.join("\n")}`;
}

const TELEGRAM_TOOL_NAMES = new Set([
  "get_finance_context",
  "get_finance_snapshot",
  "get_finance_transactions",
  "get_finance_accounts",
  "get_finance_people",
  "get_finance_cashback_rules",
  "get_finance_health",
  "submit_finance_transaction",
  "submit_finance_transactions_batch",
  "update_finance_transaction",
  "delete_finance_transaction",
  "sync_person_sheet",
  "save_learned_alias",
  "create_finance_account",
  "create_finance_person",
  "create_finance_shop",
]);

function compactToolOutputForTelegram(fnName, out) {
  if (!out || typeof out !== "object") return JSON.stringify(out);
  if (fnName === "get_finance_transactions" && Array.isArray(out.transactions)) {
    return JSON.stringify({
      total_count: out.total_count,
      transactions: out.transactions.slice(0, 6).map((t) => ({
        id: t.id,
        occurred_at: String(t.occurred_at || "").slice(0, 10),
        account_name: t.account_name,
        type: t.type,
        amount: t.amount,
        category_name: t.category_name,
        person_name: t.person_name,
        notes: t.notes,
      })),
    });
  }
  if (fnName === "get_finance_context") {
    return JSON.stringify({
      accounts: (out.accounts || []).map((a) => ({ name: a.account_name, type: a.type, available_balance: a.available_balance })),
      people: (out.people || []).map((p) => p.name),
      categories: (out.categories || []).map((c) => c.name),
    });
  }
  const raw = JSON.stringify(out);
  return raw.length > 3500 ? raw.slice(0, 3500) + "...(truncated)" : raw;
}

function extractRateLimitRemaining(headers) {
  if (!headers || typeof headers.get !== "function") return { remainTokens: null, limitTokens: null, remainReq: null };
  const remainTokens = headers.get("x-ratelimit-remaining-tokens") || headers.get("x-ratelimit-remaining-tokens-minute") || null;
  const limitTokens = headers.get("x-ratelimit-limit-tokens") || null;
  const remainReq = headers.get("x-ratelimit-remaining-requests") || null;
  return { remainTokens, limitTokens, remainReq };
}

function formatTelegramTelemetryFooter({ providerName, model, elapsedMs, usage, rateLimit }) {
  const sec = (Math.max(100, elapsedMs) / 1000).toFixed(1);
  const parts = [`⚡ ${providerName} (${model})`, `⏱️ ${sec}s`];
  if (usage && (usage.total_tokens > 0 || usage.prompt_tokens > 0)) {
    parts.push(`🪙 ${usage.total_tokens} tok (${usage.prompt_tokens}→${usage.completion_tokens})`);
  }
  if (rateLimit?.remainTokens != null) {
    const cap = rateLimit.limitTokens ? `/${rateLimit.limitTokens}` : "";
    parts.push(`🔋 Remain: ${rateLimit.remainTokens}${cap} tok`);
  } else if (rateLimit?.remainReq != null) {
    parts.push(`🔋 Remain req: ${rateLimit.remainReq}`);
  } else {
    parts.push(`🔋 Remain: N/A`);
  }
  return `_${parts.join(" • ")}_`;
}

function userTextMentionsDate(text = "") {
  const s = String(text || "").toLowerCase();
  return /\b\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b|\b20\d{2}-\d{1,2}-\d{1,2}\b|hôm\s*qua|hôm\s*kia|yesterday|ngày\s+\d{1,2}/i.test(s);
}

function buildAccountPickerKeyboard(candidates = [], prefix = "draft_acc:") {
  const rows = [];
  for (let i = 0; i < candidates.length; i += 2) {
    const row = [];
    for (const offset of [0, 1]) {
      const c = candidates[i + offset];
      if (!c) break;
      const icon = c.type === "credit_card" ? "💳" : "🏦";
      row.push({ text: `${icon} ${c.name}`.slice(0, 32), callback_data: `${prefix}${i + offset}` });
    }
    if (row.length) rows.push(row);
  }
  rows.push([{ text: "❌ Huỷ", callback_data: "draft_cancel" }]);
  return { inline_keyboard: rows };
}

function sanitizeTelegramTxnDraft(rawArgs = {}, { userText = "", hasImage = false, accounts = [], people = [], aliases = [] } = {}) {
  const draft = { ...rawArgs };
  const normText = foldVietnameseText(userText);

  // Guardrail 1: Never allow AI to hallucinate historical dates when user didn't mention a date
  if (!hasImage && !userTextMentionsDate(userText)) {
    delete draft.occurred_at;
  }

  // Guardrail 2: Never allow AI to attach person_name if not mentioned in user text (or alias)
  if (!hasImage && draft.person_name) {
    const wanted = foldVietnameseText(draft.person_name);
    const matchedPerson = people.find((p) =>
      foldVietnameseText(p.name) === wanted || foldVietnameseText(p.label || "") === wanted
    );
    const personTokens = matchedPerson
      ? [matchedPerson.name, matchedPerson.label].filter(Boolean).map((x) => foldVietnameseText(x))
      : [wanted];
    const aliasMatched = aliases.some((a) =>
      a.target_type === "person"
      && foldVietnameseText(a.target_name) === wanted
      && normText.includes(foldVietnameseText(a.alias))
    );
    const mentioned = aliasMatched || personTokens.some((tok) => tok && normText.includes(tok));
    if (!mentioned) {
      delete draft.person_name;
      if (draft.subtype === "lent") delete draft.subtype;
    }
  }

  // Guardrail 3: Detect ambiguous account or suspicious "Tiền mặt" fallback
  const chosenAcc = accounts.find((a) => foldVietnameseText(a.name) === foldVietnameseText(draft.account_name || ""));
  const mentionsCardOrBank = /\b(the|thẻ|card|max|vib|vcb|vpbank|vp|shinhan|sh|msb|acb|mbb|mb|tcb|tech|sacom|bidv|hdbank|ck|chuyen khoan|bank)\b/i.test(normText);
  const suspiciousCash = (!chosenAcc || chosenAcc.type === "cash") && mentionsCardOrBank;

  // Find candidate accounts matching keywords from user text
  const words = normText.split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !["vnd", "k", "tr", "tien", "mua", "the", "card", "shopee", "lazada", "tiki"].includes(w));
  const keywordMatches = accounts.filter((a) => {
    const fn = foldVietnameseText(a.name);
    return words.some((w) => fn.includes(w));
  });

  const exactInText = accounts.some((a) => normText.includes(foldVietnameseText(a.name)));
  const ambiguousMatches = !exactInText && keywordMatches.length > 1;
  const needsAccountChoice = !chosenAcc || suspiciousCash || ambiguousMatches;

  let candidates = [];
  if (needsAccountChoice) {
    candidates = (keywordMatches.length ? keywordMatches : accounts.filter((a) => a.type === "credit_card" || a.type === "bank")).slice(0, 8);
  }

  return { draft, chosenAcc, needsAccountChoice, suspiciousCash, candidates };
}

function buildDraftPreviewResult({ draft, needsAccountChoice, candidates, footer }) {
  const amt = fmtVnd(draft.amount || 0);
  const typeLabel = draft.type || "expense";
  const catLabel = draft.category_name || "Uncategorized";
  const dateLabel = draft.occurred_at ? String(draft.occurred_at).slice(0, 10) : "Hôm nay (VN)";
  const personLine = draft.person_name ? `\n• Người: *${draft.person_name}*` : "";
  const noteLine = draft.notes ? `\n• Ghi chú: ${draft.notes}` : "";

  if (needsAccountChoice && candidates.length > 0) {
    const text = [
      `❓ *Xác nhận tài khoản/thẻ cho giao dịch:*`,
      `• Số tiền: *${amt}* (${typeLabel})`,
      `• Category: *${catLabel}* • Ngày: *${dateLabel}*${personLine}${noteLine}`,
      ``,
      `👇 Chọn đúng thẻ/tài khoản bên dưới hoặc Huỷ:`,
      footer ? `\n${footer}` : "",
    ].filter(Boolean).join("\n");
    return {
      text,
      pendingAction: { type: "submit_draft", draft, candidates: candidates.map((c) => ({ name: c.name, type: c.type })) },
      replyMarkup: buildAccountPickerKeyboard(candidates, "draft_acc:"),
    };
  }

  const text = [
    `🧾 *Xác nhận ghi giao dịch (Draft):*`,
    `• Số tiền: *${amt}* (${typeLabel})`,
    `• Thẻ/TK: *${draft.account_name || "-"}*`,
    `• Category: *${catLabel}* • Ngày: *${dateLabel}*${personLine}${noteLine}`,
    footer ? `\n${footer}` : "",
  ].filter(Boolean).join("\n");
  return {
    text,
    pendingAction: { type: "submit_draft", draft, candidates: [] },
    replyMarkup: {
      inline_keyboard: [
        [
          { text: "✅ Ghi DB", callback_data: "draft_ok" },
          { text: "🔄 Chọn TK khác", callback_data: "draft_pick_acc" },
        ],
        [
          { text: "❌ Huỷ", callback_data: "draft_cancel" },
        ],
      ],
    },
  };
}

async function runTelegramAgentWithProvider(env, provider, baseMessages, tools, requireTool = false, { deadline = Date.now() + 22000, onStage = null, guardrailCtx = null } = {}) {
  const messages = baseMessages.map((m) => ({ ...m }));
  let usedTool = false;
  let pendingAction = null;
  let replyMarkup = null;
  const writeReceipts = [];
  const syncedSheetCache = new Map();
  const startedAt = Date.now();
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  let lastRateLimit = null;

  for (let round = 0; round < 5; round++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 1500) {
      throw new Error(`${provider.name} (${provider.model}): Hết thời gian xử lý (22s budget)`);
    }
    if (onStage) onStage(provider, round === 0 ? "Đang phân tích..." : `Đang tổng hợp (vòng ${round + 1})...`);
    const res = await fetch(provider.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${provider.key}`,
      },
      body: JSON.stringify({ model: provider.model, messages, tools, tool_choice: "auto" }),
      signal: AbortSignal.timeout(Math.min(11000, remainingMs)),
    });
    lastRateLimit = extractRateLimitRemaining(res.headers);
    if (!res.ok) throw new Error(`${provider.name} (${provider.model}) HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`);
    const rawBody = await res.text();
    let data;
    try {
      data = JSON.parse(rawBody);
    } catch (e) {
      throw new Error(`${provider.name} (${provider.model}) non-JSON: ${rawBody.slice(0, 120)}`);
    }
    if (data.usage) {
      usage.prompt_tokens += Number(data.usage.prompt_tokens || 0);
      usage.completion_tokens += Number(data.usage.completion_tokens || 0);
      usage.total_tokens += Number(data.usage.total_tokens || (Number(data.usage.prompt_tokens || 0) + Number(data.usage.completion_tokens || 0)));
    }
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error(`${provider.name}: Empty AI response`);
    messages.push(msg);

    const toolCalls = msg.tool_calls || [];
    if (!toolCalls.length) {
      if (requireTool && !usedTool && round === 0) {
        messages.push({
          role: "user",
          content: "CHÚ Ý: Bạn chưa gọi tool nào! Tuyệt đối không tự bịa số liệu hay xác nhận đã ghi giao dịch. Hãy gọi đúng tool (get_finance_context / get_finance_snapshot / submit_finance_transaction / delete_finance_transaction / sync_person_sheet) ngay bây giờ.",
        });
        continue;
      }
      if (requireTool && !usedTool) {
        throw new Error(`${provider.name} refused to call required tool`);
      }
      const replyText = (msg.content || "Đã xử lý xong.").replace(/\n*_?⚡\s+[^\n]+$/m, "").trim();
      const claimsMutation = /(đã ghi nhận|đã thêm|đã lưu|đã cập nhật|đã xoá|đã xóa|ghi nhận giao dịch|recorded|saved successfully)/i.test(replyText);
      if (claimsMutation && writeReceipts.length === 0) {
        throw new Error(`${provider.name} hallucinated write confirmation without calling a write tool`);
      }
      const finalBody = writeReceipts.length > 0
        ? formatCompactWriteSummary(writeReceipts)
        : replyText;
      if (writeReceipts.length > 0 && !replyMarkup && writeReceipts[0].id && writeReceipts[0].action !== "delete") {
        replyMarkup = {
          inline_keyboard: [[
            { text: "📋 Xem thêm logs", callback_data: `show_log:${writeReceipts[0].id}` },
            { text: "↩️ Hoàn tác", callback_data: `undo_ask:${writeReceipts[0].id}` },
          ]],
        };
      }
      const footer = formatTelegramTelemetryFooter({
        providerName: provider.name,
        model: provider.model,
        elapsedMs: Date.now() - startedAt,
        usage,
        rateLimit: lastRateLimit,
      });
      return {
        text: `${finalBody}\n\n${footer}`,
        pendingAction,
        replyMarkup,
      };
    }

    usedTool = true;
    for (const tc of toolCalls) {
      const fnName = tc.function?.name;
      if (onStage) onStage(provider, `Đang chạy \`${fnName}\`...`);
      let fnArgs = {};
      try {
        fnArgs = typeof tc.function?.arguments === "string" ? JSON.parse(tc.function.arguments || "{}") : (tc.function?.arguments || {});
      } catch (e) {}
      let out;
      try {
        if (fnName === "submit_finance_transaction" && guardrailCtx) {
          const sanitized = sanitizeTelegramTxnDraft(fnArgs, guardrailCtx);
          const footer = formatTelegramTelemetryFooter({
            providerName: provider.name,
            model: provider.model,
            elapsedMs: Date.now() - startedAt,
            usage,
            rateLimit: lastRateLimit,
          });
          return buildDraftPreviewResult({ ...sanitized, footer });
        }
        if (fnName === "sync_person_sheet") {
          const sKey = `${String(fnArgs.person_name || "").trim().toLowerCase()}|${String(fnArgs.cycle_tag || "").trim()}`;
          if (syncedSheetCache.has(sKey)) {
            out = syncedSheetCache.get(sKey);
          } else {
            out = await executeBridgeTool(env, fnName, fnArgs);
            syncedSheetCache.set(sKey, out);
          }
        } else {
          if (fnName === "update_finance_transaction" && guardrailCtx?.accounts?.length && !fnArgs.account_name && !fnArgs.account_id) {
            const normUser = foldVietnameseText(guardrailCtx.userText || "");
            const mentionedAcc = guardrailCtx.accounts.find((acc) => normUser.includes(foldVietnameseText(acc.name)));
            if (mentionedAcc) {
              fnArgs.account_name = mentionedAcc.name;
              if (fnArgs.shop_source && foldVietnameseText(mentionedAcc.name).includes(foldVietnameseText(fnArgs.shop_source))) {
                delete fnArgs.shop_source;
              }
              if (fnArgs.target_account_name && foldVietnameseText(fnArgs.target_account_name) === foldVietnameseText(mentionedAcc.name)) {
                delete fnArgs.target_account_name;
              }
            }
          }
          if (fnName === "get_finance_transactions") {
            fnArgs.limit = Math.min(Number(fnArgs.limit || 5), 6);
          }
          out = await executeBridgeTool(env, fnName, fnArgs);
        }
      } catch (err) {
        out = { error: err.message };
      }
      writeReceipts.push(...extractWriteReceipts(fnName, fnArgs, out));
      if (fnName === "update_finance_transaction" && out?.status === "confirmation_required" && (out.before?.id || out.after_preview?.id)) {
        const b = out.before || {};
        const a = out.after_preview || {};
        const txnId = a.id || b.id;
        const changes = [];
        if (b.account_name !== a.account_name) changes.push(`• TK/Thẻ: *${b.account_name || "-"}* → *${a.account_name || "-"}*`);
        if (Number(b.amount) !== Number(a.amount)) changes.push(`• Số tiền: *${fmtVnd(b.amount)}* → *${fmtVnd(a.amount)}*`);
        if (b.type !== a.type) changes.push(`• Loại: *${b.type}* → *${a.type}*`);
        if (b.category_name !== a.category_name) changes.push(`• Category: *${b.category_name || "-"}* → *${a.category_name || "-"}*`);
        if (b.person_name !== a.person_name) changes.push(`• Người: *${b.person_name || "-"}* → *${a.person_name || "-"}*`);
        if (b.notes !== a.notes) changes.push(`• Ghi chú: ${b.notes || "-"} → ${a.notes || "-"}`);
        if (!changes.length) changes.push(`• Cập nhật trường theo yêu cầu`);
        const footer = formatTelegramTelemetryFooter({
          providerName: provider.name,
          model: provider.model,
          elapsedMs: Date.now() - startedAt,
          usage,
          rateLimit: lastRateLimit,
        });
        return {
          text: `✏️ *Xác nhận cập nhật giao dịch:*\n• ID: \`${txnId}\`\n${changes.join("\n")}\n\n${footer}`,
          pendingAction: { type: "update_txn", args: { ...fnArgs, txn_id: txnId, confirm: true } },
          replyMarkup: {
            inline_keyboard: [[
              { text: "✅ Xác nhận cập nhật", callback_data: "upd_ok" },
              { text: "❌ Huỷ", callback_data: "upd_cancel" },
            ]],
          },
        };
      }
      if (fnName === "delete_finance_transaction" && out?.status === "confirmation_required" && out.backup?.id) {
        pendingAction = { type: "delete_txn", txn_id: out.backup.id, backup: out.backup };
        replyMarkup = {
          inline_keyboard: [[
            { text: "✅ Xác nhận xoá", callback_data: `del_ok:${out.backup.id}` },
            { text: "❌ Huỷ", callback_data: `del_cancel:${out.backup.id}` },
          ]],
        };
      }
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: compactToolOutputForTelegram(fnName, out),
      });
    }
    if (writeReceipts.length > 0) {
      if (!replyMarkup && writeReceipts[0].id && writeReceipts[0].action !== "delete") {
        replyMarkup = {
          inline_keyboard: [[
            { text: "📋 Xem thêm logs", callback_data: `show_log:${writeReceipts[0].id}` },
            { text: "↩️ Hoàn tác", callback_data: `undo_ask:${writeReceipts[0].id}` },
          ]],
        };
      }
      const footer = formatTelegramTelemetryFooter({
        providerName: provider.name,
        model: provider.model,
        elapsedMs: Date.now() - startedAt,
        usage,
        rateLimit: lastRateLimit,
      });
      return {
        text: `${formatCompactWriteSummary(writeReceipts)}\n\n${footer}`,
        pendingAction,
        replyMarkup,
      };
    }
  }
  return { text: `⚠️ Đã vượt quá số vòng gọi tool (${provider.name}).`, pendingAction, replyMarkup };
}

function compactJsonSchema(schema) {
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "description") {
      if (typeof v === "string" && v.length <= 45) out[k] = v;
      continue;
    }
    if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, compactJsonSchema(pv)]));
    } else if (k === "items" && v && typeof v === "object") {
      out.items = compactJsonSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function selectTelegramTools(text = "", hasImage = false) {
  const norm = String(text || "").toLowerCase();
  if (!hasImage && /(xoá|xóa|delete)/i.test(norm) && !/(tài khoản|tk|thẻ|card)/i.test(norm)) {
    const delSet = new Set(["get_finance_transactions", "delete_finance_transaction"]);
    return BRIDGE_TOOLS
      .filter((t) => delSet.has(t.name))
      .map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: String(t.description || "").slice(0, 95),
          parameters: compactJsonSchema(t.inputSchema),
        },
      }));
  }
  const selected = new Set([
    "get_finance_context",
    "get_finance_snapshot",
    "get_finance_transactions",
    "submit_finance_transaction",
    "update_finance_transaction",
    "delete_finance_transaction",
    "sync_person_sheet",
    "save_learned_alias",
  ]);
  if (hasImage || /\n/.test(text || "") || /(batch|nhiều|danh sách|hàng loạt)/i.test(norm)) {
    selected.add("submit_finance_transactions_batch");
  }
  if (/(tạo|thêm|mở|xoá|xóa)\s+(tài khoản|tk|thẻ|card|người|person|shop|category)/i.test(norm)) {
    selected.add("create_finance_account");
    selected.add("delete_finance_account");
    selected.add("create_finance_person");
    selected.add("create_finance_shop");
  }
  return BRIDGE_TOOLS
    .filter((t) => selected.has(t.name))
    .map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: String(t.description || "").slice(0, 95),
        parameters: compactJsonSchema(t.inputSchema),
      },
    }));
}

async function runTelegramAgent(env, { text, imageUrl, history = [], onStage = null }) {
  const deadline = Date.now() + 22000;
  const [providers, aliases, accounts, people, categories] = await Promise.all([
    buildTelegramProviderList(env, Boolean(imageUrl)),
    queryNeon(env, "SELECT alias, target_type, target_name FROM public.agent_aliases ORDER BY alias").catch(() => []),
    queryNeon(env, "SELECT name, type FROM public.accounts WHERE is_active = 1 ORDER BY type, name").catch(() => []),
    queryNeon(env, "SELECT name, label FROM public.people WHERE is_active = 1 ORDER BY name").catch(() => []),
    queryNeon(env, "SELECT name FROM public.categories ORDER BY name").catch(() => []),
  ]);
  if (!providers.length) {
    throw new Error("Chưa cấu hình AI key nào (GITHUB_TOKEN / OPENROUTER_API_KEY / DEEPSEEK_API_KEY / GROQ_API_KEY / MISTRAL_API_KEY / GEMINI_API_KEY / AI_API_KEY / NVIDIA_API_KEY).");
  }
  const aliasSection = aliases.length
    ? `\nTừ điển viết tắt:\n${aliases.map((a) => `• "${a.alias}" (${a.target_type}) -> "${a.target_name}"`).join("\n")}\n`
    : "";
  const bankNames = accounts.filter((a) => a.type !== "credit_card").map((a) => a.name).join(", ");
  const cardNames = accounts.filter((a) => a.type === "credit_card").map((a) => a.name).join(", ");
  const catNames = categories.map((c) => c.name).join(", ");
  const catalogSection = `\nDanh sách chuẩn (CHỈ dùng tên trong đây):\n• Bank/Ví: ${bankNames}\n• Thẻ: ${cardNames}\n• Category: ${catNames}\n`;

  const systemPrompt = `Trợ lý tài chính finance-manage-ag (Turso Live DB + Google Sheet).${catalogSection}${aliasSection}
Quy tắc:
1. Không bịa tên TK/người/ngày/số dư; mọi số liệu phải lấy từ tool. Nếu user không nêu ngày, để trống \`occurred_at\`. Nếu user không nêu tên người, để trống \`person_name\`.
2. Hỏi số dư/hạn mức/cashback/công nợ -> gọi get_finance_snapshot. Lịch sử -> get_finance_transactions.
3. Nhập giao dịch -> gọi submit_finance_transaction với tên TK/thẻ chuẩn từ danh sách trên và \`category_name\` hợp lệ (hệ thống sẽ tự hiện nút xác nhận cho user trước khi ghi DB).
4. Viết tắt mơ hồ -> gọi get_finance_context hỏi lại 2-4 lựa chọn; khi user dạy alias mới -> gọi save_learned_alias.
5. Xoá giao dịch -> gọi delete_finance_transaction(confirm=false) để hiện nút xác nhận.
6. Chỉ gọi sync_person_sheet tối đa 1 lần/(person, cycle).
7. Format Telegram: KHÔNG dùng Markdown table \`|---|\`, heading dài hoặc danh sách nguyên ledger. Chỉ giữ 3-7 dòng theo card. Mỗi số tiền phải format \`1.234.567 ₫\`. Với trace/reconcile: mở đầu bằng Kết luận, sau đó Gap Live DB, bằng chứng gần nhất, phần chưa khớp, và 1-2 câu yêu cầu evidence tiếp theo. Không tự thêm dòng ⚡.`;

  const userContent = [];
  if (text) userContent.push({ type: "text", text });
  if (imageUrl) userContent.push({ type: "image_url", image_url: { url: imageUrl } });

  const cleanHistory = (history || [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-4);

  const baseMessages = [
    { role: "system", content: systemPrompt },
    ...cleanHistory,
    { role: "user", content: userContent.length === 1 && text ? text : userContent },
  ];

  const tools = selectTelegramTools(text, Boolean(imageUrl));
  const guardrailCtx = { userText: text, hasImage: Boolean(imageUrl), accounts, people, aliases };

  const requireTool = Boolean(imageUrl) || needsToolGrounding(text);
  const errors = [];
  for (const provider of providers) {
    if (deadline - Date.now() < 2000) {
      errors.push(`• ${provider.name}: Bỏ qua do sắp chạm ngưỡng timeout 22s`);
      break;
    }
    try {
      return await runTelegramAgentWithProvider(env, provider, baseMessages, tools, requireTool, { deadline, onStage, guardrailCtx });
    } catch (err) {
      errors.push(`• ${provider.name}: ${err.message}`);
    }
  }
  throw new Error(`Tất cả ${providers.length} AI provider đều lỗi:\n${errors.join("\n")}`);
}

const MCP_RESOURCE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev/mcp";
const MCP_READ_RESOURCE_URL = `${MCP_RESOURCE_URL}/read`;
const MCP_WRITE_RESOURCE_URL = `${MCP_RESOURCE_URL}/write`;
const MCP_SIMULATE_RESOURCE_URL = `${MCP_RESOURCE_URL}/simulate`;

function base64UrlEncode(bytes) {
  const binary = typeof bytes === "string" ? bytes : String.fromCharCode(...new Uint8Array(bytes));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(text) {
  const base = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const padded = base + "=".repeat((4 - base.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function htmlEscape(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function oauthHmacSign(payload, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64UrlEncode(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
}

async function oauthSignCode(data, secret) {
  const payload = base64UrlEncode(JSON.stringify(data));
  return `${payload}.${await oauthHmacSign(payload, secret)}`;
}

async function oauthVerifySignedToken(token, secret) {
  const parts = String(token).split(".");
  if (parts.length !== 2) return null;
  const expected = await oauthHmacSign(parts[0], secret);
  if (parts[1] !== expected) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
    if (!data || typeof data !== "object" || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

async function oauthVerifyCode(code, secret) {
  const data = await oauthVerifySignedToken(code, secret);
  return data?.kind === "authorization_code" ? data : null;
}

async function oauthIssueTokens(clientId, secret) {
  const now = Date.now();
  return {
    access_token: await oauthSignCode({
      kind: "access_token",
      client_id: clientId || "",
      exp: now + 30 * 24 * 60 * 60 * 1000,
    }, secret),
    refresh_token: await oauthSignCode({
      kind: "refresh_token",
      client_id: clientId || "",
      exp: now + 180 * 24 * 60 * 60 * 1000,
    }, secret),
  };
}

async function isValidBridgeToken(token, secret) {
  if (!secret || !token) return false;
  if (token === secret) return true;
  const data = await oauthVerifySignedToken(token, secret);
  return data?.kind === "access_token";
}

async function pkceS256(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64UrlEncode(digest);
}

function jsonResponse(payload, status = 200, cors = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function handleOauthRoutes(request, env, url, cors) {
  const origin = url.origin;

  if (request.method === "GET" && (
    url.pathname === "/.well-known/oauth-protected-resource"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp/read"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp/write"
    || url.pathname === "/.well-known/oauth-protected-resource/mcp/simulate"
  )) {
    const resource = url.pathname.endsWith("/mcp/read")
      ? MCP_READ_RESOURCE_URL
      : url.pathname.endsWith("/mcp/write")
        ? MCP_WRITE_RESOURCE_URL
        : url.pathname.endsWith("/mcp/simulate")
          ? MCP_SIMULATE_RESOURCE_URL
          : MCP_RESOURCE_URL;
    return jsonResponse({
      resource,
      authorization_servers: [origin],
    }, 200, cors);
  }

  if (request.method === "GET" && (
    url.pathname === "/.well-known/oauth-authorization-server"
    || url.pathname === "/.well-known/openid-configuration"
  )) {
    return jsonResponse({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [],
    }, 200, cors);
  }

  if (request.method === "POST" && url.pathname === "/oauth/register") {
    let body;
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!redirectUris.length) {
      return jsonResponse({ error: "invalid_redirect_uri", error_description: "redirect_uris is required" }, 400, cors);
    }
    for (const redirectUri of redirectUris) {
      try {
        const parsed = new URL(String(redirectUri));
        if (!["https:", "http:"].includes(parsed.protocol) || parsed.protocol === "http:" && parsed.hostname !== "localhost") {
          return jsonResponse({ error: "invalid_redirect_uri" }, 400, cors);
        }
      } catch {
        return jsonResponse({ error: "invalid_redirect_uri" }, 400, cors);
      }
    }
    const clientId = base64UrlEncode(crypto.getRandomValues(new Uint8Array(18)));
    return jsonResponse({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }, 201, cors);
  }

  if (url.pathname === "/oauth/authorize") {
    const redirectUri = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state") || "";
    const clientId = url.searchParams.get("client_id") || "";
    const codeChallenge = url.searchParams.get("code_challenge") || "";
    const codeChallengeMethod = url.searchParams.get("code_challenge_method") || "";

    if (request.method === "GET") {
      if (!redirectUri || !clientId || codeChallengeMethod !== "S256" || !codeChallenge) {
        return jsonResponse({ error: "invalid_request", error_description: "Authorization request requires redirect_uri, client_id, and S256 code_challenge" }, 400, cors);
      }
      const form = `<!doctype html><html><head><meta charset="utf-8"><title>Authorize Finance MCP</title></head><body>
<h1>Authorize Finance MCP</h1>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="redirect_uri" value="${htmlEscape(redirectUri)}">
<input type="hidden" name="state" value="${htmlEscape(state)}">
<input type="hidden" name="client_id" value="${htmlEscape(clientId)}">
<input type="hidden" name="code_challenge" value="${htmlEscape(codeChallenge)}">
<input type="hidden" name="code_challenge_method" value="S256">
<label>BRIDGE_API_TOKEN<br><input type="password" name="bridge_api_token" autocomplete="current-password" required></label>
<p><button type="submit">Authorize</button></p>
</form></body></html>`;
      return new Response(form, { status: 200, headers: { ...cors, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }

    if (request.method === "POST") {
      let form;
      try {
        form = await request.formData();
      } catch {
        return jsonResponse({ error: "invalid_request" }, 400, cors);
      }
      const postedRedirectUri = String(form.get("redirect_uri") || "");
      const postedState = String(form.get("state") || "");
      const postedChallenge = String(form.get("code_challenge") || "");
      const postedToken = String(form.get("bridge_api_token") || "");
      if (!env.BRIDGE_API_TOKEN || postedToken !== env.BRIDGE_API_TOKEN) {
        return jsonResponse({ error: "access_denied", error_description: "Invalid BRIDGE_API_TOKEN" }, 403, cors);
      }
      if (!postedRedirectUri || !postedChallenge) {
        return jsonResponse({ error: "invalid_request" }, 400, cors);
      }
      try {
        const redirect = new URL(postedRedirectUri);
        if (!["https:", "http:"].includes(redirect.protocol) || redirect.protocol === "http:" && redirect.hostname !== "localhost") {
          return jsonResponse({ error: "invalid_redirect_uri" }, 400, cors);
        }
      } catch {
        return jsonResponse({ error: "invalid_redirect_uri" }, 400, cors);
      }
      const code = await oauthSignCode({
        kind: "authorization_code",
        redirect_uri: postedRedirectUri,
        challenge: postedChallenge,
        client_id: String(form.get("client_id") || ""),
        exp: Date.now() + 5 * 60 * 1000,
      }, env.BRIDGE_API_TOKEN);
      const redirect = new URL(postedRedirectUri);
      redirect.searchParams.set("code", code);
      if (postedState) redirect.searchParams.set("state", postedState);
      return new Response(null, { status: 302, headers: { ...cors, Location: redirect.toString(), "Cache-Control": "no-store" } });
    }
  }

  if (request.method === "POST" && url.pathname === "/oauth/token") {
    let body;
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const form = await request.formData();
      body = Object.fromEntries(form.entries());
    } else {
      try { body = await request.json(); } catch { body = {}; }
    }
    if (body.grant_type !== "authorization_code" && body.grant_type !== "refresh_token") {
      return jsonResponse({ error: "unsupported_grant_type" }, 400, cors);
    }
    if (!env.BRIDGE_API_TOKEN) {
      return jsonResponse({ error: "server_error" }, 500, cors);
    }
    let clientId = String(body.client_id || "");
    if (body.grant_type === "authorization_code") {
      const data = await oauthVerifyCode(body.code, env.BRIDGE_API_TOKEN);
      if (!data) return jsonResponse({ error: "invalid_grant" }, 400, cors);
      if (body.redirect_uri && body.redirect_uri !== data.redirect_uri) {
        return jsonResponse({ error: "invalid_grant" }, 400, cors);
      }
      if (body.client_id && data.client_id && body.client_id !== data.client_id) {
        return jsonResponse({ error: "invalid_grant" }, 400, cors);
      }
      if (!body.code_verifier || await pkceS256(body.code_verifier) !== data.challenge) {
        return jsonResponse({ error: "invalid_grant", error_description: "Invalid PKCE verifier" }, 400, cors);
      }
      clientId = data.client_id || clientId;
    } else {
      const data = await oauthVerifySignedToken(body.refresh_token, env.BRIDGE_API_TOKEN);
      if (!data || data.kind !== "refresh_token") {
        return jsonResponse({ error: "invalid_grant" }, 400, cors);
      }
      if (body.client_id && data.client_id && body.client_id !== data.client_id) {
        return jsonResponse({ error: "invalid_grant" }, 400, cors);
      }
      clientId = data.client_id || clientId;
    }
    const issued = await oauthIssueTokens(clientId, env.BRIDGE_API_TOKEN);
    return jsonResponse({
      ...issued,
      token_type: "Bearer",
      expires_in: 30 * 24 * 60 * 60,
      refresh_expires_in: 180 * 24 * 60 * 60,
      scope: "",
    }, 200, cors);
  }

  return null;
}

function mcpJsonResponse(payload, { status = 200, headers = {}, cors = {}, tools = BRIDGE_TOOLS } = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...cors,
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Finance-Bridge-Version": BRIDGE_VERSION,
      "X-Finance-Schema-Version": SCHEMA_VERSION,
      "X-Finance-Tool-Count": String(tools.length),
      "X-Finance-Registry-Fingerprint": registryFingerprint(tools),
    },
  });
}

const READ_FACADE_OPERATIONS = Object.freeze(BRIDGE_TOOLS.map((tool) => tool.name).filter((name) => (
  name === "ping"
  || name === "get_finance_health"
  || name === "get_finance_database_status"
  || name.startsWith("get_")
)));

const WRITE_FACADE_OPERATIONS = Object.freeze([
  "seal_account_reconciliation",
  "set_account_opening_balance",
  "update_finance_account",
  "update_finance_cashback_rule",
  "update_finance_person",
  "update_finance_deploy_config",
  "submit_finance_transaction",
  "submit_finance_transactions_batch",
  "update_finance_transaction",
  "delete_finance_transaction",
  "sync_person_sheet",
  "save_learned_alias",
  "create_finance_account",
  "create_finance_person",
  "create_finance_category",
  "create_finance_cashback_rule",
  "create_finance_shop",
  "delete_finance_account",
  "upsert_card_autopay_batch",
]);

const MCP_READ_TOOLS = [{
  name: "finance_read",
  description: "One consolidated read-only action for Finance OS. Pass operations=[{name, arguments}] to run several read tools in one Gemini permission/action. DB balance, debt and cashback values always come from Turso. This action cannot write or sync Sheet.",
  annotations: {
    title: "Finance read-only facade",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["operations"],
    properties: {
      operations: {
        type: "array",
        minItems: 1,
        maxItems: 12,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: {
            name: { type: "string", enum: READ_FACADE_OPERATIONS },
            arguments: { type: "object", default: {} },
          },
        },
      },
    },
  },
}];

const MCP_WRITE_TOOLS = [{
  name: "finance_write",
  description: "One guarded Finance OS mutation action. It runs exactly one supported operation. confirm=false is forced by default and returns a preview; confirm=true is required only after explicit user approval. Transaction writes must return Live DB UUID receipts.",
  annotations: {
    title: "Finance guarded mutation facade",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["operation"],
    properties: {
      operation: { type: "string", enum: WRITE_FACADE_OPERATIONS },
      arguments: { type: "object", default: {} },
      confirm: { type: "boolean", default: false, description: "false=preview only; true=execute after explicit approval" },
    },
  },
}];

const MCP_SIMULATE_TOOLS = [{
  name: "finance_simulate",
  description: "Read-only Gemini UI/MCP simulator. Returns deterministic fake receipts and never opens Turso, D1, GAS, or any write path. Use before enabling the production Write connector.",
  annotations: {
    title: "Finance simulator",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["scenario"],
    properties: {
      scenario: {
        type: "string",
        enum: ["health", "read_batch", "write_preview", "autopay_batch", "account_crud", "transaction_pair", "all"],
      },
      delay_ms: { type: "integer", minimum: 0, maximum: 1500, default: 0 },
    },
  },
}];

function mcpProfileForPath(pathname) {
  if (pathname === "/mcp/read") return { kind: "read", tools: MCP_READ_TOOLS, resource: MCP_READ_RESOURCE_URL };
  if (pathname === "/mcp/write") return { kind: "write", tools: MCP_WRITE_TOOLS, resource: MCP_WRITE_RESOURCE_URL };
  if (pathname === "/mcp/simulate") return { kind: "simulate", tools: MCP_SIMULATE_TOOLS, resource: MCP_SIMULATE_RESOURCE_URL };
  return { kind: "full", tools: BRIDGE_TOOLS, resource: MCP_RESOURCE_URL };
}

async function executeMcpFacadeTool(env, profile, toolName, args = {}) {
  if (profile.kind === "simulate" && toolName === "finance_simulate") {
    const scenario = String(args.scenario || "").trim();
    const allowedScenarios = new Set(["health", "read_batch", "write_preview", "autopay_batch", "account_crud", "transaction_pair", "all"]);
    if (!allowedScenarios.has(scenario)) {
      throw new BridgeError("VALIDATION_ERROR", `Unsupported simulator scenario: ${scenario || "<missing>"}`);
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
    const selected = scenario === "all"
      ? Object.fromEntries(Object.entries(scenarios).map(([name, value]) => [name, value]))
      : scenarios[scenario];
    return { simulated: true, scenario, delay_ms: delayMs, result: selected, warning: "No Live DB, Turso, D1, GAS, account or transaction was touched." };
  }
  if (profile.kind === "read" && toolName === "finance_read") {
    const operations = Array.isArray(args.operations) ? args.operations : [];
    if (!operations.length || operations.length > 12) {
      throw new BridgeError("VALIDATION_ERROR", "finance_read.operations must contain 1-12 operations");
    }
    const results = [];
    for (const operation of operations) {
      const name = String(operation?.name || "").trim();
      if (!READ_FACADE_OPERATIONS.includes(name)) {
        throw new BridgeError("VALIDATION_ERROR", `Read connector does not allow operation: ${name || "<missing>"}`);
      }
      const started = performance.now();
      results.push({
        name,
        result: await executeBridgeTool(env, name, operation?.arguments || {}),
        duration_ms: Math.round(performance.now() - started),
      });
    }
    return { status: "ok", read_only: true, operation_count: results.length, results };
  }
  if (profile.kind === "write" && toolName === "finance_write") {
    const operation = String(args.operation || "").trim();
    if (!WRITE_FACADE_OPERATIONS.includes(operation)) {
      throw new BridgeError("VALIDATION_ERROR", `Write connector does not allow operation: ${operation || "<missing>"}`);
    }
    const operationArgs = { ...(args.arguments && typeof args.arguments === "object" ? args.arguments : {}) };
    if (args.confirm === true) operationArgs.confirm = true;
    else operationArgs.confirm = false;
    return {
      operation,
      preview_only: operationArgs.confirm !== true,
      result: await executeBridgeTool(env, operation, operationArgs),
    };
  }
  if (profile.kind !== "full") {
    throw new BridgeError("UNKNOWN_TOOL", `Tool not available on ${profile.kind} connector: ${toolName}`);
  }
  return await executeBridgeTool(env, toolName, args);
}

async function handleMcpRequest(request, env, cors) {
  const profile = mcpProfileForPath(new URL(request.url).pathname);
  const token = new URL(request.url).searchParams.get("token")
    || request.headers.get("X-Bridge-Token")
    || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (env.BRIDGE_API_TOKEN && !await isValidBridgeToken(token, env.BRIDGE_API_TOKEN)) {
    return mcpJsonResponse({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized: invalid BRIDGE_API_TOKEN" }, id: null }, {
      status: 401,
      cors,
      tools: profile.tools,
      headers: {
        "WWW-Authenticate": `Bearer resource_metadata="${profile.resource.replace(MCP_RESOURCE_URL, `${MCP_RESOURCE_URL.replace("/mcp", "/.well-known/oauth-protected-resource/mcp")}`)}"`,
      },
    });
  }

  let rpc;
  try {
    rpc = await request.json();
  } catch {
    return mcpJsonResponse({
      jsonrpc: "2.0",
      error: { code: -32700, message: "Parse error" },
      id: null,
    }, { cors, tools: profile.tools });
  }
  const id = rpc.id ?? null;
  const method = rpc.method;
  const params = rpc.params || {};

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return new Response(null, {
      status: 202,
      headers: { ...cors, "Cache-Control": "no-store" },
    });
  }

  let result;
  if (method === "initialize") {
    result = {
      protocolVersion: MCP_CONTRACT.protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: `finance-manage-ag-${profile.kind}`, version: BRIDGE_VERSION },
      instructions: profile.kind === "simulate"
        ? "Use the single finance_simulate action only. Every response is fake and no database/GAS operation occurs."
        : profile.kind === "read"
        ? "Use the single finance_read action with operations[] for all read-only queries. Batch up to 12 reads in one permission action."
        : profile.kind === "write"
          ? "Use the single finance_write action. Omit confirm or set confirm=false for preview; execute only after explicit user approval."
          : "Stateless Streamable HTTP endpoint. Reconnect and refresh tools/list after a bridge_version or registry_fingerprint change.",
      _meta: {
        bridge_version: BRIDGE_VERSION,
        schema_version: SCHEMA_VERSION,
        connector: profile.kind,
        tool_count: profile.tools.length,
        registry_fingerprint: registryFingerprint(profile.tools),
      },
    };
  } else if (method === "ping") {
    result = {
      status: "ok",
      bridge_version: BRIDGE_VERSION,
      schema_version: SCHEMA_VERSION,
      connector: profile.kind,
      tool_count: profile.tools.length,
      registry_fingerprint: registryFingerprint(profile.tools),
      server_time: new Date().toISOString(),
      database_independent: true,
    };
  } else if (method === "tools/list") {
    result = {
      tools: profile.tools,
      _meta: {
        bridge_version: BRIDGE_VERSION,
        schema_version: SCHEMA_VERSION,
        connector: profile.kind,
        tool_count: profile.tools.length,
        registry_fingerprint: registryFingerprint(profile.tools),
      },
    };
  } else if (method === "tools/call") {
    const toolName = params.name;
    const args = params.arguments || {};
    let payload;
    try {
      payload = await executeMcpFacadeTool(env, profile, toolName, args);
    } catch (err) {
      const message = String(err?.message || err);
      const errorCode = err?.code || (message.match(/^([A-Z][A-Z0-9_]{2,}):/) || [])[1] || "TOOL_EXECUTION_ERROR";
      const rpcCode = errorCode === "UNKNOWN_TOOL" ? -32601 : errorCode === "VALIDATION_ERROR" ? -32602 : -32000;
      return mcpJsonResponse({
        jsonrpc: "2.0",
        error: {
          code: rpcCode,
          message,
          data: {
            error_code: errorCode,
            tool: toolName,
            bridge_version: BRIDGE_VERSION,
            registry_fingerprint: registryFingerprint(profile.tools),
            reconnect_required: errorCode === "UNKNOWN_TOOL",
            hint: errorCode === "UNKNOWN_TOOL"
              ? "Refresh the MCP connector so the client reloads tools/list; this server is stateless."
              : undefined,
          },
        },
        id,
      }, { cors, tools: profile.tools });
    }
    result = {
      content: [{ type: "text", text: JSON.stringify(payload) }],
    };
  } else {
    return mcpJsonResponse({
      jsonrpc: "2.0",
      error: { code: -32601, message: `Method not found: ${method}` },
      id,
    }, { cors, tools: profile.tools });
  }

  return mcpJsonResponse({ jsonrpc: "2.0", id, result }, { cors, tools: profile.tools });
}

function renderOpenApiSpec(origin) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Finance OS — Mistral & Agent Bridge API",
      version: "1.0.0",
      description: "Zero-VPS API for Mistral Agents to query live balances, transactions, cashback and debts, and submit transactions with automatic Yield-Pocket routing and Google Sheet sync.",
    },
    servers: [{ url: origin }],
    paths: {
      "/api/snapshot": {
        get: {
          operationId: "getFinanceSnapshot",
          summary: "Get live balances, credit card cashback caps, and person cycle debts",
          responses: { "200": { description: "Live JSON snapshot" } },
        },
      },
      "/api/transactions": {
        get: {
          operationId: "getFinanceTransactions",
          summary: "Read a compact filtered transaction history for reconciliation",
          parameters: [
            { name: "account_name", in: "query", schema: { type: "string" } },
            { name: "account_id", in: "query", schema: { type: "string" } },
            { name: "exact_match", in: "query", schema: { type: "boolean", default: false } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0, minimum: 0 } },
            { name: "order", in: "query", schema: { type: "string", enum: ["asc", "desc"], default: "desc" } },
            { name: "person_name", in: "query", schema: { type: "string" } },
            { name: "from_date", in: "query", schema: { type: "string", format: "date" } },
            { name: "to_date", in: "query", schema: { type: "string", format: "date" } },
            { name: "cycle_tag", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 20, minimum: 1, maximum: 50 } },
          ],
          responses: { "200": { description: "Compact live transaction history" } },
        },
      },
      "/api/submit-txn": {
        post: {
          operationId: "submitFinanceTransaction",
          summary: "Submit a transaction to Live DB (automatically routes Yield Pockets like Vpbank Premier to parent VPBank and syncs Google Sheets)",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["amount", "type", "account_name"],
                  properties: {
                    amount: { type: "number", description: "Positive amount in VND" },
                    type: { type: "string", enum: ["expense", "income", "transfer"] },
                    account_name: { type: "string", description: "Account, Card, or Yield Pocket name (e.g. Vpbank Premier, Shinhan Supreme)" },
                    person_name: { type: "string", description: "Person name for debt/repayment (e.g. Tuấn, Mom, Thái)" },
                    notes: { type: "string", description: "Transaction note" },
                    subtype: { type: "string", description: "lent or repayment" },
                    shop_source: { type: "string", description: "Shop or bank name" },
                    cashback_share_percent: { type: "number", default: 0 },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "Inserted transaction and Google Sheet sync status" } },
        },
      },
    },
  };
}

function renderMobileWebUI() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>Finance OS — iPad & Mobile Dashboard</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --text: #f8fafc; --muted: #94a3b8; --accent: #38bdf8; --ok: #4ade80; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); margin: 0; padding: 16px; }
    h1 { font-size: 20px; margin: 0 0 12px; display: flex; justify-content: space-between; align-items: center; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .kpi { background: var(--card); border-radius: 12px; padding: 14px; border: 1px solid #334155; }
    .kpi .label { color: var(--muted); font-size: 12px; }
    .kpi .val { font-size: 20px; font-weight: 700; color: var(--ok); margin-top: 4px; }
    .section { background: var(--card); border-radius: 12px; padding: 14px; margin-bottom: 16px; border: 1px solid #334155; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid #334155; }
    th { color: var(--muted); font-weight: 600; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    button { background: var(--accent); color: #0f172a; border: none; padding: 8px 14px; border-radius: 8px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <h1>⚡ Finance OS (Mac / iPad / iOS) <button onclick="loadAll()">🔄 Làm mới</button></h1>
  <div class="grid" id="kpis"></div>
  <div class="section"><h3>💳 Thẻ Tín Dụng & Hạn Mức Cashback</h3><table id="tbl-cards"></table></div>
  <div class="section"><h3>🤝 Công Nợ Cá Nhân Theo Kỳ</h3><table id="tbl-debts"></table></div>
  <div class="section"><h3>🏦 Số Dư Ngân Hàng & Sinh Lời</h3><table id="tbl-banks"></table></div>
  <script>
    const fmt = (n) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n || 0))) + ' đ';
    async function loadAll() {
      let token = localStorage.getItem('BRIDGE_API_TOKEN');
      if (!token) {
        token = prompt('Nhập mã PIN / BRIDGE_API_TOKEN (lưu 1 lần trên iPad):') || '';
        localStorage.setItem('BRIDGE_API_TOKEN', token);
      }
      const res = await fetch('/api/snapshot?token=' + encodeURIComponent(token));
      if (!res.ok) { localStorage.removeItem('BRIDGE_API_TOKEN'); alert('Sai token hoặc lỗi kết nối'); return; }
      const d = await res.json();
      const banks = d.balances.filter(b => ['bank','savings','ewallet'].includes(b.type));
      const totalLiquid = banks.reduce((s, r) => s + Number(r.available_balance || 0), 0);
      const totalDebt = d.debts.reduce((s, r) => s + Number(r.net_debt || 0), 0);
      document.getElementById('kpis').innerHTML =
        '<div class="kpi"><div class="label">Tổng Thanh Khoản (Bank + Sinh lời)</div><div class="val">' + fmt(totalLiquid) + '</div></div>' +
        '<div class="kpi"><div class="label">Tổng Nợ Cần Thu (People Debt)</div><div class="val">' + fmt(totalDebt) + '</div></div>';
      document.getElementById('tbl-cards').innerHTML =
        '<tr><th>Thẻ</th><th>Kỳ SK</th><th class="num">Đã chi</th><th class="num">Cap còn lại</th><th class="num">Lời ròng</th></tr>' +
        d.cashback.slice(0, 20).map(c => '<tr><td>' + c.account_name + '</td><td>' + c.cycle_tag + '</td><td class="num">' + fmt(c.spent_amount) + '</td><td class="num">' + (c.remaining_cb_cap !== null ? fmt(c.remaining_cb_cap) : '∞') + '</td><td class="num">' + fmt(c.net_vol_profit) + '</td></tr>').join('');
      document.getElementById('tbl-debts').innerHTML =
        '<tr><th>Người nợ</th><th>Kỳ</th><th class="num">Phải trả</th><th class="num">Đã trả</th><th class="num">Còn nợ</th></tr>' +
        d.debts.slice(0, 20).map(r => '<tr><td>' + r.person_name + '</td><td>' + r.debt_cycle_tag + '</td><td class="num">' + fmt(r.total_final_price) + '</td><td class="num">' + fmt(r.total_repaid) + '</td><td class="num"><b>' + fmt(r.net_debt) + '</b></td></tr>').join('');
      document.getElementById('tbl-banks').innerHTML =
        '<tr><th>Tài khoản</th><th>Loại</th><th class="num">Khả dụng</th></tr>' +
        banks.map(b => '<tr><td>' + b.account_name + '</td><td>' + b.type + '</td><td class="num"><b>' + fmt(b.available_balance) + '</b></td></tr>').join('');
    }
    loadAll();
  </script>
</body>
</html>`;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Bridge-Token, Mcp-Session-Id, Mcp-Protocol-Version",
      "Access-Control-Expose-Headers": "Mcp-Session-Id, X-Finance-Bridge-Version, X-Finance-Schema-Version, X-Finance-Tool-Count, X-Finance-Registry-Fingerprint",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    try {
      const oauthResponse = await handleOauthRoutes(request, env, url, cors);
      if (oauthResponse) return oauthResponse;

      // 0. Streamable HTTP MCP Endpoint (for Gemini, Claude & Mistral Custom Connectors)
      if (url.pathname === "/mcp" || url.pathname === "/mcp/read" || url.pathname === "/mcp/write" || url.pathname === "/mcp/simulate") {
        if (request.method === "POST") {
          return await handleMcpRequest(request, env, cors);
        }
        if (request.method === "DELETE") {
          return new Response(null, { status: 204, headers: cors });
        }
        if (request.method === "GET" && (request.headers.get("Accept") || "").includes("text/html")) {
          return new Response(`<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Finance Manage Ag Bridge</title></head>
<body style="font-family:system-ui;max-width:720px;margin:4rem auto;padding:0 1rem;line-height:1.55">
<h1>Finance Manage Ag Bridge đang hoạt động</h1>
<p>URL này là endpoint MCP Streamable HTTP, không phải trang web thao tác.</p>
<p>Connector phải cấu hình URL dưới dạng:</p>
<pre style="padding:1rem;background:#f3f4f6;overflow:auto">${MCP_RESOURCE_URL}</pre>
<p>Nếu connector yêu cầu xác thực, hệ thống sẽ tự mở OAuth hoặc yêu cầu nhập <code>BRIDGE_API_TOKEN</code>.</p>
<p>Phiên bản: <strong>${BRIDGE_VERSION}</strong> · Backend chính: <strong>Turso/libSQL</strong></p>
</body></html>`, {
            status: 200,
            headers: { ...cors, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
          });
        }
        return new Response(JSON.stringify({ error: "Method Not Allowed: use POST /mcp" }), {
          status: 405,
          headers: { ...cors, Allow: "POST, DELETE, OPTIONS", "Content-Type": "application/json" },
        });
      }

      // 1. Standalone Mobile / iPad Web UI
      if (url.pathname === "/ui") {
        return new Response(renderMobileWebUI(), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      // 2. OpenAPI 3.1 Schema for Mistral AI Studio / Le Chat Custom Tools
      if (url.pathname === "/openapi.json") {
        return new Response(JSON.stringify(renderOpenApiSpec(url.origin), null, 2), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 2b. Live AI Provider Models Discovery (checks which models work with your configured secrets)
      if (url.pathname === "/api/ai-models") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const out = {};
        if (env.OPENROUTER_API_KEY) {
          const r = await fetch("https://openrouter.ai/api/v1/models", { headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY.trim()}` } }).then((x) => x.json()).catch((e) => ({ error: e.message }));
          out.openrouter_free_with_tools = (r.data || []).filter((m) => m.id.endsWith(":free") && (m.supported_parameters || []).includes("tools")).map((m) => m.id);
        }
        if (env.GROQ_API_KEY) {
          const r = await fetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${env.GROQ_API_KEY.trim()}` } }).then((x) => x.json()).catch((e) => ({ error: e.message }));
          out.groq = (r.data || []).map((m) => m.id);
        }
        if (env.MISTRAL_API_KEY) {
          const r = await fetch("https://api.mistral.ai/v1/models", { headers: { Authorization: `Bearer ${env.MISTRAL_API_KEY.trim()}` } }).then((x) => x.json()).catch((e) => ({ error: e.message }));
          out.mistral = (r.data || []).map((m) => m.id);
        }
        if (env.GEMINI_API_KEY) {
          const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${env.GEMINI_API_KEY.trim()}`).then((x) => x.json()).catch((e) => ({ error: e.message }));
          out.gemini = (r.models || []).map((m) => m.name);
          if (r.error) out.gemini_error = r.error;
        }
        if (env.NVIDIA_API_KEY) {
          const r = await fetch("https://integrate.api.nvidia.com/v1/models", { headers: { Authorization: `Bearer ${env.NVIDIA_API_KEY.trim()}` } }).then((x) => x.json()).catch((e) => ({ error: e.message }));
          out.nvidia = (r.data || []).slice(0, 30).map((m) => m.id);
          if (r.error) out.nvidia_error = r.error;
        }
        return new Response(JSON.stringify(out, null, 2), { headers: { ...cors, "Content-Type": "application/json" } });
      }

      // 3a. Full Live Snapshot API matching neon_snapshot.json (for Obsidian & Cloudflare Pages)
      if (url.pathname === "/api/full-snapshot") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const slugify = (s) => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const [balances, people, recent_txns, cashback, debts, batches, autopay_cycles, services, subscriptions] = await Promise.all([
          queryNeon(env, `
            WITH child_pockets AS (
              SELECT parent_id, array_agg(name ORDER BY name) AS pocket_names
              FROM public.accounts WHERE is_active = true AND parent_id IS NOT NULL AND type IN ('bank', 'savings') GROUP BY parent_id
            ),
            payment_links AS (
              SELECT DISTINCT r.account_id AS card_id, r.related_account_id AS bank_id
              FROM public.account_relationships r
              WHERE r.relation_type = 'payment_bank'
              UNION
              SELECT DISTINCT bi.target_account_id AS card_id, bi.cleared_account_id AS bank_id
              FROM public.batch_items bi
              WHERE bi.cleared_account_id IS NOT NULL
            ),
            payment_bank_by_card AS (
              SELECT card_id, bank_id AS payment_bank_id
              FROM (
                SELECT card_id, bank_id,
                       ROW_NUMBER() OVER (PARTITION BY card_id ORDER BY CAST(bank_id AS TEXT)) AS rn
                FROM payment_links
              ) ranked
              WHERE rn = 1
            ),
            payment_banks AS (
              SELECT pb.card_id, b.id AS payment_bank_id, b.name AS payment_bank_name, b.image_url AS payment_bank_image_url
              FROM payment_bank_by_card pb
              JOIN public.accounts b ON b.id = pb.payment_bank_id
            ),
            cleared_cards AS (
              SELECT pl.bank_id, array_agg(DISTINCT a.name ORDER BY a.name) AS card_names
              FROM payment_links pl JOIN public.accounts a ON a.id = pl.card_id GROUP BY pl.bank_id
            ),
            batch_sources AS (
              SELECT DISTINCT source_account_id FROM public.batches WHERE source_account_id IS NOT NULL
            )
            SELECT v.account_id, v.account_name, v.type, v.is_active, v.family_root_name, v.is_family,
                   v.account_number, v.billing_day, v.payment_due_day, v.cashback_type,
                   v.own_credit_limit, v.effective_credit_limit, v.own_balance, v.available_balance,
                   (v.effective_credit_limit - v.available_balance) AS utilized_debt,
                   a.image_url, a.receiver_name, a.parent_id, p.name AS parent_account_name,
                   pb.payment_bank_id, pb.payment_bank_name, pb.payment_bank_image_url,
                   (a.parent_id IS NOT NULL AND v.type IN ('bank', 'savings')) AS is_yield_pocket,
                   COALESCE(cp.pocket_names, ARRAY[]::text[]) AS child_yield_pockets,
                   COALESCE(cc.card_names, ARRAY[]::text[]) AS linked_cards,
                   CASE
                     WHEN a.parent_id IS NOT NULL AND v.type IN ('bank', 'savings') THEN 'YIELD_POCKET'
                     WHEN bs.source_account_id IS NOT NULL THEN 'SOURCE_BATCH_BANK'
                     WHEN cc.bank_id IS NOT NULL THEN 'LINKED_BANK_WAIT_DEBIT'
                     WHEN v.type = 'credit_card' THEN 'CREDIT_CARD'
                     ELSE 'STANDARD_BANK'
                   END AS batch_routing_mode
            FROM public.v_account_available_balance v
            JOIN public.accounts a ON a.id = v.account_id
            LEFT JOIN public.accounts p ON p.id = a.parent_id
            LEFT JOIN payment_banks pb ON pb.card_id = v.account_id
            LEFT JOIN child_pockets cp ON cp.parent_id = v.account_id
            LEFT JOIN cleared_cards cc ON cc.bank_id = v.account_id
            LEFT JOIN batch_sources bs ON bs.source_account_id = v.account_id
            WHERE v.is_active = true ORDER BY v.type, v.account_name`),
          queryNeon(env, `
            SELECT p.id AS person_id, p.name AS person_name, p.label AS person_label,
                   p.image_url, p.sheet_url, p.is_favorite, p.repay_account_id,
                   a.name AS repay_account_name, a.account_number AS repay_account_number
            FROM public.people p LEFT JOIN public.accounts a ON a.id = p.repay_account_id
            WHERE p.is_active = true ORDER BY p.is_favorite DESC NULLS LAST, p.name ASC`),
          queryNeon(env, `
            WITH cb_entry AS (SELECT transaction_id, SUM(amount) AS total_back FROM public.cashback_entries GROUP BY transaction_id),
            cb_rule_best AS (SELECT account_id, category_id, MAX(rate) AS rate, MIN(CASE WHEN is_excluded THEN 1 ELSE 0 END) AS is_excluded FROM public.cashback_rules WHERE category_id IS NOT NULL GROUP BY account_id, category_id),
            enriched_cb AS (
              SELECT t.id, to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') AS ngay,
                     t.type, t.subtype, t.account_id, t.account_name, t.person_id, t.person_name,
                     t.category_name, t.shop_name, t.amount, t.final_price, t.computed_sum_back, t.notes,
                     tx.cashback_share_percent, tx.cashback_share_fixed, tx.status, tx.recon, tx.from_account_id,
                     COALESCE(tx.recon_status, 'unreconciled') AS recon_status,
                     tx.reconciled_at, tx.reconciled_by, tx.recon_checkpoint_id,
                     fa.name AS target_account_name, COALESCE(tx.not_calculate_balance, false) AS not_calculate_balance,
                     COALESCE(tx.is_sync_sheet, true) AS is_sync_sheet, s.image_url AS shop_image_url, c.image_url AS category_image_url,
                     CASE WHEN COALESCE(ce.total_back, 0) > 0 THEN ce.total_back
                          WHEN t.type = 'expense' AND a.type = 'credit_card' AND COALESCE(cr.is_excluded, 0) = 0 THEN ROUND(ABS(t.amount) * COALESCE(cr.rate, 0))
                          ELSE 0 END AS total_back,
                     t.persisted_cycle_tag, t.effective_debt_cycle AS debt_cycle_tag, a.image_url AS account_image_url
              FROM public.v_transactions_enriched t
              JOIN public.transactions tx ON tx.id = t.id
              LEFT JOIN cb_entry ce ON ce.transaction_id = t.id
              LEFT JOIN public.accounts a ON a.id = t.account_id
              LEFT JOIN public.accounts fa ON fa.id = tx.from_account_id
              LEFT JOIN public.shops s ON s.id = tx.shop_id
              LEFT JOIN public.categories c ON c.id = tx.category_id
              LEFT JOIN cb_rule_best cr ON cr.account_id = t.account_id AND cr.category_id = tx.category_id
              WHERE t.status = 'posted' ORDER BY t.occurred_at DESC LIMIT 800
            )
            SELECT *, (total_back - COALESCE(computed_sum_back, 0)) AS profit FROM enriched_cb`),
          queryNeon(env, `SELECT c.account_id, c.account_name, c.billing_day, c.cashback_type, c.cycle_tag, c.spent_amount, c.min_spend_required, c.is_min_spend_met, c.min_spend_needed, c.est_cashback, c.max_cashback_cap, c.remaining_cb_cap, c.shared_cashback, c.net_vol_profit, c.real_awarded, a.image_url FROM public.v_card_cycle_cashback c LEFT JOIN public.accounts a ON a.id = c.account_id WHERE c.cycle_tag IS NOT NULL ORDER BY c.cycle_tag DESC, c.spent_amount DESC LIMIT 200`),
          queryNeon(env, `SELECT d.person_id, d.person_name, d.person_label, d.debt_cycle_tag, d.total_original, d.total_cashback, d.total_final_price, d.total_repaid, d.net_debt, d.txn_count, d.sheet_url, p.image_url FROM public.v_person_cycle_debt d LEFT JOIN public.people p ON p.id = d.person_id ORDER BY d.debt_cycle_tag DESC, d.net_debt DESC`),
          queryNeon(env, `
            SELECT bi.id AS batch_item_id, b.id AS batch_id, b.name AS batch_name, b.month_year,
                   bi.phase_name, src.name AS source_account_name, bi.amount,
                   bi.status AS item_status, tgt.name AS target_card_name,
                   clr.name AS cleared_linked_bank_name, bi.note, bi.created_at
            FROM public.batch_items bi
            JOIN public.batches b ON b.id = bi.batch_id
            LEFT JOIN public.accounts src ON src.id = b.source_account_id
            LEFT JOIN public.accounts tgt ON tgt.id = bi.target_account_id
            LEFT JOIN public.accounts clr ON clr.id = bi.cleared_account_id
            ORDER BY bi.created_at DESC
            LIMIT 150
          `).catch(() => []),
          queryNeon(env, `
            SELECT c.id AS cycle_id, c.cycle_month, c.cluster_key, c.cluster_name,
                   c.source_bank_id, bank.name AS source_account_name,
                   c.payment_due_day, c.due_date, c.status, c.total_amount,
                   c.funded_confirmed_at, c.completed_at, c.last_notified_stage,
                   c.notes, c.created_at, c.updated_at,
                   i.id AS item_id, i.card_account_id, card.name AS card_account_name,
                   i.statement_amount, i.status AS item_status,
                   i.bank_out_txn_id, i.card_in_txn_id
            FROM public.card_autopay_cycles c
            LEFT JOIN public.card_autopay_items i ON i.cycle_id = c.id
            LEFT JOIN public.accounts bank ON bank.id = c.source_bank_id
            LEFT JOIN public.accounts card ON card.id = i.card_account_id
            ORDER BY c.due_date ASC, c.cycle_month ASC, i.created_at ASC
          `).catch(() => []),
          queryNeon(env, `SELECT s.id, s.name, s.code, s.price_per_cycle, s.total_slots, s.is_active, s.account_id, a.name AS account_name FROM public.services s LEFT JOIN public.accounts a ON a.id = s.account_id ORDER BY s.is_active DESC, s.name ASC`).catch(() => []),
          queryNeon(env, `SELECT sub.id, sub.service_id, srv.name AS service_name, srv.code AS service_code, srv.price_per_cycle AS service_price, srv.total_slots, sub.slot_number, sub.person_id, p.name AS person_name, p.label AS person_label, sub.account_id, a.name AS account_name, sub.is_active, sub.is_synced, substr(sub.next_due, 1, 10) AS next_due, substr(sub.prepaid_until, 1, 10) AS prepaid_until, sub.last_synced_at FROM public.subscriptions sub LEFT JOIN public.services srv ON srv.id = sub.service_id LEFT JOIN public.people p ON p.id = sub.person_id LEFT JOIN public.accounts a ON a.id = sub.account_id ORDER BY srv.name ASC, sub.slot_number ASC`).catch(() => []),
        ]);
        for (const b of balances) {
          const slug = slugify(b.account_name);
          b.wiki_path = b.is_yield_pocket ? `accounts/yield-pockets/${slug}` : (b.type === "credit_card" ? `accounts/cards/${slug}` : `accounts/banks/${slug}`);
          if (typeof b.child_yield_pockets === "string") {
            b.child_yield_pockets = b.child_yield_pockets ? b.child_yield_pockets.split(",").filter(Boolean) : [];
          }
          if (typeof b.linked_cards === "string") {
            b.linked_cards = b.linked_cards ? b.linked_cards.split(",").filter(Boolean) : [];
          }
          b.is_active = Boolean(b.is_active);
          b.is_family = Boolean(b.is_family);
          b.is_yield_pocket = Boolean(b.is_yield_pocket);
        }
        for (const p of people) {
          p.wiki_path = `people/${slugify(p.person_name)}`;
        }
        const reconciliationRows = await queryNeon(
          env,
          `SELECT id, account_id, cluster_key, checkpoint_at, anchor_txn_id,
                  verified_available_balance, verified_utilized_debt, verified_own_balance,
                  reconciled_by, is_locked, notes
           FROM public.reconciliation_checkpoints
           ORDER BY checkpoint_at DESC`
        ).catch(() => []);
        const latestReconciliationByAccount = new Map();
        const accountRootById = new Map(balances.map((balance) => [
          String(balance.account_id),
          balance.type === "credit_card"
            ? `credit-card:${balance.parent_id || balance.account_id}`
            : `account:${balance.account_id}`,
        ]));
        for (const checkpoint of reconciliationRows) {
          if (!latestReconciliationByAccount.has(checkpoint.cluster_key)) {
            latestReconciliationByAccount.set(checkpoint.cluster_key, checkpoint);
          }
        }
        for (const balance of balances) {
          balance.last_reconciliation = latestReconciliationByAccount.get(accountRootById.get(String(balance.account_id))) || null;
        }
        for (const s of services) {
          s.is_active = Boolean(s.is_active);
        }
        for (const sub of subscriptions) {
          sub.is_active = Boolean(sub.is_active);
          sub.is_synced = Boolean(sub.is_synced);
        }
        return new Response(JSON.stringify({ generated_at: new Date().toISOString(), balances, people, recent_txns, cashback, debts, batches, autopay_cycles, services, subscriptions }), {
          headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store, no-cache, must-revalidate" },
        });
      }

      // 3b. System Settings & Telegram Notify Endpoints (Obsidian 08-System-Settings & GitHub Actions Cron)
      if (url.pathname === "/api/settings" && (request.method === "GET" || request.method === "POST")) {
        const token = request.headers.get("X-Bridge-Token") || url.searchParams.get("token") || "";
        if (!env.BRIDGE_API_TOKEN || token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
        }
        if (request.method === "GET") {
          const settings = await SYSTEM_AUTO.getSystemSettings(env);
          return new Response(JSON.stringify({ status: "ok", settings }), {
            headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
          });
        }
        const body = await request.json();
        const saved = await SYSTEM_AUTO.saveSystemSettings(env, body.settings || body);
        return new Response(JSON.stringify({ status: "saved", settings: saved }), {
          headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }

      if (url.pathname === "/api/notify-telegram" && request.method === "POST") {
        const token = request.headers.get("X-Bridge-Token") || "";
        if (!env.BRIDGE_API_TOKEN || token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
        }
        const body = await request.json();
        const message = String(body.text || "").trim();
        if (!message) {
          return new Response(JSON.stringify({ error: "Missing text" }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
        }
        const rows = await queryPrimary(env, "SELECT chat_id FROM public.telegram_sessions ORDER BY updated_at DESC LIMIT 1").catch(() => []);
        const chatId = env.TELEGRAM_CHAT_ID || rows?.[0]?.chat_id;
        if (!chatId || !env.TELEGRAM_BOT_TOKEN) {
          return new Response(JSON.stringify({ status: "skipped", reason: "Telegram chat_id or bot token missing" }), {
            headers: { ...cors, "Content-Type": "application/json" },
          });
        }
        const msgId = await sendTgText(env, chatId, message);
        return new Response(JSON.stringify({ status: "sent", chat_id: chatId, message_id: msgId }), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 3b. Multi-Backend SQL & Backup Export Endpoints (Turso primary; D1/Postgres fallback)
      if ((url.pathname === "/api/sql" || url.pathname === "/api/d1-sql") && request.method === "POST") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const body = await request.json();
        const rows = await queryNeon(env, body.query || "", Array.isArray(body.params) ? body.params : []);
        return new Response(JSON.stringify({ backend: getDbBackend(env), rows }), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      if (url.pathname === "/api/export-backup") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const tables = ["accounts", "categories", "shops", "people", "transactions", "cashback_cycles", "cashback_rules", "services", "subscriptions", "agent_aliases", "deploy_configs"];
        const dump = { exported_at: new Date().toISOString(), backend: getDbBackend(env), tables: {} };
        for (const tbl of tables) {
          dump.tables[tbl] = await queryNeon(env, `SELECT * FROM public.${tbl}`).catch(() => []);
        }
        return new Response(JSON.stringify(dump, null, 2), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 3. Authenticated Live Snapshot API (for iPad Web UI, Mistral Agent & Obsidian Remote Fetch)
      if (url.pathname === "/api/snapshot") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const [balances, cashback, debts] = await Promise.all([
          queryNeon(env, "SELECT account_name, type, account_number, own_balance, available_balance, effective_credit_limit FROM public.v_account_available_balance WHERE is_active = true ORDER BY available_balance DESC"),
          queryNeon(env, "SELECT account_name, cycle_tag, spent_amount, min_spend_required, is_min_spend_met, remaining_cb_cap, net_vol_profit FROM public.v_card_cycle_cashback WHERE cycle_tag IS NOT NULL ORDER BY cycle_tag DESC, spent_amount DESC LIMIT 30"),
          queryNeon(env, "SELECT person_name, debt_cycle_tag, total_original, total_cashback, total_final_price, total_repaid, net_debt FROM public.v_person_cycle_debt WHERE net_debt <> 0 ORDER BY debt_cycle_tag DESC, net_debt DESC"),
        ]);
        return new Response(JSON.stringify({ balances, cashback, debts }), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 3c. Compact transaction history for reconciliation
      if (url.pathname === "/api/transactions" && request.method === "GET") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const payload = await getFinanceTransactions(env, {
          account_name: url.searchParams.get("account_name"),
          account_id: url.searchParams.get("account_id"),
          exact_match: url.searchParams.get("exact_match") === "true",
          offset: url.searchParams.get("offset"),
          order: url.searchParams.get("order"),
          person_name: url.searchParams.get("person_name"),
          from_date: url.searchParams.get("from_date"),
          to_date: url.searchParams.get("to_date"),
          cycle_tag: url.searchParams.get("cycle_tag"),
          limit: url.searchParams.get("limit"),
        });
        return new Response(JSON.stringify(payload), {
          headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }

      // 4. Direct JSON Transaction Submit Endpoint (for Mistral Agent Function Calling)
      if (url.pathname === "/api/submit-txn" && request.method === "POST") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const body = await request.json();
        const inserted = await submitParsedTxnToNeon(env, body);
        return new Response(JSON.stringify({ status: "ok", result: inserted }), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 4b. Structured Prompt Parser (for Obsidian Mac/iPad/Mobile -> Free AI Providers)
      if (url.pathname === "/api/parse-prompt" && request.method === "POST") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token") || (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const body = await request.json();
        const rawText = String(body.raw_text || "").trim();
        const target = String(body.target || "hermes").toLowerCase();
        if (!rawText) {
          return new Response(JSON.stringify({ error: "Missing raw_text" }), { status: 400, headers: cors });
        }

        let accounts = Array.isArray(body.accounts) ? body.accounts : null;
        let people = Array.isArray(body.people) ? body.people : null;
        let categories = Array.isArray(body.categories) ? body.categories : null;
        if (!accounts || !people || !categories) {
          const [aRows, pRows, cRows] = await Promise.all([
            accounts ? Promise.resolve([]) : queryNeon(env, "SELECT name FROM public.accounts WHERE is_active = true ORDER BY name"),
            people ? Promise.resolve([]) : queryNeon(env, "SELECT name FROM public.people ORDER BY name"),
            categories ? Promise.resolve([]) : queryNeon(env, "SELECT name FROM public.categories ORDER BY name"),
          ]);
          if (!accounts) accounts = aRows.map((r) => r.name);
          if (!people) people = pRows.map((r) => r.name);
          if (!categories) categories = cRows.map((r) => r.name);
        }

        const todayIso = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const targetGuide = target === "telegram"
          ? "Đích: Telegram Bot (ngắn gọn từng dòng lệnh rõ ràng để bot gọi tool trực tiếp)."
          : (target === "claude"
            ? "Đích: Claude Web/App (kết nối MCP Bridge `submit_finance_transaction` / `update_finance_transaction` / `sync_person_sheet`)."
            : "Đích: Agent Hermes / Claude Local tại `/Users/rei/Github/finance-manage-ag` (đọc `AGENTS.md` + skills `submit-txn`, `refund-flow`, `yield-interest`, dùng `scripts/neon_cli.py`).");

        const parserSys = `Bạn là bộ chuẩn hoá Prompt Tài Chính cho hệ thống finance-manage-ag.
Nhiệm vụ: Chuyển đoạn ghi chú thô, viết tắt, lộn xộn của người dùng thành **1 Prompt hoàn chỉnh, rõ ràng, không mơ hồ** để copy dán cho AI Agent thực thi chính xác 100%.
Hôm nay (UTC+7): ${todayIso}.
${targetGuide}

Danh sách thực thể thật trong DB (BẮT BUỘC map về đúng tên chuẩn nếu khớp):
- Accounts: ${accounts.join(", ")}
- People: ${people.join(", ")}
- Categories: ${categories.join(", ")}

Quy tắc chuẩn hoá:
1. Giải mã viết tắt: "c" = "chuyển", "pre"/"vp pre" = "Vpbank Premier", "vp"/"vpb" = "VPBank", "15tr" = "15,000,000", "1tr1" = "1,100,000", "today" = "${todayIso}", ngày dạng "3.11" = "2026-11-03" (suy năm từ ${todayIso.slice(0, 4)}).
2. Phân nhóm rõ ràng: (1) Refund / Cập nhật txn cũ nếu có UUID, (2) Tạo tài khoản mới nếu ghi rõ STK/clone, (3) Ghi nhận lãi sinh lời (income), (4) Rút hũ / Chuyển khoản nội bộ (Internal Transfer), (5) Chi tiêu / Quẹt hộ / Trả nợ thẻ.
3. Nhắc rõ ràng buộc: Mọi giao dịch PHẢI có category_id hợp lệ (không NULL), không tự nhẩm số dư, xong việc chạy sync-snapshot & sync-sheet cho người liên quan, và kiểm tra xác nhận nếu là thao tác nhạy cảm.
4. CHỈ xuất ra nội dung Prompt sẵn sàng copy-paste (không giải thích lan man bên ngoài).`;

        const providers = buildTelegramProviderList(env, false).slice(0, 3);
        let parsedPrompt = null;
        let usedProvider = null;
        const errors = [];
        for (const p of providers) {
          try {
            const res = await fetch(p.url, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "User-Agent": "finance-manage-ag-bridge",
                Authorization: `Bearer ${p.key}`,
              },
              body: JSON.stringify({
                model: p.model,
                messages: [
                  { role: "system", content: parserSys },
                  { role: "user", content: rawText },
                ],
              }),
              signal: AbortSignal.timeout(10000),
            });
            if (!res.ok) throw new Error(`${p.name} HTTP ${res.status}`);
            const data = await res.json();
            const content = data.choices?.[0]?.message?.content?.trim();
            if (!content) throw new Error("Empty response");
            parsedPrompt = content;
            usedProvider = `${p.name} (${p.model})`;
            break;
          } catch (err) {
            errors.push(`${p.name}: ${err.message}`);
          }
        }
        if (!parsedPrompt) {
          // Deterministic fallback so Obsidian Prompt Parser never fails even when free AI APIs rate-limit
          const normalized = rawText
            .replace(/\btoday\b/gi, todayIso)
            .replace(/\b(\d+)\s*tr\s*(\d+)\b/gi, (_, a, b) => (Number(a) * 1000000 + Number(b.padEnd(3, "0")) * 1000).toLocaleString("en-US"))
            .replace(/\b(\d+(?:[.,]\d+)?)\s*tr(?![a-zA-ZÀ-ỹ\u00C0-\u024F])/gi, (_, a) => Math.round(Number(a.replace(",", ".")) * 1000000).toLocaleString("en-US"))
            .replace(/(^|\s|-)c(?=\s+\d)/gi, "$1chuyển")
            .replace(/\bvpb?\s*pre\b|\bpre\b/gi, "Vpbank Premier")
            .replace(/\bvp\b|\bvpb\b/gi, "VPBank");
          const header = target === "telegram"
            ? `Thực hiện các giao dịch sau (hôm nay ${todayIso}):`
            : `Làm việc trong repo \`/Users/rei/Github/finance-manage-ag\` (hôm nay ${todayIso}).\nHãy đọc \`AGENTS.md\` và các skill \`submit-txn\`, \`refund-flow\`, \`yield-interest\`.\nLưu ý: Mọi giao dịch PHẢI có \`category_id\` hợp lệ (không NULL); xong việc chạy \`python3 scripts/neon_cli.py sync-snapshot\` và \`sync-sheet\` cho người liên quan.\n\nDanh sách yêu cầu đã chuẩn hoá sơ bộ:`;
          parsedPrompt = `${header}\n\n${normalized}`;
          usedProvider = `rule-fallback (AI busy: ${errors.join(", ")})`;
        }
        return new Response(JSON.stringify({ ok: true, parsed_prompt: parsedPrompt, provider: usedProvider }), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 5. Samsung Modes & Routines / Mobile Shortcut Webhook
      if (url.pathname === "/webhook/samsung" && request.method === "POST") {
        const token = url.searchParams.get("token") || request.headers.get("X-Bridge-Token");
        if (env.BRIDGE_API_TOKEN && token !== env.BRIDGE_API_TOKEN) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
        }
        const body = await request.json();
        const parsed = await parseWithMistral(env, {
          text: body.text || body.notification_text,
          imageBase64: body.image_base64,
          imageUrl: body.image_url,
        });
        const inserted = await submitParsedTxnToNeon(env, parsed);
        return new Response(JSON.stringify({ status: "ok", parsed, inserted }), {
          headers: { ...cors, "Content-Type": "application/json" },
        });
      }

      // 6. Telegram Bot Webhook
      if (url.pathname === "/webhook/telegram" && request.method === "POST") {
        const update = await request.json();

        // 6a. Inline Keyboard Callback (✅ Xác nhận xoá / ❌ Huỷ)
        if (update.callback_query) {
          const cq = update.callback_query;
          const chatId = cq.message?.chat?.id;
          const msgId = cq.message?.message_id;
          const data = String(cq.data || "");
          await tgApi(env, "answerCallbackQuery", { callback_query_id: cq.id });

          if (chatId && msgId && data.startsWith("show_log:")) {
            const work = (async () => {
              const txnId = data.slice("show_log:".length).trim();
              const rows = await queryNeon(
                env,
                `SELECT t.id, t.type, t.subtype, ROUND(t.amount)::bigint AS amount, t.notes,
                        to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS') AS occurred_at_vn,
                        t.persisted_cycle_tag, t.debt_cycle_tag, t.status, t.is_sync_sheet,
                        a.name AS account_name, c.name AS category_name, p.name AS person_name
                 FROM public.transactions t
                 LEFT JOIN public.accounts a ON a.id = t.account_id
                 LEFT JOIN public.categories c ON c.id = t.category_id
                 LEFT JOIN public.people p ON p.id = t.person_id
                 WHERE t.id = $1::uuid LIMIT 1`,
                [txnId]
              ).catch(() => []);
              if (!rows.length) {
                await editTgText(env, chatId, msgId, `⚠️ Không tìm thấy log cho \`${txnId}\` (có thể đã bị xoá).`);
                return;
              }
              const row = rows[0];
              const acct = await getAccountCardSummary(env, row.account_name);
              const fullLog = JSON.stringify({ transaction: row, account_snapshot: acct }, null, 2);
              const prevText = cq.message?.text || "";
              const cleanPrev = prevText.replace(/\n*📋 \*Full Live DB Log:\*[\s\S]*$/m, "").trim();
              await editTgText(env, chatId, msgId, `${cleanPrev}\n\n📋 *Full Live DB Log:*\n\`\`\`json\n${fullLog.slice(0, 2500)}\n\`\`\``);
            })();
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
            else await work;
          } else if (chatId && msgId && (data.startsWith("sal_") || data.startsWith("svc_pay_"))) {
            const work = SYSTEM_AUTO.handleSystemCallback(env, { chatId, msgId, data, loadTgSession, saveTgSession });
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
            else await work;
          } else if (chatId && msgId && data.startsWith("autopay_")) {
            const work = AUTOPAY_CYCLE.handleAutopayCallback(env, { chatId, msgId, data, loadTgSession, saveTgSession });
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
            else await work;
          } else if (chatId && msgId && (data === "draft_ok" || data === "draft_cancel" || data === "draft_pick_acc" || data.startsWith("draft_acc:"))) {
            const work = (async () => {
              const session = await loadTgSession(env, chatId);
              const pending = session.pending_action;
              if (!pending || pending.type !== "submit_draft" || !pending.draft) {
                await editTgText(env, chatId, msgId, "⚠️ Phiên nháp đã hết hạn hoặc đã được xử lý.");
                return;
              }
              if (data === "draft_cancel") {
                await saveTgSession(env, chatId, [...session.history, { role: "assistant", content: "❎ Đã huỷ giao dịch nháp." }], null);
                await editTgText(env, chatId, msgId, "❎ Đã huỷ giao dịch nháp. DB không thay đổi.");
                return;
              }
              if (data === "draft_pick_acc") {
                const accts = await queryNeon(env, "SELECT name, type FROM public.accounts WHERE is_active = 1 ORDER BY type, name LIMIT 16").catch(() => []);
                if (!accts.length) {
                  await editTgText(env, chatId, msgId, "⚠️ Không tải được danh sách tài khoản.");
                  return;
                }
                const nextPending = { ...pending, candidates: accts.map((a) => ({ name: a.name, type: a.type })) };
                await saveTgSession(env, chatId, session.history, nextPending);
                const pickPreview = buildDraftPreviewResult({
                  draft: pending.draft,
                  needsAccountChoice: true,
                  candidates: nextPending.candidates,
                  footer: "_⚡ Fast-Path (0 token)_",
                });
                await editTgText(env, chatId, msgId, pickPreview.text, pickPreview.replyMarkup);
                return;
              }
              if (data.startsWith("draft_acc:")) {
                const idx = Number(data.slice("draft_acc:".length));
                const chosen = Array.isArray(pending.candidates) ? pending.candidates[idx] : null;
                if (!chosen) {
                  await editTgText(env, chatId, msgId, "⚠️ Lựa chọn tài khoản không hợp lệ.");
                  return;
                }
                const updatedDraft = { ...pending.draft, account_name: chosen.name };
                const preview = buildDraftPreviewResult({
                  draft: updatedDraft,
                  needsAccountChoice: false,
                  candidates: [],
                  footer: "_⚡ Fast-Path (0 token)_",
                });
                await saveTgSession(env, chatId, session.history, preview.pendingAction);
                await editTgText(env, chatId, msgId, preview.text, preview.replyMarkup);
                return;
              }
              if (data === "draft_ok") {
                await editTgText(env, chatId, msgId, "⏳ Đang lưu giao dịch vào Live DB...");
                try {
                  const out = await executeBridgeTool(env, "submit_finance_transaction", {
                    ...pending.draft,
                    confirm: true,
                    idempotency_key: pending.draft.idempotency_key || `telegram-draft:${pending.id || crypto.randomUUID()}`,
                  });
                  const receipts = extractWriteReceipts("submit_finance_transaction", pending.draft, out);
                  const replyText = receipts.length
                    ? `${formatCompactWriteSummary(receipts)}\n\n_⚡ Fast-Path (0 token • Đã xác nhận)_`
                    : `✅ Đã ghi giao dịch:\n\`\`\`json\n${JSON.stringify(out).slice(0, 1200)}\n\`\`\``;
                  const markup = receipts[0]?.id ? {
                    inline_keyboard: [[
                      { text: "📋 Xem thêm logs", callback_data: `show_log:${receipts[0].id}` },
                      { text: "↩️ Hoàn tác", callback_data: `undo_ask:${receipts[0].id}` },
                    ]],
                  } : null;
                  await saveTgSession(env, chatId, [...session.history, { role: "assistant", content: replyText }], null);
                  await editTgText(env, chatId, msgId, replyText, markup);
                } catch (err) {
                  await editTgText(env, chatId, msgId, `⚠️ Lỗi khi ghi DB: ${err.message}`);
                }
              }
            })();
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
            else await work;
          } else if (chatId && msgId && (data === "upd_ok" || data === "upd_cancel")) {
            const work = (async () => {
              const session = await loadTgSession(env, chatId);
              const pending = session.pending_action;
              if (!pending || pending.type !== "update_txn" || !pending.args) {
                await editTgText(env, chatId, msgId, "⚠️ Phiên cập nhật đã hết hạn hoặc đã được xử lý.");
                return;
              }
              if (data === "upd_cancel") {
                await saveTgSession(env, chatId, [...session.history, { role: "assistant", content: "❎ Đã huỷ thao tác cập nhật." }], null);
                await editTgText(env, chatId, msgId, "❎ Đã huỷ thao tác cập nhật. DB không thay đổi.");
                return;
              }
              await editTgText(env, chatId, msgId, "⏳ Đang cập nhật giao dịch trên Live DB...");
              try {
                const out = await executeBridgeTool(env, "update_finance_transaction", { ...pending.args, confirm: true });
                const receipts = extractWriteReceipts("update_finance_transaction", pending.args, out);
                const replyText = receipts.length
                  ? `${formatCompactWriteSummary(receipts)}\n\n_⚡ Fast-Path (0 token • Đã xác nhận)_`
                  : `✅ Đã cập nhật:\n\`\`\`json\n${JSON.stringify(out).slice(0, 1200)}\n\`\`\``;
                const markup = receipts[0]?.id ? {
                  inline_keyboard: [[
                    { text: "📋 Xem thêm logs", callback_data: `show_log:${receipts[0].id}` },
                    { text: "↩️ Hoàn tác", callback_data: `undo_ask:${receipts[0].id}` },
                  ]],
                } : null;
                await saveTgSession(env, chatId, [...session.history, { role: "assistant", content: replyText }], null);
                await editTgText(env, chatId, msgId, replyText, markup);
              } catch (err) {
                await editTgText(env, chatId, msgId, `⚠️ Lỗi khi cập nhật DB: ${err.message}`);
              }
            })();
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
            else await work;
          } else if (chatId && msgId && data.startsWith("undo_ask:")) {
            const work = (async () => {
              const txnId = data.slice("undo_ask:".length).trim();
              const res = await deleteTxnFromNeon(env, txnId, false).catch(() => null);
              if (!res || res.status === "not_found") {
                await sendTgText(env, chatId, `⚠️ Không tìm thấy giao dịch \`${txnId}\` để hoàn tác.`);
                return;
              }
              const b = res.backup || {};
              const confirmText = [
                `↩️ *Xác nhận hoàn tác (xoá) giao dịch vừa nhập?*`,
                `• ID: \`${b.id}\``,
                `• Số tiền: *${fmtVnd(b.amount)}* (${b.type || ""})`,
                `• Thẻ/TK: *${b.account_name || "-"}* • Ghi chú: ${b.notes || "-"}`,
              ].join("\n");
              await sendTgText(env, chatId, confirmText, {
                inline_keyboard: [[
                  { text: "✅ Xác nhận xoá", callback_data: `del_ok:${b.id}` },
                  { text: "❌ Huỷ", callback_data: `del_cancel:${b.id}` },
                ]],
              });
            })();
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
            else await work;
          } else if (chatId && msgId && (data.startsWith("del_ok:") || data.startsWith("del_cancel:"))) {
            const work = (async () => {
              const session = await loadTgSession(env, chatId);
              if (data.startsWith("del_cancel:")) {
                await saveTgSession(env, chatId, [...session.history, { role: "assistant", content: "❎ Đã huỷ thao tác xoá giao dịch." }], null);
                await editTgText(env, chatId, msgId, "❎ Đã huỷ thao tác xoá giao dịch.");
                return;
              }
              const txnId = data.slice("del_ok:".length).trim();
              await editTgText(env, chatId, msgId, "⏳ Đang xoá giao dịch trên Live DB và đồng bộ Google Sheet...");
              let replyText;
              try {
                const delRes = await deleteTxnFromNeon(env, txnId, true);
                replyText = formatDeleteResultMessage(delRes);
              } catch (err) {
                replyText = `⚠️ Lỗi khi xoá giao dịch: ${err.message}`;
              }
              await saveTgSession(env, chatId, [...session.history, { role: "assistant", content: replyText }], null);
              await editTgText(env, chatId, msgId, replyText);
            })();
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
            else await work;
          }
          return new Response("OK");
        }

        const msg = update.message;
        if (!msg) return new Response("OK");
        const chatId = msg.chat.id;
        const text = (msg.text || msg.caption || "").trim();

        if (text === "/reset" || text === "/clear") {
          await saveTgSession(env, chatId, [], null);
          await sendTgText(env, chatId, "🧹 Đã làm mới ngữ cảnh hội thoại.");
          return new Response("OK");
        }

        if (text === "/help" || text === "/start") {
          await sendTgText(env, chatId, [
            "🤖 *Finance OS Bot — Lệnh nhanh (0 tốn token AI):*",
            "• `/balance [tên]` hoặc `/sodu [tên]` — Xem số dư Bank & Thẻ",
            "• `/trace VIB 224284848` — Đối soát app với Live DB, không sửa dữ liệu",
            "• `/debts [tên]` hoặc `/no [tên]` — Xem công nợ chưa tất toán",
            "• `/today` hoặc `/recent` — 5 giao dịch gần nhất",
            "• `/autopay [YYYY-MM]` — Lịch thanh toán & số dư các cụm thẻ",
            "• `/batch [tên thẻ/cụm]` — Mở batch Auto-Pay gần nhất, không gọi AI",
            "• `/undo` — Hoàn tác (xoá) giao dịch gần nhất",
            "• `/reset` — Xoá ngữ cảnh chat",
            "",
            "💬 Hoặc nhắn tự nhiên / gửi ảnh bill để nhập giao dịch!",
          ].join("\n"));
          return new Response("OK");
        }

        const naturalRecent = /^(?:cho\s+(?:tui|tôi|mình)\s+)?(?:xem\s+)?(?:các\s+)?(?:txn|giao\s*d[iị]ch)\s+(?:vừa\s+(?:submit|nhập|tạo|lưu|ghi)|gần\s+(?:nhất|đây)|mới\s+nhất)\s*[?!.]*$/i.test(text);
        const slashMatch = naturalRecent
          ? ["/today", "today", ""]
          : text.match(/^\/(balance|sodu|trace|debts|no|today|recent|undo|autopay|batch)(?:\s+(.+))?$/i);
        if (slashMatch) {
          const cmd = slashMatch[1].toLowerCase();
          const arg = (slashMatch[2] || "").trim();
          const fastWork = (async () => {
            const t0 = Date.now();
            try {
              if (cmd === "autopay") {
                const cycleMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : undefined;
                const overview = await AUTOPAY_CYCLE.formatAutopayOverviewCard(env, cycleMonth);
                await sendTgText(env, chatId, `${overview.text}\n\n_⚡ Fast-Path (0 token • ${Date.now() - t0}ms)_`, overview.replyMarkup);
                return;
              }
              if (cmd === "batch") {
                const cycleMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : null;
                const clusterFilter = cycleMonth ? "" : arg;
                const overview = await AUTOPAY_CYCLE.formatAutopayOverviewCard(env, cycleMonth, {
                  clusterFilter,
                  fromDueDate: getVnDateParts().isoDate,
                });
                await sendTgText(
                  env,
                  chatId,
                  `${overview.text}\n\n_⚡ Auto-Pay Batch Fast-Path (0 token • ${Date.now() - t0}ms)_`,
                  overview.replyMarkup,
                );
                return;
              }
              if (cmd === "balance" || cmd === "sodu" || cmd === "trace") {
                const query = cmd === "trace" ? `trace ${arg}` : (arg ? `số dư ${arg}` : "số dư");
                const balanceReply = await handleTelegramBalanceFastPath(
                  env,
                  query,
                  t0,
                );
                await sendTgText(
                  env,
                  chatId,
                  balanceReply?.text || "💬 Bạn muốn xem tài khoản hoặc thẻ nào?",
                  balanceReply?.replyMarkup || null,
                );
                return;
              }
              if (cmd === "debts" || cmd === "no") {
                const rows = await queryNeon(
                  env,
                  `SELECT person_name, debt_cycle_tag, total_original, total_cashback, total_final_price, total_repaid, net_debt
                   FROM public.v_person_cycle_debt
                   WHERE ABS(net_debt) > 1 AND ($1 = '' OR LOWER(person_name) LIKE '%' || LOWER($1) || '%')
                   ORDER BY debt_cycle_tag DESC, net_debt DESC LIMIT 12`,
                  [arg],
                );
                if (!rows.length) {
                  await sendTgText(env, chatId, `✅ Không có công nợ nào đang mở${arg ? ` cho \`${arg}\`` : ""}.`);
                  return;
                }
                const lines = rows.map((r) => `🧾 *${r.person_name} (${r.debt_cycle_tag})*\n• Gốc: ${fmtVnd(r.total_original)} | CB: ${fmtVnd(r.total_cashback)} | Final: ${fmtVnd(r.total_final_price)}\n• Đã trả: ${fmtVnd(r.total_repaid)} | *Còn lại: ${fmtVnd(r.net_debt)}*`);
                await sendTgText(env, chatId, `${lines.join("\n\n")}\n\n_⚡ Fast-Path (0 token • ${Date.now() - t0}ms)_`);
                return;
              }
              if (cmd === "today" || cmd === "recent") {
                const rows = await queryNeon(
                  env,
                  `SELECT t.id, t.type, t.amount, t.notes, substr(t.occurred_at, 1, 10) AS dt, a.name AS account_name
                   FROM public.transactions t
                   LEFT JOIN public.accounts a ON a.id = t.account_id
                   WHERE t.status = 'posted'
                   ORDER BY t.created_at DESC LIMIT 5`,
                );
                const lines = rows.map((r) => `• \`${r.dt}\` *${r.account_name || "-"}*: *${fmtVnd(r.amount)}* (${r.type}) — ${r.notes || "-"}\n  \`${r.id}\``);
                await sendTgText(env, chatId, `🕒 *5 giao dịch gần nhất:*\n${lines.join("\n")}\n\n_⚡ Fast-Path (0 token • ${Date.now() - t0}ms)_`);
                return;
              }
              if (cmd === "undo") {
                const rows = await queryNeon(
                  env,
                  `SELECT t.id, t.type, t.amount, t.notes, a.name AS account_name
                   FROM public.transactions t
                   LEFT JOIN public.accounts a ON a.id = t.account_id
                   WHERE t.status = 'posted'
                   ORDER BY t.created_at DESC LIMIT 1`,
                );
                if (!rows.length) {
                  await sendTgText(env, chatId, "⚠️ Không có giao dịch nào để hoàn tác.");
                  return;
                }
                const r = rows[0];
                await sendTgText(env, chatId, `↩️ *Hoàn tác giao dịch gần nhất?*\n• ID: \`${r.id}\`\n• TK: *${r.account_name || "-"}* • *${fmtVnd(r.amount)}* (${r.type})\n• Ghi chú: ${r.notes || "-"}`, {
                  inline_keyboard: [[
                    { text: "✅ Xác nhận xoá", callback_data: `del_ok:${r.id}` },
                    { text: "❌ Huỷ", callback_data: `del_cancel:${r.id}` },
                  ]],
                });
              }
            } catch (err) {
              await sendTgText(env, chatId, `⚠️ Lỗi Fast-Path: ${err.message}`);
            }
          })();
          if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(fastWork);
          else await fastWork;
          return new Response("OK");
        }

        // Send immediate typing + waiting placeholder so user gets instant feedback
        if (!msg.photo?.length) {
          try {
            const balanceReply = await handleTelegramBalanceFastPath(env, text);
            if (balanceReply?.handled) {
              const session = await loadTgSession(env, chatId);
              await saveTgSession(env, chatId, [
                ...session.history,
                { role: "user", content: text },
                { role: "assistant", content: balanceReply.text },
              ], null);
              await sendTgText(env, chatId, balanceReply.text, balanceReply.replyMarkup || null);
              return new Response("OK");
            }
          } catch (balanceErr) {
            await sendTgText(
              env,
              chatId,
              `⚠️ Live DB chưa phản hồi kịp (${String(balanceErr?.message || balanceErr).slice(0, 160)}).\nBạn nhắn lại câu hỏi số dư sau vài giây nhé; bot chưa gọi AI để tránh trả sai.`,
            );
            return new Response("OK");
          }
        }

        await tgApi(env, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
        const placeholderMsgId = await sendTgText(env, chatId, "⏳ Chờ chút nhé, đang xử lý...");

        const processWork = (async () => {
          try {
            let imageUrl = null;
            if (msg.photo && msg.photo.length > 0) {
              const fileId = msg.photo[msg.photo.length - 1].file_id;
              const fRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
              const fData = await fRes.json();
              if (fData.ok) {
                imageUrl = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fData.result.file_path}`;
              }
            }

            const session = await loadTgSession(env, chatId);
            const pending = session.pending_action;
            const norm = text.toLowerCase();

            // Continuous Batch Input Wizard & Salary Input fast-path (0 AI tokens, never breaks chat flow)
            if (pending && pending.type === "salary_input" && !imageUrl) {
              const handled = await SYSTEM_AUTO.handleSalaryTextInput(env, { chatId, text, session, saveTgSession });
              if (handled) {
                if (placeholderMsgId) {
                  await tgApi(env, "deleteMessage", { chat_id: chatId, message_id: placeholderMsgId }).catch(() => {});
                }
                return;
              }
            }
            if (pending && pending.type === "autopay_input" && !imageUrl) {
              const handled = await AUTOPAY_CYCLE.handleAutopayTextInput(env, { chatId, text, session, saveTgSession });
              if (handled) {
                if (placeholderMsgId) {
                  await tgApi(env, "deleteMessage", { chat_id: chatId, message_id: placeholderMsgId }).catch(() => {});
                }
                return;
              }
            }

            // Guard against accidental 1-2 char typos (e.g. "v", ".") burning LLM tokens on stale history
            if (!imageUrl && !pending && text.length <= 2 && !/^(ok|co|có|ko|no|y|n|\d+)$/i.test(norm)) {
              await editTgText(env, chatId, placeholderMsgId, `💬 Có vẻ bạn gõ nhầm (\`${text}\`) — bỏ qua để tiết kiệm token.\nGõ \`/help\` hoặc \`/autopay\` để dùng lệnh nhanh nhé!`);
              return;
            }

            // Deterministic fast-path for explicit "xóa txn <uuid>"
            const delMatch = !imageUrl && text.match(/^(?:xo[aá]|delete)\s+(?:txn\s+|giao\s*d[iị]ch\s+)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
            if (delMatch) {
              const txnId = delMatch[1];
              const res = await deleteTxnFromNeon(env, txnId, false);
              if (res.status === "not_found") {
                const replyText = `⚠️ Không tìm thấy giao dịch \`${txnId}\`.`;
                await saveTgSession(env, chatId, [...session.history, { role: "user", content: text }, { role: "assistant", content: replyText }], null);
                await editTgText(env, chatId, placeholderMsgId, replyText);
                return;
              }
              const b = res.backup || {};
              const replyText = [
                `🧾 *Xác nhận xoá giao dịch*`,
                `• ID: \`${b.id}\``,
                `• Số tiền: *${fmtVnd(b.amount)}* (${b.type || ""}${b.subtype ? " / " + b.subtype : ""})`,
                `• Thẻ/TK: *${b.account_name || "-"}*${b.person_name ? " • Người: *" + b.person_name + "*" : ""}${b.debt_cycle_tag ? " • Kỳ: `" + b.debt_cycle_tag + "`" : ""}`,
                `• Nguồn: ${b.shop_name || b.shop_source || "-"} • Ghi chú: ${b.notes || "-"}`,
                ``,
                `⚠️ Thao tác này sẽ xoá vĩnh viễn trên Live DB và sync lại Google Sheet.`,
              ].join("\n");
              const markup = {
                inline_keyboard: [[
                  { text: "✅ Xác nhận xoá", callback_data: `del_ok:${b.id}` },
                  { text: "❌ Huỷ", callback_data: `del_cancel:${b.id}` },
                ]],
              };
              await saveTgSession(env, chatId, [...session.history, { role: "user", content: text }, { role: "assistant", content: replyText }], { type: "delete_txn", txn_id: b.id, backup: b });
              await editTgText(env, chatId, placeholderMsgId, replyText, markup);
              return;
            }

            // Deterministic handling for pending update_txn / submit_draft via text ("confirm=true", "ok", "có", "huỷ"...)
            if (pending && (pending.type === "update_txn" || pending.type === "submit_draft") && !imageUrl) {
              const isConfirmText = /^(có|co|ok|oke|okay|yes|y|xác nhận|xac nhan|đồng ý|dong y|confirm\s*=?\s*true|confirm)$/i.test(norm);
              const isCancelText = /^(không|khong|ko|no|n|huỷ|hủy|huy|cancel|thôi|thoi)$/i.test(norm);
              if (isCancelText) {
                const replyText = "❎ Đã huỷ thao tác đang chờ.";
                await saveTgSession(env, chatId, [...session.history, { role: "user", content: text }, { role: "assistant", content: replyText }], null);
                await editTgText(env, chatId, placeholderMsgId, replyText);
                return;
              }
              if (isConfirmText && (pending.type === "update_txn" || (pending.type === "submit_draft" && pending.draft?.account_name))) {
                const toolName = pending.type === "update_txn" ? "update_finance_transaction" : "submit_finance_transaction";
                const toolArgs = pending.type === "update_txn" ? { ...pending.args, confirm: true } : pending.draft;
                try {
                  const out = await executeBridgeTool(env, toolName, toolArgs);
                  const receipts = extractWriteReceipts(toolName, toolArgs, out);
                  const replyText = receipts.length
                    ? `${formatCompactWriteSummary(receipts)}\n\n_⚡ Fast-Path (0 token • Đã xác nhận)_`
                    : `✅ Đã thực thi:\n\`\`\`json\n${JSON.stringify(out).slice(0, 1200)}\n\`\`\``;
                  const markup = receipts[0]?.id ? {
                    inline_keyboard: [[
                      { text: "📋 Xem thêm logs", callback_data: `show_log:${receipts[0].id}` },
                      { text: "↩️ Hoàn tác", callback_data: `undo_ask:${receipts[0].id}` },
                    ]],
                  } : null;
                  await saveTgSession(env, chatId, [...session.history, { role: "user", content: text }, { role: "assistant", content: replyText }], null);
                  await editTgText(env, chatId, placeholderMsgId, replyText, markup);
                } catch (err) {
                  await editTgText(env, chatId, placeholderMsgId, `⚠️ Lỗi khi thực thi: ${err.message}`);
                }
                return;
              }
            }

            // Deterministic handling for pending delete confirmation via text ("có", "ok", "huỷ"...)
            if (pending && pending.type === "delete_txn" && pending.txn_id && !imageUrl) {
              if (/^(có|co|ok|oke|okay|yes|y|xác nhận|xac nhan|đồng ý|dong y|xoá đi|xoa di|xoá|xoa)$/i.test(norm)) {
                let replyText;
                try {
                  const delRes = await deleteTxnFromNeon(env, pending.txn_id, true);
                  replyText = formatDeleteResultMessage(delRes);
                } catch (err) {
                  replyText = `⚠️ Lỗi khi xoá giao dịch: ${err.message}`;
                }
                await saveTgSession(env, chatId, [...session.history, { role: "user", content: text }, { role: "assistant", content: replyText }], null);
                await editTgText(env, chatId, placeholderMsgId, replyText);
                return;
              }
              if (/^(không|khong|ko|no|n|huỷ|hủy|huy|cancel|thôi|thoi)$/i.test(norm)) {
                const replyText = "❎ Đã huỷ thao tác xoá giao dịch.";
                await saveTgSession(env, chatId, [...session.history, { role: "user", content: text }, { role: "assistant", content: replyText }], null);
                await editTgText(env, chatId, placeholderMsgId, replyText);
                return;
              }
            }

            let agentOut = { text: "", pendingAction: null, replyMarkup: null };
            const tgStartedAt = Date.now();
            let currentProvider = null;
            let currentStage = "Đang khởi tạo AI...";
            const renderProgress = () => {
              const sec = Math.max(1, Math.round((Date.now() - tgStartedAt) / 1000));
              const modelTag = currentProvider ? `🤖 *${currentProvider.name}* (\`${currentProvider.model}\`)` : "🤖 *Finance Bot*";
              return `${modelTag}\n⏳ ${currentStage} (⏱️ ${sec}s)`;
            };
            const ticker = placeholderMsgId
              ? setInterval(() => {
                  editTgText(env, chatId, placeholderMsgId, renderProgress()).catch(() => {});
                }, 3000)
              : null;
            try {
              agentOut = await runTelegramAgent(env, {
                text,
                imageUrl,
                history: session.history,
                onStage: (provider, stage) => {
                  currentProvider = provider;
                  currentStage = stage;
                },
              });
            } catch (agentErr) {
              agentOut = {
                text: [
                  "⚠️ *AI Agent đang tạm quá tải.*",
                  "• Dữ liệu Live DB không thay đổi.",
                  "• Dùng lệnh 0-token: `/batch <tên thẻ>`, `/autopay`, `/balance <tên>`, `/undo`.",
                  "• Nếu cần nhập giao dịch, gửi lại nội dung ngắn gọn sau vài giây.",
                ].join("\n"),
                pendingAction: null,
                replyMarkup: null,
              };
            } finally {
              if (ticker) clearInterval(ticker);
            }

            const nextHistory = [
              ...session.history,
              { role: "user", content: text || (imageUrl ? "[Đã gửi ảnh bill]" : "") },
              { role: "assistant", content: agentOut.text },
            ];
            await saveTgSession(env, chatId, nextHistory, agentOut.pendingAction || null);
            await editTgText(env, chatId, placeholderMsgId, agentOut.text, agentOut.replyMarkup || null);
          } catch (fatalErr) {
            await editTgText(env, chatId, placeholderMsgId, `⚠️ Lỗi hệ thống: ${fatalErr?.message || String(fatalErr)}`).catch(() => {});
          }
        })();

        if (ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(processWork);
        } else {
          await processWork;
        }
        return new Response("OK");
      }

      return new Response(JSON.stringify({ service: "finance-manage-ag-bridge", ui: "/ui", openapi: "/openapi.json" }), {
        headers: { ...cors, "Content-Type": "application/json" },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }
  },
  async scheduled(event, env, ctx) {
    const tasks = [];
    if (useTurso(env)) {
      tasks.push(getTursoClient(env).execute("SELECT 1 AS ok").catch(() => {}));
    }
    const cronExpr = String(event?.cron || "");
    if (cronExpr === "0 * * * *") {
      tasks.push(SYSTEM_AUTO.runHourlySystemCron(env, { autopayCycle: AUTOPAY_CYCLE }).catch(() => {}));
    } else if (cronExpr === "0 1 * * *") {
      tasks.push(AUTOPAY_CYCLE.runAutopayCron(env, { stage: "08h" }).catch(() => {}));
    } else if (cronExpr === "0 10 * * *") {
      tasks.push(AUTOPAY_CYCLE.runAutopayCron(env, { stage: "17h" }).catch(() => {}));
    }
    if (tasks.length) {
      ctx.waitUntil(Promise.all(tasks));
    }
  },
};
