/**
 * Purpose: Bind a mutation to one primary snapshot of the selected rows and their group membership.
 * Owns: Group policy, row versions, and the all-or-none SQL predicate used by UPDATE and DELETE.
 * Dependencies: Injected primary query/backend and core errors.
 * Invariants: The same relation is read at preview and inside DML. Neither SQL nor a reviewed
 * version comes from tool arguments. An inferred group is never an automatic cascade.
 */
import { BridgeError } from "../core/errors.mjs";
import { stableStringify } from "../core/canonical_json.mjs";

// Do not expose internal versions through the public tool schema, or accept a client echo of one.
const reviews = new WeakMap();
export const reviewOf = (preview) => reviews.get(preview);
export function bindReview(preview, review) {
  reviews.set(preview, review);
  return preview;
}
export function staleMutation() {
  return new BridgeError("REVIEWED_MUTATION_CHANGED", "Transaction or linked group changed. Review a new preview; no mutation applied.");
}
export function checkReview(actual, reviewed) {
  if (reviewed && stableStringify(actual) !== stableStringify(reviewed)) throw staleMutation();
}

const marker = (h) => `((${h}.notes LIKE 'Rút % -> %' OR ${h}.notes LIKE 'Từ % chuyển sang%') AND ${h}.notes LIKE '%[txn:%]')`;
const derived = (h) => `(${h}.idempotency_key LIKE '%:paired' OR ${h}.idempotency_key LIKE '%:yield-in' OR ${h}.idempotency_key LIKE '%:yield-out')`;
const pointsTo = (r, h) => `(${marker(h)} AND ${h}.notes LIKE '%[txn:' || ${r}.id || ']')`;
const durable = (r, h) => `${h}.id <> ${r}.id AND (
  ${pointsTo(r, h)} OR
  ${h}.idempotency_key IN (${r}.idempotency_key || ':paired', ${r}.idempotency_key || ':yield-out', ${r}.idempotency_key || ':yield-in'))`;
// A caller can choose a key ending in ":paired". Do not auto-delete an unrelated row
// on a key collision alone; a marked helper or the known paired-transfer topology is needed.
const cascadePolicy = `CASE WHEN ${pointsTo("r", "h")} OR
  (h.idempotency_key=r.idempotency_key || ':paired' AND r.type='expense' AND h.type='income'
    AND r.account_id=h.from_account_id AND h.account_id=r.from_account_id)
  THEN 'cascade' ELSE 'explicit' END`;

const sqliteColumns = `id amount type account_id category_id person_id occurred_at notes raw_input status created_at
  persisted_cycle_tag cashback_share_percent cashback_share_fixed shop_id shop_source subtype debt_cycle_tag
  from_account_id final_price recon recon_status reconciled_at reconciled_by recon_checkpoint_id not_calculate_balance
  is_sync_sheet cancelled_at idempotency_key`.split(/\s+/);
function version(pg, alias) {
  if (pg) return `CAST(to_jsonb(${alias}) AS text)`;
  // SQLite JSON's default float formatting can collapse adjacent REALs. Keep those lossless too.
  return `json_array(${sqliteColumns.map((k) => {
    const col = `${alias}.${k}`;
    return ["amount", "cashback_share_percent", "cashback_share_fixed", "final_price"].includes(k)
      ? `CASE WHEN typeof(${col})='real' THEN printf('%!.26g',${col}) ELSE ${col} END` : col;
  }).join(",")})`;
}

