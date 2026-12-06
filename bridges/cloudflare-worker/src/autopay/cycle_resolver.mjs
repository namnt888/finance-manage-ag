/**
 * Purpose: Resolve which credit cards form an Auto-Pay cluster and when that cluster is due.
 * Owns: Vietnam-time date helpers, due-date clamping, card→source-bank linking, cluster discovery for one payment-due
 * month and the upcoming (current + next month) view shared by MCP and Telegram /autopay and /batch.
 * Dependencies: Injected primary query only; no Telegram, ledger, MCP or infrastructure imports.
 * Invariants: Read-only. cycle_month is the payment-due month (YYYY-MM); due_date is YYYY-MM-DD clamped to the month's
 * last day. Saved cycle/item rows and posted card income only annotate the computed clusters; cluster keys are
 * `<bank id | STANDALONE_<card id>>_DUE<dd>` and ordering is stable.
 */
import { PublicError } from "../core/errors.mjs";

export const ZERO_DEBT_NOTE = "Không có dư nợ kỳ này (💡 nhớ vô app check lại)";
export function roundUpTopup(exactShortfall) {
  const val = Number(exactShortfall || 0);
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val < 100000) return Math.ceil(val / 10000) * 10000;
  return Math.ceil(val / 100000) * 100000;
}
export function getVnDateParts(now = new Date()) {
  const vn = new Date(now.getTime() + 7 * 3600 * 1000);
  const year = vn.getUTCFullYear();
  const month = vn.getUTCMonth() + 1;
  const day = vn.getUTCDate();
  const pad = (n) => String(n).padStart(2, "0");
  return {
    year,
    month,
    day,
    cycleMonth: `${year}-${pad(month)}`,
    isoDate: `${year}-${pad(month)}-${pad(day)}`,
  };
}

