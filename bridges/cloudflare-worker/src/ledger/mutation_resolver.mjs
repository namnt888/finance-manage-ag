/**
 * Purpose: Resolve mutation selectors to posted transaction IDs.
 * Owns: Direct ID, smart lookup, ambiguous/empty candidate results.
 * Dependencies: Injected read and text normalization.
 * Invariants: Read-only; does not choose an arbitrary ambiguous candidate.
 */
export function createMutationResolver({ queryNeon, foldVietnameseText }) {
  async function resolveTransactionForMutation(env, args = {}) {
    const rawId = String(args.txn_id || args.transaction_id || "").trim();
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
    const shopFilter = args.shop_name || args.shop_id || args.shop_source;
    if (args.shop_id) {
      const ref = add(String(args.shop_id).trim());
      predicates.push(`t.shop_id = ${ref}`);
    } else if (shopFilter) {
      const ref = add(`%${String(shopFilter).trim()}%`);
      predicates.push(`(LOWER(COALESCE(s.name, '')) LIKE LOWER(${ref})
        OR LOWER(COALESCE(t.shop_source, '')) LIKE LOWER(${ref}))`);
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

  return resolveTransactionForMutation;
}