function relations(selected, pg, hasAutoPay, mode) {
  const seconds = pg ? "EXTRACT(EPOCH FROM (r.occurred_at-i.occurred_at))" : "(julianday(r.occurred_at)-julianday(i.occurred_at))*86400";
  const memo = `COALESCE(' (' || r.notes || ')', '')`;
  const suffix = `(' chuyển sang' || ${memo})`;
  const pocketLength = `(length(i.notes)-3-length(${suffix}))`;
  const prefix = `('Rút ' || substr(i.notes,4,CASE WHEN ${pocketLength}>0 THEN ${pocketLength} ELSE 0 END) || ' -> ')`;
  return `selected AS (SELECT * FROM public.transactions WHERE id IN (${selected})),
    targets AS (SELECT id FROM selected UNION
      SELECT h.id FROM selected r JOIN public.transactions h ON ${durable("r", "h")}),
    members AS (SELECT t.* FROM public.transactions t JOIN targets ON targets.id=t.id),
    legacy AS (
      SELECT r.id AS root, i.id AS credit, o.id AS debit,
        CASE WHEN substr(i.notes,length(i.notes)-length(${suffix})+1)=${suffix}
          AND substr(o.notes,1,length(${prefix}))=${prefix}
          AND substr(o.notes,length(o.notes)-length(${memo})+1)=${memo}
          THEN 'legacy' ELSE 'suspect' END AS kind, p.parent_id, r.account_id
      FROM public.transactions r JOIN public.transactions i ON i.account_id=r.account_id AND i.amount=r.amount
        AND i.type='income' AND i.notes LIKE 'Từ % chuyển sang%' AND i.notes NOT LIKE '%[txn:%]'
        AND ABS((${seconds})-1)<0.001
      JOIN public.transactions o ON o.occurred_at=i.occurred_at AND o.amount=i.amount
        AND o.type='expense' AND o.notes LIKE 'Rút % -> %' AND o.notes NOT LIKE '%[txn:%]'
      LEFT JOIN public.accounts p ON p.id=o.account_id
      WHERE r.type='expense' AND r.amount IN (SELECT amount FROM members)
        AND EXISTS (SELECT 1 FROM targets WHERE id IN (r.id,i.id,o.id))
    ),
    core_facts(kind,a,b,c) AS (
      SELECT 'row',CAST(t.id AS text),${version(pg, "t")},'' FROM public.transactions t JOIN targets ON targets.id=t.id
      UNION SELECT 'selected',CAST(id AS text),'','' FROM selected
      UNION SELECT 'strong',CAST(r.id AS text),CAST(h.id AS text),${cascadePolicy} FROM members r JOIN public.transactions h ON ${durable("r", "h")}
      UNION SELECT 'strong',CAST(r.id AS text),CAST(h.id AS text),${cascadePolicy} FROM members h JOIN public.transactions r ON ${durable("r", "h")}
    ),
    group_facts(kind,a,b,c) AS (
      SELECT 'helper',CAST(h.id AS text),'','' FROM members h WHERE ${marker("h")} OR ${derived("h")}
      UNION SELECT 'reciprocal',CAST(t.id AS text),CAST(l.id AS text),'' FROM members t JOIN public.transactions l
        ON l.id<>t.id AND t.from_account_id=l.account_id AND l.from_account_id=t.account_id
        AND l.amount=t.amount AND l.occurred_at=t.occurred_at
        ${mode === "update" ? "" : `WHERE NOT COALESCE(${marker("t")} OR ${derived("t")} OR ${marker("l")} OR ${derived("l")},false)`}
      ${hasAutoPay ? `UNION SELECT 'autopay',CAST(bank_out_txn_id AS text),CAST(card_in_txn_id AS text),'' FROM public.card_autopay_items
        WHERE CAST(bank_out_txn_id AS text) IN (SELECT CAST(id AS text) FROM targets)
           OR CAST(card_in_txn_id AS text) IN (SELECT CAST(id AS text) FROM targets)` : ""}
      UNION SELECT kind,CAST(root AS text),CAST(credit AS text),CAST(debit AS text) FROM legacy
        WHERE kind='legacy' OR parent_id=account_id
    ), facts(kind,a,b,c) AS (SELECT * FROM core_facts UNION SELECT * FROM group_facts)`;
}

function assertComplete(facts, update) {
  const selected = new Set(facts.filter(([k]) => k === "selected").map(([, id]) => id));
  const strong = facts.filter(([k]) => k === "strong");
  const exact = facts.filter(([k]) => k === "legacy").flatMap(([, ...ids]) => ids);
  const targets = facts.filter(([k]) => k === "row").map(([, id]) => id);
  if (new Set(exact).size !== exact.length || exact.some((id) => !selected.has(id)) ||
      facts.some(([k, ...ids]) => k === "suspect" && ids.some((id) => targets.includes(id) && !exact.includes(id)))) {
    throw new BridgeError("LEGACY_YIELD_REVIEW_REQUIRED", "Review all legacy yield legs and explicitly supply their UUIDs together.");
  }
  for (const [kind, a, b, policy] of facts) {
    if (["row", "selected", "suspect"].includes(kind)) continue;
    if (update) throw new BridgeError("LINKED_TRANSACTION_UPDATE_REJECTED", "Cannot edit a transfer/yield leg independently, including its notes.");
    if (kind === "legacy") continue;
    if (kind === "helper" && strong.filter(([, root, helper]) => helper === a && selected.has(root)).length === 1) continue;
    if (kind === "strong" && selected.has(a) && (policy === "cascade" ? targets.includes(b) : selected.has(b))) continue;
    if (kind === "autopay") throw new BridgeError("LINKED_TRANSACTION_DELETE_REJECTED", "Cannot delete a recorded Auto-Pay receipt without reversing its paid statement.");
    if (kind === "reciprocal" && selected.has(a) && selected.has(b)) continue;
    throw new BridgeError("LINKED_TRANSACTION_DELETE_REJECTED", "Review the linked group and include its root; no partial delete is allowed.");
  }
}

