/**
 * Purpose: Own persisted Auto-Pay cycle state.
 * Owns: Lazy card_autopay_* table guard, cycle-row creation, the get/upsert MCP handlers and the small cycle status
 * transitions (funded, skipped zero, notified stage) used by Telegram callbacks and cron.
 * Dependencies: Injected primary query, SQL transaction executor, writable-primary guard and cycle resolver;
 * core/errors; Auto-Pay schemas and resolver helpers.
 * Invariants: confirm !== true performs no DDL/DML. Confirmed saves write the cycle and every cluster card item in one
 * SQL transaction; a completed cycle stays completed and a paid item stays paid. Status updates are idempotent
 * absolute assignments, so a repeated Telegram click rewrites the same state.
 */
import { PublicError } from "../core/errors.mjs";
import { formatZodIssues, getCyclesSchema, upsertBatchSchema } from "./schemas.mjs";
import { getVnDateParts, normText, roundUpTopup, ZERO_DEBT_NOTE } from "./cycle_resolver.mjs";

const NOTIFIED_STAGE_STATEMENTS = {
  "T-10": (cycleId) => ({
    sql: "UPDATE public.card_autopay_cycles SET last_notified_stage = 'T-10', updated_at = datetime('now') WHERE id = $1",
    params: [cycleId],
  }),
  "T-0_17H": (cycleId) => ({
    sql: "UPDATE public.card_autopay_cycles SET last_notified_stage = 'T-0_17H', updated_at = datetime('now') WHERE id = $1",
    params: [cycleId],
  }),
};