export function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function nextMonthTag(cycleMonth) {
  const [y, m] = cycleMonth.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function clampDueDate(cycleMonth, dueDay) {
  const [y, m] = cycleMonth.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clamped = Math.min(Math.max(1, Number(dueDay)), lastDay);
  const pad = (n) => String(n).padStart(2, "0");
  return `${y}-${pad(m)}-${pad(clamped)}`;
}

export function normText(s) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

export function findLinkedBankForCard(card, banks) {
  const rootBanks = banks.filter((b) => !b.parent_id);
  if (card.account_number) {
    const byAccNum = rootBanks.find((b) => b.account_number && String(b.account_number).trim() === String(card.account_number).trim());
    if (byAccNum) return byAccNum;
  }
  const cname = normText(card.name);
  const isMom = /\bmom\b/.test(cname);
  const bankPrefixes = [
    { match: /\bvib\b/, bank: isMom ? "vib mom" : "vib" },
    { match: /\bvpbank\b|\bvpb\b/, bank: "vpbank" },
    { match: /\bmsb\b/, bank: isMom ? "msb mom" : "msb" },
    { match: /\bshinhan\b/, bank: "shinhan" },
    { match: /\btechcombank\b|\btcb\b/, bank: isMom ? "techcombank - mom" : "techcombank - nam" },
    { match: /\bvcb\b/, bank: "vcb salad" },
    { match: /\bacb\b/, bank: "acb" },
    { match: /\bsacombank\b/, bank: "sacombank" },
    { match: /\bmbb\b/, bank: "mbb bank" },
  ];
  for (const rule of bankPrefixes) {
    if (rule.match.test(cname)) {
      const found = rootBanks.find((b) => normText(b.name) === rule.bank);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Builds the read-only cluster resolver.
 * discoverCardClusters(env, cycleMonth): clusters for one payment-due month (YYYY-MM).
 * discoverUpcomingClusters(env, explicitMonth, now, fromDueDate): explicit month, or the current month with clusters
 * already past the anchor date (fromDueDate or today in Vietnam) replaced by their next-month cycle.
 */
export function createCycleResolver({ queryPrimary }) {
  async function discoverCardClusters(env, cycleMonth) {
    const [cards, banks, balances, savedCycles, savedItems, cardIncomes] = await Promise.all([
      queryPrimary(env, "SELECT id, name, parent_id, billing_day, payment_due_day, account_number FROM public.accounts WHERE type = 'credit_card' AND is_active = 1 ORDER BY name"),
      queryPrimary(env, "SELECT id, name, parent_id, account_number FROM public.accounts WHERE type = 'bank' AND is_active = 1 ORDER BY name"),
      queryPrimary(env, "SELECT account_id, account_name, type, own_balance, available_balance, effective_credit_limit FROM public.v_account_available_balance WHERE is_active = 1"),
      queryPrimary(env, "SELECT * FROM public.card_autopay_cycles WHERE cycle_month = $1", [cycleMonth]).catch(() => []),
      queryPrimary(
        env,
        `SELECT i.* FROM public.card_autopay_items i
         JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
         WHERE c.cycle_month = $1`,
        [cycleMonth],
      ).catch(() => []),
      queryPrimary(
        env,
        `SELECT t.account_id, SUM(t.amount) AS paid_amount,
                SUM(CASE WHEN (LOWER(COALESCE(cat.code, '')) = 'credit_pay' OR LOWER(COALESCE(cat.name, '')) = 'credit pay')
                           AND t.settlement_stage = 'confirmed_paid' THEN t.amount ELSE 0 END) AS confirmed_amount,
                SUM(CASE WHEN (LOWER(COALESCE(cat.code, '')) = 'credit_pay' OR LOWER(COALESCE(cat.name, '')) = 'credit pay')
                           AND t.settlement_stage = 'disbursed_pending_paid' THEN t.amount ELSE 0 END) AS disbursed_amount,
                SUM(CASE WHEN NOT (LOWER(COALESCE(cat.code, '')) = 'credit_pay' OR LOWER(COALESCE(cat.name, '')) = 'credit pay')
                           OR COALESCE(t.settlement_stage, 'none') = 'none' THEN t.amount ELSE 0 END) AS unknown_amount
         FROM public.transactions t
         LEFT JOIN public.categories cat ON cat.id = t.category_id
         WHERE t.status = 'posted' AND t.type = 'income'
           AND to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') = $1
         GROUP BY t.account_id`,
        [cycleMonth],
      ),
    ]);

    const paidByCardId = new Map(cardIncomes.map((r) => [r.account_id, r]));

    const cardById = new Map(cards.map((c) => [c.id, c]));
    const balById = new Map(balances.map((b) => [b.account_id, b]));
    const cycleByKey = new Map(savedCycles.map((c) => [c.cluster_key, c]));
    const itemsByCycleId = new Map();
    for (const item of savedItems) {
      if (!itemsByCycleId.has(item.cycle_id)) itemsByCycleId.set(item.cycle_id, new Map());
      itemsByCycleId.get(item.cycle_id).set(item.card_account_id, item);
    }

    const clusterMap = new Map();
    for (const card of cards) {
      const parentCard = card.parent_id ? cardById.get(card.parent_id) : null;
      const dueDay = Number(card.payment_due_day || parentCard?.payment_due_day || 0);
      if (!dueDay) continue;
      const linkedBank = findLinkedBankForCard(card, banks);
      const bankKey = linkedBank ? linkedBank.id : `STANDALONE_${card.id}`;
      const clusterKey = `${bankKey}_DUE${String(dueDay).padStart(2, "0")}`;
      if (!clusterMap.has(clusterKey)) {
        clusterMap.set(clusterKey, {
          cluster_key: clusterKey,
          source_bank: linkedBank || null,
          payment_due_day: dueDay,
          due_date: clampDueDate(cycleMonth, dueDay),
          cards: [],
        });
      }
      clusterMap.get(clusterKey).cards.push(card);
    }

    const clusters = [];
    for (const raw of clusterMap.values()) {
      const current = cycleByKey.get(raw.cluster_key) || null;
      const cardIds = new Set(raw.cards.map((card) => card.id));
      const candidates = savedCycles.filter((cycle) => cycle.id !== current?.id && cycle.status !== "archived"
        && cycle.due_date === raw.due_date
        && [...(itemsByCycleId.get(cycle.id)?.values() || [])]
          .some((item) => item.status !== "archived" && cardIds.has(item.card_account_id)));
      const currentItems = current ? itemsByCycleId.get(current.id) : null;
      let saved = current;
      if (candidates.length) {
        const oldItems = itemsByCycleId.get(candidates[0].id);
        const exactCards = oldItems?.size === cardIds.size
          && [...oldItems.values()].every((item) => item.status !== "archived" && cardIds.has(item.card_account_id));
        if (candidates.length !== 1 || !exactCards
          || (current && (current.status !== "missing_batch" || Number(current.total_amount || 0) !== 0 || currentItems?.size))) {
          throw new PublicError(`Conflicting Auto-Pay cycles for ${raw.cluster_key} in ${cycleMonth}; review saved cycle items before continuing.`);
        }
        saved = candidates[0];
      }
      const recovered = saved && saved.cluster_key !== raw.cluster_key;
      const savedSourceBank = recovered && saved.source_bank_id
        ? banks.find((bank) => bank.id === saved.source_bank_id) : null;
      if (recovered && saved.source_bank_id && !savedSourceBank) {
        throw new PublicError(`Saved source bank for Auto-Pay cycle ${saved.id} is unavailable; review before continuing.`);
      }
      const sourceBank = recovered ? savedSourceBank : raw.source_bank;
      const savedItemMap = saved ? (itemsByCycleId.get(saved.id) || new Map()) : new Map();
      const clusterName = saved?.cluster_name || (
        raw.cards.length > 1
          ? `Cụm ${raw.cards.length} thẻ ${raw.source_bank ? raw.source_bank.name : raw.cards[0].name}`
          : raw.cards[0].name
      );

      const cardDetails = raw.cards.map((card) => {
        const bal = balById.get(card.id);
        const utilizedDebt = bal
          ? Math.max(0, Math.round(Number(bal.effective_credit_limit || 0) - Number(bal.available_balance || 0)))
          : 0;
        const savedItem = savedItemMap.get(card.id) || null;
        const statementAmount = savedItem ? Number(savedItem.statement_amount || 0) : 0;
        const hasStatement = Boolean(savedItem);
        const coverage = paidByCardId.get(card.id) || {};
        const paidInMonth = Number(coverage.paid_amount || 0);
        const confirmedAmount = Number(coverage.confirmed_amount || 0);
        const disbursedAmount = Number(coverage.disbursed_amount || 0);
        const unknownAmount = Number(coverage.unknown_amount || 0);
        const status = String(savedItem?.status || "").toLowerCase();
        const explicitPaid = (status === "paid" && savedItem?.bank_out_txn_id && savedItem?.card_in_txn_id)
          || (status === "manual_paid" && savedItem?.settlement_source === "manual_confirmed");
        const autoPaidDetected = statementAmount > 0 && confirmedAmount >= statementAmount;
        const settledStatus = status === "archived" || explicitPaid;
        const effectiveItemStatus = settledStatus ? status : (autoPaidDetected ? "paid"
          : (disbursedAmount > 0 ? "disbursed_pending_paid"
            : (unknownAmount > 0 || status === "manual_paid" || status === "paid" ? "unverified_income" : (status || "pending"))));
        return {
          card_account_id: card.id,
          card_name: card.name,
          statement_amount: statementAmount,
          has_statement: hasStatement,
          utilized_debt_db: utilizedDebt,
          paid_in_month: paidInMonth,
          confirmed_paid_amount: confirmedAmount,
          disbursed_pending_paid_amount: disbursedAmount,
          unclassified_income_amount: unknownAmount,
          auto_paid_detected: autoPaidDetected && !settledStatus,
          item_status: effectiveItemStatus,
          ...(savedItem?.settlement_source ? { settlement_source: savedItem.settlement_source } : {}),
          bank_out_txn_id: savedItem?.bank_out_txn_id || null,
          card_in_txn_id: savedItem?.card_in_txn_id || null,
          zero_debt_reminder: statementAmount <= 0 && paidInMonth <= 0 ? ZERO_DEBT_NOTE : null,
        };
      });

      const totalBatch = saved
        ? cardDetails.reduce((sum, c) => sum + Number(c.statement_amount || 0), 0)
        : 0;
      const remainingUnpaid = saved
        ? cardDetails.filter((c) => !["paid", "manual_paid", "archived"].includes(c.item_status))
          .reduce((sum, c) => sum + Math.max(0, c.statement_amount - c.confirmed_paid_amount), 0)
        : 0;
      const allDirectPaid = totalBatch > 0 && remainingUnpaid === 0;
      const archivedOnly = allDirectPaid
        && cardDetails.every((card) => card.item_status === "archived" || card.statement_amount <= 0);
      let savedStatus = ["completed", "archived"].includes(saved?.status) ? "batch_ready" : saved?.status;
      if (totalBatch === 0 && cardDetails.some((card) => card.disbursed_pending_paid_amount > 0)) {
        savedStatus = "income_review_required";
      } else if (totalBatch > 0 && (!savedStatus || savedStatus === "missing_batch" || savedStatus === "skipped_zero")) {
        savedStatus = "batch_ready";
      }
      const effectiveStatus = archivedOnly ? "archived" : (allDirectPaid ? "completed" : (savedStatus || "missing_batch"));
      const bankBal = sourceBank ? balById.get(sourceBank.id) : null;
      const bankOwnBalance = bankBal ? Number(bankBal.own_balance || 0) : 0;
      const bankAvailableBalance = bankBal ? Number(bankBal.available_balance || 0) : 0;
      const bankYieldBalance = Math.max(0, bankAvailableBalance - bankOwnBalance);
      const needsFunding = cardDetails.filter((card) => card.item_status === "pending" && card.paid_in_month === 0)
        .reduce((sum, card) => sum + card.statement_amount, 0);
      const fundingReviewRequired = cardDetails.some((card) => card.statement_amount > 0
        && !["paid", "manual_paid", "archived"].includes(card.item_status) && card.paid_in_month > 0);
      const exactShortfall = Math.max(0, Math.round(needsFunding - bankOwnBalance));
      const roundedShortfall = roundUpTopup(exactShortfall);

      clusters.push({
        cycle_id: saved?.id || null,
        cycle_month: cycleMonth,
        cluster_key: raw.cluster_key,
        ...(recovered ? { persisted_cluster_key: saved.cluster_key, cycle_identity_recovered: true } : {}),
        cluster_name: clusterName,
        source_bank_id: sourceBank?.id || null,
        source_bank_name: sourceBank?.name || null,
        ...(saved?.export_bank ? { export_bank: saved.export_bank } : {}),
        payment_due_day: raw.payment_due_day,
        due_date: raw.due_date,
        status: effectiveStatus,
        all_direct_paid: allDirectPaid,
        remaining_unpaid_amount: remainingUnpaid,
        funding_review_required: fundingReviewRequired,
        funding_required_amount: needsFunding,
        total_amount: totalBatch,
        bank_own_balance: bankOwnBalance,
        bank_yield_balance: bankYieldBalance,
        bank_available_balance: bankAvailableBalance,
        exact_shortfall: exactShortfall,
        rounded_shortfall: roundedShortfall,
        funded_confirmed_at: saved?.funded_confirmed_at || null,
        completed_at: saved?.completed_at || null,
        last_notified_stage: saved?.last_notified_stage || null,
        cards: cardDetails,
      });
    }

    clusters.sort((a, b) => a.payment_due_day - b.payment_due_day || a.cluster_name.localeCompare(b.cluster_name));
    return clusters;
  }

  async function discoverUpcomingClusters(env, explicitMonth = null, now = new Date(), fromDueDate = null) {
    const nowVn = getVnDateParts(now);
    const anchorIsoDate = fromDueDate || nowVn.isoDate;
    const curMonth = anchorIsoDate.slice(0, 7);
    const vn = { ...nowVn, isoDate: anchorIsoDate, cycleMonth: curMonth };
    if (explicitMonth) {
      return {
        displayLabel: explicitMonth,
        clusters: await discoverCardClusters(env, explicitMonth),
      };
    }
    const nxtMonth = nextMonthTag(curMonth);
    const [curClusters, nxtClusters] = await Promise.all([
      discoverCardClusters(env, curMonth),
      discoverCardClusters(env, nxtMonth),
    ]);
    const nxtByKey = new Map(nxtClusters.map((c) => [c.cluster_key, c]));
    const merged = curClusters.map((c) => {
      if (c.due_date < anchorIsoDate && nxtByKey.has(c.cluster_key)) {
        return nxtByKey.get(c.cluster_key);
      }
      return c;
    });
    merged.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.cluster_name.localeCompare(b.cluster_name));
    return { displayLabel: `Từ ${anchorIsoDate}`, clusters: merged };
  }

  async function discoverStaleExportCycles(env, exportBank, beforeMonth) {
    const bank = String(exportBank || "").trim().toUpperCase();
    if (!bank || !/^\d{4}-\d{2}$/.test(String(beforeMonth || ""))) return [];
    return await queryPrimary(
      env,
      `SELECT id, cycle_month, cluster_name, due_date, status, total_amount
       FROM public.card_autopay_cycles
       WHERE export_bank = $1
         AND cycle_month < $2
         AND status NOT IN ('completed', 'archived', 'skipped_zero')
         AND total_amount > 0
       ORDER BY cycle_month ASC, due_date ASC, cluster_name ASC`,
      [bank, beforeMonth],
    );
  }

  return { discoverCardClusters, discoverUpcomingClusters, discoverStaleExportCycles };
}
