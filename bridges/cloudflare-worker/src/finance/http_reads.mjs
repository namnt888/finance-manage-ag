/**
 * Purpose: Supply snapshot, prompt catalog and backup data to HTTP routes.
 * Owns: Legacy snapshot queries, response assembly and the authenticated SQL/backup adapter.
 * Dependencies: Injected database query and backend selector.
 * Invariants: Snapshot, prompt and backup methods are read-only; explicit SQL retains existing routing policy.
 */
export function createHttpReads({ queryNeon, getDbBackend }) {
  async function getFullSnapshot(env) {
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
    const VIB_CARDS = new Set(["vib max", "vib online 2in1", "vib online 2in1 - mom", "vib super card", "vib travel elite"]);
    const realByCardCycle = new Map(cashback.map((row) => [`${String(row.account_name || "").toLowerCase()}|${row.cycle_tag}`, Number(row.real_awarded || 0)]));
    const volunteerDetail = recent_txns
      .filter((tx) => tx.subtype === "lent" || /góp|trả góp|installment/i.test(String(tx.notes || "")))
      .map((tx) => {
        const shared = Math.round(Number(tx.amount || 0) * Number(tx.cashback_share_percent || 0) / 100) + Number(tx.cashback_share_fixed || 0);
        const isVib = VIB_CARDS.has(String(tx.account_name || "").trim().toLowerCase());
        const cycle = tx.debt_cycle_tag || tx.persisted_cycle_tag;
        const real = isVib
          ? Number(realByCardCycle.get(`${String(tx.account_name || "").toLowerCase()}|${cycle}`) || tx.real_cashback_earned || tx.real_awarded || 0)
          : 0;
        const cost = Math.max(0, shared - real);
        return {
          account_name: tx.account_name,
          person_name: tx.person_name,
          cycle_tag: tx.debt_cycle_tag || tx.persisted_cycle_tag,
          notes: tx.notes,
          principal_installment: Number(tx.amount || 0),
          shared_cashback: shared,
          real_cashback_earned: real,
          volunteer_cashback_cost: cost,
          is_volunteer_cashback: shared > real,
          savings_interest_offset: 0,
          net_volunteer_balance: real - cost,
        };
      });
    const volunteer = {
      total_principal_installment: volunteerDetail.reduce((sum, row) => sum + row.principal_installment, 0),
      total_shared_cashback: volunteerDetail.reduce((sum, row) => sum + row.shared_cashback, 0),
      total_real_cashback: volunteerDetail.reduce((sum, row) => sum + row.real_cashback_earned, 0),
      total_volunteer_cashback_cost: volunteerDetail.reduce((sum, row) => sum + row.volunteer_cashback_cost, 0),
      savings_interest_offset: recent_txns
        .filter((tx) => tx.type === "income" && /lãi|interest|yield|tiền lời/i.test(String(tx.notes || "")))
        .reduce((sum, tx) => sum + Number(tx.amount || 0), 0),
      detail: volunteerDetail,
      net_volunteer_balance: volunteerDetail.reduce((sum,row)=>sum+row.real_cashback_earned-row.volunteer_cashback_cost,0)
        + recent_txns.filter((tx)=>tx.type==="income" && /lãi|interest|yield|tiền lời/i.test(String(tx.notes||"")))
          .reduce((sum,tx)=>sum+Number(tx.amount||0),0),
    };
    for (const row of recent_txns) {
      const shared = Math.round(Number(row.amount || 0) * Number(row.cashback_share_percent || 0) / 100) + Number(row.cashback_share_fixed || 0);
      row.shared_cashback = shared;
      row.real_cashback_earned = VIB_CARDS.has(String(row.account_name || "").trim().toLowerCase()) ? Number(row.real_cashback_earned || row.real_awarded || 0) : 0;
      row.volunteer_cashback_cost = Math.max(0, shared - row.real_cashback_earned);
      row.is_volunteer_cashback = shared > row.real_cashback_earned;
    }

    return { generated_at: new Date().toISOString(), balances, people, recent_txns, cashback, debts, volunteer, batches, autopay_cycles, services, subscriptions };
  }
  async function getSnapshot(env) {
    const [balances, cashback, debts] = await Promise.all([
      queryNeon(env, "SELECT account_name, type, account_number, own_balance, available_balance, effective_credit_limit FROM public.v_account_available_balance WHERE is_active = true ORDER BY available_balance DESC"),
      queryNeon(env, "SELECT account_name, cycle_tag, spent_amount, min_spend_required, is_min_spend_met, remaining_cb_cap, net_vol_profit FROM public.v_card_cycle_cashback WHERE cycle_tag IS NOT NULL ORDER BY cycle_tag DESC, spent_amount DESC LIMIT 30"),
      queryNeon(env, "SELECT person_name, debt_cycle_tag, total_original, total_cashback, total_final_price, total_repaid, net_debt FROM public.v_person_cycle_debt WHERE net_debt <> 0 ORDER BY debt_cycle_tag DESC, net_debt DESC"),
    ]);

    const VIB_CARDS = new Set(["vib max", "vib online 2in1", "vib online 2in1 - mom", "vib super card", "vib travel elite"]);
    const volunteerDetail = [];
    const recent = await queryNeon(env, `SELECT t.id,t.amount,t.subtype,t.notes,t.persisted_cycle_tag,t.debt_cycle_tag,
      t.cashback_share_percent,t.cashback_share_fixed,a.name AS account_name
      FROM public.transactions t LEFT JOIN public.accounts a ON a.id=t.account_id
      WHERE t.status='posted' AND t.cancelled_at IS NULL
      AND (t.subtype='lent' OR LOWER(COALESCE(t.notes,'')) LIKE '%góp%' OR LOWER(COALESCE(t.notes,'')) LIKE '%trả góp%' OR LOWER(COALESCE(t.notes,'')) LIKE '%installment%')`);
    for (const tx of recent) {
      const shared = Math.round(Number(tx.amount || 0)*Number(tx.cashback_share_percent || 0)/100)+Number(tx.cashback_share_fixed || 0);
      const isVib = VIB_CARDS.has(String(tx.account_name || "").trim().toLowerCase());
      const cycle = tx.debt_cycle_tag || tx.persisted_cycle_tag;
      const real = isVib ? Number(cashback.find((row) =>
        String(row.account_name || "").toLowerCase() === String(tx.account_name || "").toLowerCase()
        && row.cycle_tag === cycle
      )?.real_awarded || 0) : 0;
      volunteerDetail.push({
        account_name: tx.account_name, cycle_tag: cycle, principal_installment: Number(tx.amount || 0),
        shared_cashback: shared, real_cashback_earned: real,
        volunteer_cashback_cost: Math.max(0, shared-real), is_volunteer_cashback: shared>real,
      });
    }
    const savingsInterestOffset = Number(await queryNeon(env, `SELECT COALESCE(SUM(amount),0) AS v FROM public.transactions
      WHERE type='income' AND status='posted' AND (LOWER(COALESCE(notes,'')) LIKE '%lãi%' OR LOWER(COALESCE(notes,'')) LIKE '%interest%' OR LOWER(COALESCE(notes,'')) LIKE '%yield%' OR LOWER(COALESCE(notes,'')) LIKE '%tiền lời%')`).then((rows) => rows[0]?.v || 0).catch(() => 0));
    return { balances, cashback, debts, volunteer: {
      total_principal_installment: volunteerDetail.reduce((sum,row)=>sum+row.principal_installment,0),
      total_shared_cashback: volunteerDetail.reduce((sum,row)=>sum+row.shared_cashback,0),
      total_real_cashback: volunteerDetail.reduce((sum,row)=>sum+row.real_cashback_earned,0),
      total_volunteer_cashback_cost: volunteerDetail.reduce((sum,row)=>sum+row.volunteer_cashback_cost,0),
      savings_interest_offset: savingsInterestOffset,
      detail: volunteerDetail,
    }};
  }
  async function exportBackup(env) {
    const tables = ["accounts", "categories", "shops", "people", "transactions", "cashback_cycles", "cashback_rules", "services", "subscriptions", "agent_aliases", "deploy_configs"];
    const dump = { exported_at: new Date().toISOString(), backend: getDbBackend(env), tables: {} };
    for (const tbl of tables) {
      dump.tables[tbl] = await queryNeon(env, `SELECT * FROM public.${tbl}`).catch(() => []);
    }

    return dump;
  }
  async function getPromptEntities(env, body) {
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

    return { accounts, people, categories };
  }
  const executeSql = (env, sql, params) => queryNeon(env, sql, params);
  return { getFullSnapshot, getSnapshot, exportBackup, getPromptEntities, executeSql, getDbBackend };
}