export function createCycleService({ queryPrimary, executeSqlTransaction, assertPrimaryWritable, resolver }) {
  let tablesEnsured = false;

  /** Idempotent CREATE TABLE IF NOT EXISTS guard, run at most once per service instance. */
  async function ensureAutopayTables(env) {
    if (tablesEnsured) return;
    await executeSqlTransaction(env, [
      {
        sql: `CREATE TABLE IF NOT EXISTS public.card_autopay_cycles (
          id TEXT PRIMARY KEY,
          cycle_month TEXT NOT NULL,
          cluster_key TEXT NOT NULL,
          cluster_name TEXT NOT NULL,
          source_bank_id TEXT,
          payment_due_day INTEGER NOT NULL,
          due_date TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'missing_batch',
          total_amount REAL DEFAULT 0,
          funded_confirmed_at TEXT,
          completed_at TEXT,
          last_notified_stage TEXT,
          notes TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          UNIQUE(cycle_month, cluster_key)
        )`,
        params: [],
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS public.card_autopay_items (
          id TEXT PRIMARY KEY,
          cycle_id TEXT NOT NULL,
          card_account_id TEXT NOT NULL,
          statement_amount REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending',
          bank_out_txn_id TEXT,
          card_in_txn_id TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(cycle_id, card_account_id)
        )`,
        params: [],
      },
    ]);
    tablesEnsured = true;
  }

  /** Inserts (INSERT OR IGNORE) the missing_batch row for a discovered cluster and returns its id; no-op when present. */
  async function ensureCycleRow(env, cluster) {
    if (cluster.cycle_id) return cluster.cycle_id;
    const cycleId = crypto.randomUUID();
    await executeSqlTransaction(env, [
      {
        sql: `INSERT OR IGNORE INTO public.card_autopay_cycles
                (id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status, total_amount)
              VALUES ($1, $2, $3, $4, $5, $6, $7, 'missing_batch', 0)`,
        params: [
          cycleId,
          cluster.cycle_month,
          cluster.cluster_key,
          cluster.cluster_name,
          cluster.source_bank_id,
          cluster.payment_due_day,
          cluster.due_date,
        ],
      },
    ]);
    const rows = await queryPrimary(
      env,
      "SELECT id FROM public.card_autopay_cycles WHERE cycle_month = $1 AND cluster_key = $2 LIMIT 1",
      [cluster.cycle_month, cluster.cluster_key],
    );
    cluster.cycle_id = rows?.[0]?.id || cycleId;
    return cluster.cycle_id;
  }

  /**
   * MCP get_card_autopay_cycles. Read-only, no confirmation. due_date (YYYY-MM-DD) wins over cycle_month (YYYY-MM);
   * with neither, from_due_date (default: today in Vietnam) selects the upcoming view. cluster_filter is accent-folded.
   */
  async function handleGetCycles(env, rawArgs) {
    const parsed = getCyclesSchema.safeParse(rawArgs || {});
    if (!parsed.success) throw new PublicError(`VALIDATION_ERROR: ${formatZodIssues(parsed.error)}`);
    const fromDueDate = parsed.data.from_due_date || (!parsed.data.cycle_month && !parsed.data.due_date ? getVnDateParts().isoDate : null);
    const cycleMonth = parsed.data.due_date?.slice(0, 7) || parsed.data.cycle_month || null;
    let clusters = cycleMonth
      ? await resolver.discoverCardClusters(env, cycleMonth)
      : (await resolver.discoverUpcomingClusters(env, null, new Date(), fromDueDate)).clusters;
    if (parsed.data.due_date) {
      clusters = clusters.filter((cluster) => cluster.due_date === parsed.data.due_date);
    }
    if (parsed.data.cluster_filter) {
      const f = normText(parsed.data.cluster_filter);
      clusters = clusters.filter((c) =>
        normText(c.cluster_name).includes(f)
        || normText(c.source_bank_name || "").includes(f)
        || c.cards.some((card) => normText(card.card_name).includes(f))
      );
    }
    return {
      cycle_month: cycleMonth,
      due_date: parsed.data.due_date || null,
      from_due_date: fromDueDate,
      cluster_count: clusters.length,
      clusters,
    };
  }

  /**
   * MCP upsert_card_autopay_batch (also the Telegram wizard's save). cycle_month is the payment-due month, inferred
   * from due_date, else the current Vietnam month. confirm !== true returns a confirmation_required preview with no
   * DDL/DML/GAS/Telegram side effect. confirm=true asserts the primary is writable, then upserts the cycle and all
   * cluster card items in one transaction (cards not provided are stored as 0 / skipped). Re-sending the same batch is
   * an idempotent upsert keyed by (cycle_month, cluster_key) and (cycle_id, card_account_id).
   */
  async function handleUpsertBatch(env, rawArgs) {
    const parsed = upsertBatchSchema.safeParse(rawArgs || {});
    if (!parsed.success) throw new PublicError(`VALIDATION_ERROR: ${formatZodIssues(parsed.error)}`);
    const input = parsed.data;
    const cycleMonth = input.due_date?.slice(0, 7) || input.cycle_month || getVnDateParts().cycleMonth;
    const exportBank = String(input.export_bank || input.batch_bank || "").trim().toUpperCase() || null;
    const clusters = await resolver.discoverCardClusters(env, cycleMonth);

    const rootCardName = String(input.account_name || input.card_name || "").trim();
    const rootCardId = String(input.card_account_id || "").trim();
    const rootAmount = input.statement_amount ?? input.amount;
    const rawItems = [...(input.items || []), ...(input.entries || []), ...(input.cards || [])];
    if (!rawItems.length && (rootCardName || rootCardId) && rootAmount !== undefined) {
      rawItems.push({
        ...(rootCardId ? { card_account_id: rootCardId } : { card_name: rootCardName }),
        statement_amount: rootAmount,
      });
    }
    if (!rawItems.length && (input.cluster_key || rootCardName || rootCardId)) {
      throw new PublicError("VALIDATION_ERROR: statement_amount: Required for single-card root shorthand; or provide items/entries/cards");
    }
    if (!rawItems.length) {
      throw new PublicError("VALIDATION_ERROR: items: Required (or entries/cards); alternative root fields: account_name/card_account_id + statement_amount");
    }

    const resolvedItems = [];
    let matchedCluster = input.cluster_key
      ? clusters.find((cluster) => cluster.cluster_key === input.cluster_key) || null
      : null;
    if (input.cluster_key && !matchedCluster) {
      throw new PublicError(`Cluster not found for cycle ${cycleMonth}: ${input.cluster_key}`);
    }
    for (const item of rawItems) {
      const wantedName = normText(item.card_name || item.account_name);
      const wantedId = String(item.card_account_id || "").trim();
      const amount = item.statement_amount ?? item.amount;
      if ((!wantedName && !wantedId) || amount === undefined) {
        throw new PublicError("VALIDATION_ERROR: each item requires card_name/account_name/card_account_id and amount/statement_amount");
      }
      let foundCard = null;
      let foundCluster = null;
      for (const cl of matchedCluster ? [matchedCluster] : clusters) {
        const exact = cl.cards.find((c) =>
          (wantedId && String(c.card_account_id) === wantedId)
          || (wantedName && normText(c.card_name) === wantedName));
        const partial = exact || (wantedName
          ? cl.cards.find((c) => normText(c.card_name).includes(wantedName))
          : null);
        if (partial) {
          foundCard = partial;
          foundCluster = cl;
          break;
        }
      }
      if (!foundCard || !foundCluster) {
        throw new PublicError(`Card not found or missing payment_due_day: ${item.card_name || item.account_name || item.card_account_id}`);
      }
      if (!matchedCluster) matchedCluster = foundCluster;
      else if (matchedCluster.cluster_key !== foundCluster.cluster_key) {
        throw new PublicError(`Cards belong to different clusters (${matchedCluster.cluster_name} vs ${foundCluster.cluster_name}). Submit one cluster per batch.`);
      }
      resolvedItems.push({ card_account_id: foundCard.card_account_id, card_name: foundCard.card_name, amount: Number(amount) });
    }
    if (input.due_date && matchedCluster.due_date !== input.due_date) {
      throw new PublicError(`DUE_DATE_MISMATCH: ${matchedCluster.cluster_name} resolves to ${matchedCluster.due_date}, not ${input.due_date}`);
    }

    let sourceBankId = matchedCluster.source_bank_id;
    let sourceBankName = matchedCluster.source_bank_name;
    const sourceBankRef = input.source_bank_name || input.source_account_name || input.source_account || null;
    if (input.source_bank_id || sourceBankRef) {
      const bRows = await queryPrimary(
        env,
        `SELECT id, name
         FROM public.accounts
         WHERE type = 'bank' AND is_active = 1
           AND (($1 <> '' AND CAST(id AS TEXT) = $1) OR ($2 <> '' AND LOWER(name) = LOWER(TRIM($2))))
         LIMIT 1`,
        [input.source_bank_id || "", sourceBankRef || ""],
      );
      if (!bRows.length) throw new PublicError(`Source bank not found: ${input.source_bank_id || sourceBankRef}`);
      sourceBankId = bRows[0].id;
      sourceBankName = bRows[0].name;
    }

    const amountByCardId = new Map(resolvedItems.map((i) => [i.card_account_id, i.amount]));
    const fullClusterItems = matchedCluster.cards.map((c) => {
      const amt = amountByCardId.has(c.card_account_id) ? amountByCardId.get(c.card_account_id) : 0;
      if (amt <= 0 && c.disbursed_pending_paid_amount > 0) {
        throw new PublicError(`Cannot mark ${c.card_name} as zero while a disbursement awaits payment review.`);
      }
      return {
        card_account_id: c.card_account_id,
        card_name: c.card_name,
        statement_amount: amt,
        zero_debt_reminder: amt <= 0 ? ZERO_DEBT_NOTE : null,
      };
    });
    const totalAmount = fullClusterItems.reduce((sum, i) => sum + i.statement_amount, 0);
    const exactShortfall = Math.max(0, Math.round(totalAmount - matchedCluster.bank_own_balance));
    const roundedShortfall = roundUpTopup(exactShortfall);

    if (input.confirm !== true) {
      return {
        status: "confirmation_required",
        cycle_month: cycleMonth,
        cluster_key: matchedCluster.cluster_key,
        cluster_name: matchedCluster.cluster_name,
        due_date: matchedCluster.due_date,
        source_bank_name: sourceBankName,
        ...(exportBank ? { export_bank: exportBank } : {}),
        total_amount: totalAmount,
        bank_own_balance: matchedCluster.bank_own_balance,
        exact_shortfall: exactShortfall,
        rounded_shortfall: roundedShortfall,
        ...(exportBank ? { export_plan: { bank: exportBank, cycle_month: cycleMonth, status: "after_confirm" } } : {}),
        ...(exportBank ? { export_plan: { bank: exportBank, cycle_month: cycleMonth, status: "queued" } } : {}),
        items: fullClusterItems,
        warning: "No data changed. Review items (all cluster cards included), then repeat with confirm=true.",
      };
    }

    await assertPrimaryWritable(env);
    await ensureAutopayTables(env);
    const cycleId = matchedCluster.cycle_id || crypto.randomUUID();
    const persistedClusterKey = matchedCluster.persisted_cluster_key || matchedCluster.cluster_key;
    const cycleSql = exportBank
      ? `INSERT INTO public.card_autopay_cycles
                (id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status, total_amount, notes, export_bank, updated_at)
              VALUES ($1, $2, $3, $4, $5, $6, $7, 'batch_ready', $8, $9, $10, datetime('now'))
              ON CONFLICT(cycle_month, cluster_key) DO UPDATE SET
                cluster_name = excluded.cluster_name,
                source_bank_id = excluded.source_bank_id,
                payment_due_day = excluded.payment_due_day,
                due_date = excluded.due_date,
                total_amount = excluded.total_amount,
                status = CASE WHEN card_autopay_cycles.status IN ('completed', 'archived') THEN card_autopay_cycles.status ELSE 'batch_ready' END,
                notes = COALESCE(excluded.notes, card_autopay_cycles.notes),
                export_bank = excluded.export_bank,
                updated_at = datetime('now')`
      : `INSERT INTO public.card_autopay_cycles
                (id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status, total_amount, notes, updated_at)
              VALUES ($1, $2, $3, $4, $5, $6, $7, 'batch_ready', $8, $9, datetime('now'))
              ON CONFLICT(cycle_month, cluster_key) DO UPDATE SET
                cluster_name = excluded.cluster_name,
                source_bank_id = excluded.source_bank_id,
                payment_due_day = excluded.payment_due_day,
                due_date = excluded.due_date,
                total_amount = excluded.total_amount,
                status = CASE WHEN card_autopay_cycles.status IN ('completed', 'archived') THEN card_autopay_cycles.status ELSE 'batch_ready' END,
                notes = COALESCE(excluded.notes, card_autopay_cycles.notes),
                updated_at = datetime('now')`;
    const statements = [
      {
        sql: cycleSql,
        params: [
          cycleId,
          cycleMonth,
          persistedClusterKey,
          matchedCluster.cluster_name,
          sourceBankId,
          matchedCluster.payment_due_day,
          matchedCluster.due_date,
          totalAmount,
          input.notes || null,
          ...(exportBank ? [exportBank] : []),
        ],
      },
    ];

    const existingRow = await queryPrimary(
      env,
      "SELECT id FROM public.card_autopay_cycles WHERE cycle_month = $1 AND cluster_key = $2 LIMIT 1",
      [cycleMonth, persistedClusterKey],
    );
    const effectiveCycleId = existingRow?.[0]?.id || cycleId;

    for (const item of fullClusterItems) {
      statements.push({
        sql: `INSERT INTO public.card_autopay_items
                (id, cycle_id, card_account_id, statement_amount, status)
              VALUES ($1, $2, $3, $4, $5)
              ON CONFLICT(cycle_id, card_account_id) DO UPDATE SET
                statement_amount = excluded.statement_amount,
                status = CASE WHEN card_autopay_items.status IN ('paid', 'manual_paid', 'archived')
                  THEN card_autopay_items.status ELSE excluded.status END`,
        params: [
          crypto.randomUUID(),
          effectiveCycleId,
          item.card_account_id,
          item.statement_amount,
          item.statement_amount > 0 ? "pending" : "skipped",
        ],
      });
    }
    await executeSqlTransaction(env, statements);

    return {
      status: "saved",
      cycle_id: effectiveCycleId,
      cycle_month: cycleMonth,
      cluster_key: matchedCluster.cluster_key,
      cluster_name: matchedCluster.cluster_name,
      due_date: matchedCluster.due_date,
      source_bank_name: sourceBankName,
      ...(exportBank || matchedCluster.export_bank ? { export_bank: exportBank || matchedCluster.export_bank } : {}),
      total_amount: totalAmount,
      exact_shortfall: exactShortfall,
      rounded_shortfall: roundedShortfall,
      items: fullClusterItems,
    };
  }

  /** Reads one cycle row by id; returns the raw row array so callers keep their not-found branches. */
  async function getCycleRows(env, cycleId) {
    return queryPrimary(env, "SELECT * FROM public.card_autopay_cycles WHERE id = $1 LIMIT 1", [cycleId]);
  }

  async function previewSettlement(env, cycleId, action) {
    const cycle = (await getCycleRows(env, cycleId))[0];
    if (!cycle) throw new PublicError("Không tìm thấy cycle Auto-Pay.");
    const normalizedAction = String(action || "").trim().toLowerCase();
    if (!["mark_paid", "remove"].includes(normalizedAction)) throw new PublicError("Settlement action must be mark_paid or remove.");
    const items = await queryPrimary(
      env,
      `SELECT i.id, i.card_account_id, i.statement_amount, i.status, i.settlement_source, i.bank_out_txn_id, i.card_in_txn_id,
              (SELECT COUNT(*) FROM public.transactions t JOIN public.categories cat ON cat.id = t.category_id
               WHERE t.account_id = i.card_account_id AND t.type = 'income' AND t.status = 'posted'
                 AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = $2
                 AND (LOWER(COALESCE(cat.code, '')) = 'credit_pay' OR LOWER(COALESCE(cat.name, '')) = 'credit pay')
                 AND t.settlement_stage <> 'confirmed_paid') AS unconfirmed_credit_pay_count,
              a.name AS card_name
       FROM public.card_autopay_items i
       JOIN public.accounts a ON a.id = i.card_account_id
       WHERE i.cycle_id = $1
       ORDER BY i.id`,
      [cycleId, cycle.cycle_month],
    );
    const creditPayTransactions = normalizedAction === "mark_paid" ? await queryPrimary(
      env,
      `SELECT t.id, t.account_id, t.amount, t.occurred_at, t.settlement_stage, t.settlement_ref, a.name AS card_name
       FROM public.transactions t
       JOIN public.categories cat ON cat.id = t.category_id
       JOIN public.accounts a ON a.id = t.account_id
       WHERE t.account_id IN (SELECT card_account_id FROM public.card_autopay_items WHERE cycle_id = $1)
         AND t.type = 'income' AND t.status = 'posted' AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = $2
         AND (LOWER(COALESCE(cat.code, '')) = 'credit_pay' OR LOWER(COALESCE(cat.name, '')) = 'credit pay')
         AND COALESCE(t.settlement_stage, 'none') <> 'confirmed_paid'
       ORDER BY t.account_id, t.occurred_at, t.id`,
      [cycleId, cycle.cycle_month],
    ) : [];
    const transactionsByCard = new Map();
    for (const transaction of creditPayTransactions) {
      if (!transactionsByCard.has(transaction.account_id)) transactionsByCard.set(transaction.account_id, []);
      transactionsByCard.get(transaction.account_id).push(transaction);
    }
    for (const item of items) {
      item.unconfirmed_credit_pay_transactions = transactionsByCard.get(item.card_account_id) || [];
    }
    const selected = items.filter((item) => {
      const status = String(item.status || "").toLowerCase();
      return Number(item.statement_amount || 0) > 0
        && (normalizedAction === "remove" ? status !== "archived"
          : (!["paid", "manual_paid", "archived"].includes(status) || (status === "manual_paid" && item.settlement_source === "ledger_match")));
    });
    const evidenceRequiredItems = normalizedAction === "mark_paid"
      ? selected.filter((item) => item.unconfirmed_credit_pay_transactions.length > 0)
      : [];
    if (evidenceRequiredItems.length) {
      return {
        status: "payment_evidence_required",
        cycle: { id: cycle.id, cycle_month: cycle.cycle_month, cluster_name: cycle.cluster_name, status: cycle.status },
        action: normalizedAction,
        items: evidenceRequiredItems,
        ledger_writes: 0,
      };
    }
    if (!selected.length) {
      return {
        status: "nothing_to_settle",
        cycle: { id: cycle.id, cycle_month: cycle.cycle_month, cluster_name: cycle.cluster_name, status: cycle.status },
        action: normalizedAction,
        items: [],
      };
    }
    return {
      status: "confirmation_required",
      action: normalizedAction,
      cycle: { id: cycle.id, cycle_month: cycle.cycle_month, cluster_name: cycle.cluster_name, status: cycle.status },
      items: selected,
      ledger_writes: 0,
    };
  }

  async function settleItems(env, { cycleId, action, note = "", referenceTxnId = null, confirm = false, reviewedPreview = null }) {
    const preview = await previewSettlement(env, cycleId, action);
    if (!confirm) return preview;
    if (action === "mark_paid" && !String(note || "").trim() && !referenceTxnId) {
      throw new PublicError("Cần ghi mã tham chiếu hoặc mô tả chứng từ thanh toán trước khi Mark Paid.");
    }
    if (preview.status === "payment_evidence_required") {
      throw new PublicError("Credit Pay chưa xác nhận. Chọn đúng UUID giao dịch, cập nhật bằng review/confirm kèm settlement_ref, rồi kiểm tra lại Auto-Pay.");
    }
    if (!reviewedPreview || JSON.stringify(preview) !== JSON.stringify(reviewedPreview)) {
      throw new PublicError("Batch đã thay đổi hoặc bản xem trước hết hạn. Hãy xem lại trước khi xác nhận.");
    }
    if (preview.status !== "confirmation_required") return preview;
    await assertPrimaryWritable(env);
    const status = action === "mark_paid" ? "manual_paid" : "archived";
    const settlementSource = action === "mark_paid" ? "manual_confirmed" : "removed";
    const selectable = action === "remove"
      ? "status <> 'archived'"
      : "(status NOT IN ('paid', 'manual_paid', 'archived') OR (status = 'manual_paid' AND settlement_source = 'ledger_match'))";
    const statements = [{
      sql: `SELECT CASE WHEN EXISTS (SELECT 1 FROM public.card_autopay_cycles WHERE id=$1 AND cycle_month=$2 AND status=$3)
        AND (SELECT COUNT(*) FROM public.card_autopay_items WHERE cycle_id=$1 AND statement_amount>0 AND ${selectable})=$4
        THEN 1 ELSE json('stale Auto-Pay settlement') END`,
      params: [cycleId, preview.cycle.cycle_month, preview.cycle.status, preview.items.length],
    }, ...preview.items.map((item) => ({
      sql: `SELECT CASE WHEN EXISTS (SELECT 1 FROM public.card_autopay_items i
        WHERE i.id=$1 AND i.cycle_id=$2 AND i.statement_amount=$3 AND i.status=$4
          AND i.card_account_id=$5 AND i.settlement_source IS $6 AND i.bank_out_txn_id IS $7 AND i.card_in_txn_id IS $8)
        ${action === "mark_paid" ? `AND NOT EXISTS (SELECT 1 FROM public.transactions t JOIN public.categories cat ON cat.id=t.category_id
          WHERE t.account_id=$5 AND t.type='income' AND t.status='posted' AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')=$9
            AND (LOWER(COALESCE(cat.code,''))='credit_pay' OR LOWER(COALESCE(cat.name,''))='credit pay')
            AND t.settlement_stage <> 'confirmed_paid')` : ""}
        THEN 1 ELSE json('stale Auto-Pay settlement') END`,
      params: [item.id, cycleId, item.statement_amount, item.status, item.card_account_id, item.settlement_source,
        item.bank_out_txn_id, item.card_in_txn_id, ...(action === "mark_paid" ? [preview.cycle.cycle_month] : [])],
    })), ...preview.items.map((item) => ({
      sql: `UPDATE public.card_autopay_items
            SET status = $1,
                settlement_source = $2,
                settled_amount = CASE WHEN $1 = 'manual_paid' THEN statement_amount ELSE settled_amount END,
                settled_at = CASE WHEN $1 = 'manual_paid' THEN datetime('now') ELSE settled_at END,
                settlement_note = $3,
                reference_txn_id = $4,
                archived_at = CASE WHEN $1 = 'archived' THEN datetime('now') ELSE archived_at END
            WHERE id = $5`,
      params: [status, settlementSource, String(note || "").trim() || null, referenceTxnId || null, item.id],
    }))];
    const after = preview.items.map((item) => ({
      ...item,
      status,
      settlement_source: settlementSource,
      settlement_note: String(note || "").trim() || null,
      reference_txn_id: referenceTxnId || null,
    }));
    statements.push({
      sql: `UPDATE public.card_autopay_cycles
            SET status = CASE
                  WHEN EXISTS (SELECT 1 FROM public.card_autopay_items WHERE cycle_id = $1 AND statement_amount > 0 AND status IN ('pending', 'skipped'))
                    THEN card_autopay_cycles.status
                  WHEN EXISTS (SELECT 1 FROM public.card_autopay_items WHERE cycle_id = $1 AND status IN ('paid', 'manual_paid'))
                    THEN 'completed'
                  ELSE 'archived'
                END,
                completed_at = CASE WHEN EXISTS (
                  SELECT 1 FROM public.card_autopay_items WHERE cycle_id = $1 AND statement_amount > 0 AND status IN ('paid', 'manual_paid')
                ) AND NOT EXISTS (
                  SELECT 1 FROM public.card_autopay_items WHERE cycle_id = $1 AND statement_amount > 0 AND status IN ('pending', 'skipped')
                ) THEN COALESCE(completed_at, datetime('now')) ELSE completed_at END,
                archived_at = CASE WHEN $2 = 'remove' AND NOT EXISTS (
                  SELECT 1 FROM public.card_autopay_items WHERE cycle_id = $1 AND statement_amount > 0 AND status IN ('pending', 'skipped', 'paid', 'manual_paid')
                ) THEN COALESCE(archived_at, datetime('now')) ELSE archived_at END,
                archive_note = CASE WHEN $2 = 'remove' THEN $3 ELSE archive_note END,
                updated_at = datetime('now')
            WHERE id = $1`,
      params: [cycleId, action, String(note || "").trim() || null],
    });
    statements.push({
      sql: `INSERT INTO public.admin_audit_log (id, resource, record_id, action, before_json, after_json, reason, actor)
            VALUES ($1, 'card_autopay_cycle', $2, $3, $4, $5, $6, 'telegram')`,
      params: [
        crypto.randomUUID(),
        cycleId,
        action,
        JSON.stringify(preview.items),
        JSON.stringify(after),
        String(note || "").trim() || null,
      ],
    });
    await executeSqlTransaction(env, statements);
    return {
      status: "settled",
      action,
      cycle_id: cycleId,
      items: after,
      ledger_writes: 0,
      audit: true,
    };
  }

  async function recheckConfirmedPayment(env, cycleId, txnId) {
    await assertPrimaryWritable(env);
    const coverage = `(SELECT COALESCE(SUM(t.amount),0) FROM public.transactions t
      JOIN public.categories cat ON cat.id=t.category_id
      JOIN public.card_autopay_cycles c ON c.id=i.cycle_id
      WHERE t.account_id=i.card_account_id AND t.type='income' AND t.status='posted'
        AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')=c.cycle_month AND t.settlement_stage='confirmed_paid'
        AND (LOWER(COALESCE(cat.code,''))='credit_pay' OR LOWER(COALESCE(cat.name,''))='credit pay'))`;
    const eligible = `i.cycle_id=$1 AND i.statement_amount>0 AND i.status IN ('pending','skipped')
      AND ${coverage}>=i.statement_amount`;
    await executeSqlTransaction(env, [
      {
        sql: `SELECT CASE WHEN EXISTS (
          SELECT 1 FROM public.transactions t
          JOIN public.categories cat ON cat.id=t.category_id
          JOIN public.card_autopay_items i ON i.card_account_id=t.account_id
          JOIN public.card_autopay_cycles c ON c.id=i.cycle_id
          WHERE c.id=$1 AND t.id=$2 AND t.type='income' AND t.status='posted'
            AND t.settlement_stage='confirmed_paid' AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')=c.cycle_month
            AND (LOWER(COALESCE(cat.code,''))='credit_pay' OR LOWER(COALESCE(cat.name,''))='credit pay')
        ) THEN 1 ELSE json('stale Auto-Pay confirmation') END`,
        params: [cycleId, txnId],
      },
      {
        sql: `INSERT INTO public.admin_audit_log (id, resource, record_id, action, before_json, after_json, reason, actor)
          SELECT lower(hex(randomblob(16))), 'card_autopay_item', i.id, 'ledger_match',
            json_object('status',i.status,'settlement_source',i.settlement_source),
            json_object('status','manual_paid','settlement_source','ledger_match'),
            'confirmed Credit Pay recheck', 'ledger'
          FROM public.card_autopay_items i WHERE ${eligible}`,
        params: [cycleId],
      },
      {
        sql: `UPDATE public.card_autopay_items AS i SET status='manual_paid', settlement_source='ledger_match',
          settled_amount=statement_amount, settled_at=COALESCE(settled_at,datetime('now'))
          WHERE ${eligible}`,
        params: [cycleId],
      },
      {
        sql: `INSERT INTO public.admin_audit_log (id, resource, record_id, action, before_json, after_json, reason, actor)
          SELECT lower(hex(randomblob(16))), 'card_autopay_cycle', c.id, 'ledger_match',
            json_object('status',c.status), json_object('status','completed'), 'confirmed Credit Pay recheck', 'ledger'
          FROM public.card_autopay_cycles c WHERE c.id=$1 AND c.status NOT IN ('completed','archived')
            AND EXISTS (SELECT 1 FROM public.card_autopay_items WHERE cycle_id=$1 AND statement_amount>0 AND status IN ('paid','manual_paid'))
            AND NOT EXISTS (SELECT 1 FROM public.card_autopay_items WHERE cycle_id=$1 AND statement_amount>0
              AND status NOT IN ('paid','manual_paid','archived'))`,
        params: [cycleId],
      },
      {
        sql: `UPDATE public.card_autopay_cycles SET status='completed',
          completed_at=COALESCE(completed_at,datetime('now')), updated_at=datetime('now')
          WHERE id=$1 AND status NOT IN ('completed','archived')
            AND EXISTS (SELECT 1 FROM public.card_autopay_items WHERE cycle_id=$1 AND statement_amount>0 AND status IN ('paid','manual_paid'))
            AND NOT EXISTS (SELECT 1 FROM public.card_autopay_items WHERE cycle_id=$1 AND statement_amount>0
              AND status NOT IN ('paid','manual_paid','archived'))`,
        params: [cycleId],
      },
    ]);
    const cycle = (await getCycleRows(env, cycleId))[0];
    const persistedItems = await queryPrimary(env,
      `SELECT id, card_account_id, status, settlement_source FROM public.card_autopay_items WHERE cycle_id=$1 ORDER BY id`, [cycleId]);
    const cluster = (await resolver.discoverCardClusters(env, cycle.cycle_month)).find((item) => item.cycle_id === cycleId);
    return { cycle, persistedItems, cluster };
  }

  async function recheckConfirmedTransaction(env, txnId) {
    const cycles = await queryPrimary(env,
      `SELECT DISTINCT c.id FROM public.transactions t
       JOIN public.categories cat ON cat.id=t.category_id
       JOIN public.card_autopay_items i ON i.card_account_id=t.account_id
       JOIN public.card_autopay_cycles c ON c.id=i.cycle_id
       WHERE t.id=$1 AND t.type='income' AND t.status='posted'
         AND t.settlement_stage='confirmed_paid' AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')=c.cycle_month
         AND (LOWER(COALESCE(cat.code,''))='credit_pay' OR LOWER(COALESCE(cat.name,''))='credit pay')
       ORDER BY c.id`, [txnId]);
    if (cycles.length > 1) throw new PublicError("Credit Pay matches multiple Auto-Pay cycles; review the cycle before settlement.");
    const checked = [];
    for (const { id } of cycles) checked.push(await recheckConfirmedPayment(env, id, txnId));
    return { status: cycles.length ? "ok" : "no_matching_cycle", cycles: checked };
  }

  /** Telegram "Đã đủ tiền": absolute status=funded_ready; repeat clicks only refresh the timestamps. */
  async function markFunded(env, cycleId) {
    await executeSqlTransaction(env, [{
      sql: "UPDATE public.card_autopay_cycles SET status = 'funded_ready', funded_confirmed_at = datetime('now'), updated_at = datetime('now') WHERE id = $1",
      params: [cycleId],
    }]);
  }

  async function canSkipZero(env, cycleId) {
    const row = (await getCycleRows(env, cycleId))[0];
    if (!row) return false;
    const cluster = (await resolver.discoverCardClusters(env, row.cycle_month)).find((item) => item.cycle_id === cycleId);
    return cluster && cluster.total_amount === 0
      && cluster.cards.every((card) => card.disbursed_pending_paid_amount === 0) ? cluster : null;
  }

  /** "Kỳ này không nợ" or a zero-total wizard batch: absolute status=skipped_zero, so 17:00 sends no reminder. */
  async function markSkippedZero(env, cycleId) {
    if (!await markSkippedZeroIfEmpty(env, cycleId, true)) {
      throw new PublicError("Cannot mark this cycle zero while its batch or disbursement requires review.");
    }
  }

  async function markSkippedZeroIfEmpty(env, cycleId, allowMissing = false) {
    await assertPrimaryWritable(env);
    const cluster = await canSkipZero(env, cycleId);
    if (!cluster) return false;
    const cardIds = cluster.cards.map((card) => card.card_account_id);
    const cardRefs = cardIds.map((_, index) => `$${index + 2}`).join(", ");
    const monthRef = `$${cardIds.length + 2}`;
    const rows = await queryPrimary(env,
      `UPDATE public.card_autopay_cycles SET status = 'skipped_zero', updated_at = datetime('now')
       WHERE id = $1 AND status IN ('batch_ready', 'funded_ready', 'skipped_zero'${allowMissing ? ", 'missing_batch'" : ""}) AND total_amount = 0
         AND NOT EXISTS (SELECT 1 FROM public.card_autopay_items WHERE cycle_id = $1 AND statement_amount > 0)
         AND NOT EXISTS (SELECT 1 FROM public.transactions t WHERE t.account_id IN (${cardRefs})
           AND t.type='income' AND t.status='posted' AND t.settlement_stage='disbursed_pending_paid'
           AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = ${monthRef})
      RETURNING id`, [cycleId, ...cardIds, cluster.cycle_month]);
    return rows.length > 0;
  }

  /** Records the last reminder stage (T-10, T-1_08H, T-0_08H, T-0_17H) after its Telegram message was sent. */
  async function recordNotifiedStage(env, cycleId, stageTag) {
    const statement = NOTIFIED_STAGE_STATEMENTS[stageTag]?.(cycleId) ?? {
      sql: "UPDATE public.card_autopay_cycles SET last_notified_stage = $1, updated_at = datetime('now') WHERE id = $2",
      params: [stageTag, cycleId],
    };
    await executeSqlTransaction(env, [statement]);
  }

  return {
    ensureAutopayTables, ensureCycleRow, handleGetCycles, handleUpsertBatch,
    getCycleRows, previewSettlement, settleItems, recheckConfirmedPayment, recheckConfirmedTransaction,
    markFunded, markSkippedZero, markSkippedZeroIfEmpty, recordNotifiedStage,
  };
}