export function createMutationGuard({ queryPrimary, getDbBackend }) {
  async function read(env, ids, mode = "delete") {
    const pg = getDbBackend(env) === "postgres";
    // AutoPay tables are optional on legacy recovery databases. Never create them here.
    const hasAutoPay = !pg || (await queryPrimary(env, "SELECT to_regclass('public.card_autopay_items') AS name"))[0].name != null;
    const refs = ids.map((_, i) => `$${i + 1}::uuid`).join(",");
    const extras = mode === "update" ? `t.final_price,t.from_account_id,t.account_id,t.person_id,
      t.shop_id,s.name AS shop_name,a.type AS account_type,a.billing_day,fa.name AS target_account_name,cat.name AS category_name`
      : `t.from_account_id,t.account_id,t.person_id,${mode === "batch" ? "t.final_price," : ""}s.name AS shop_name`;
    const rows = await queryPrimary(env, `WITH ${relations(refs, pg, hasAutoPay, mode)}
      SELECT f.kind,f.a,f.b,f.c,t.id,t.type,t.subtype,t.occurred_at,t.notes,t.amount,t.shop_source,
        t.cashback_share_percent,t.cashback_share_fixed,
        COALESCE(t.is_sync_sheet,true) AS is_sync_sheet,COALESCE(t.recon_status,'unreconciled') AS recon_status,
        t.reconciled_at,t.reconciled_by,t.recon_checkpoint_id,t.debt_cycle_tag,t.persisted_cycle_tag,
        a.name AS account_name,p.name AS person_name,${extras}
      FROM facts f LEFT JOIN public.transactions t ON f.kind='row' AND t.id=f.a::uuid
      LEFT JOIN public.accounts a ON a.id=t.account_id LEFT JOIN public.accounts fa ON fa.id=t.from_account_id
      LEFT JOIN public.people p ON p.id=t.person_id LEFT JOIN public.categories cat ON cat.id=t.category_id
      LEFT JOIN public.shops s ON s.id=t.shop_id ORDER BY f.kind,f.a,f.b,f.c`, ids);
    const facts = rows.map(({ kind, a, b, c }) => [kind, a, b, c]);
    assertComplete(facts, mode === "update");
    return { rows: rows.filter((r) => r.kind === "row").map(({ kind, a, b, c, ...row }) => row),
      review: { facts, hasAutoPay, mode } };
  }

  function predicate(env, review, params, overrideLock) {
    const pg = getDbBackend(env) === "postgres";
    const ref = `$${params.push(JSON.stringify(review.facts))}`;
    const expected = pg ? `SELECT v->>0,v->>1,v->>2,v->>3 FROM jsonb_array_elements(${ref}::jsonb) v`
      : `SELECT ${[0, 1, 2, 3].map((i) => `json_extract(value,'$[${i}]')`).join(",")} FROM json_each(${ref})`;
    const selected = "SELECT a::uuid FROM expected WHERE kind='selected'";
    // Uncorrelated IN builds one approved set before deleting any member (including on SQLite).
    return `id IN (WITH expected(kind,a,b,c) AS (${expected}), ${relations(selected, pg, review.hasAutoPay, review.mode)}
      SELECT id FROM targets
      WHERE NOT EXISTS (SELECT * FROM expected EXCEPT SELECT * FROM facts)
        AND NOT EXISTS (SELECT * FROM facts EXCEPT SELECT * FROM expected)
        ${overrideLock === true ? "" : "AND NOT EXISTS (SELECT 1 FROM members WHERE recon_status='locked')"}
        ${pg && !review.hasAutoPay ? "AND to_regclass('public.card_autopay_items') IS NULL" : ""})`;
  }
  // PostgreSQL rechecks the outer tuple after waiting for a concurrent writer. An uncorrelated
  // subquery alone would still contain the statement's original snapshot. SQLite serializes writers.
  function outerUpdateVersion(env, review, params) {
    return getDbBackend(env) === "postgres" ? `AND ${version(true, "transactions")}=$${params.push(review.facts.find(([k]) => k === "row")[2])}` : "";
  }
  return { read, predicate, outerUpdateVersion };
}
