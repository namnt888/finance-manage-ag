/**
 * Purpose: Reference-data lookups for MCP (get_finance_categories, get_finance_shops, get_finance_aliases).
 * Owns: category/shop/alias listing queries with usage counts.
 * Dependencies: analytics/common.mjs; injected queryNeon.
 * Invariants: read-only; partial filters are case-insensitive LIKE; limits are clamped, never rejected; usage counts
 *             consider posted transactions only.
 */
import { CURRENCY, DEFAULT_EXCLUDED_CATEGORY_CODES, intArg, num } from "./common.mjs";

export function createCatalogReads({ queryNeon }) {
  /**
   * get_finance_categories. Filters: category_name (partial name or code), include_inactive (default false).
   * Pagination: limit 1–500 (default 200), ordered by usage then name. Aggregation owner: database. Side effects: none.
   */
  async function categories(env, args) {
    const limit = intArg(args.limit, 200, 1, 500);
    const params = [];
    const where = [];
    if (args.category_name) {
      params.push(`%${String(args.category_name).trim()}%`);
      where.push(`(LOWER(c.name) LIKE LOWER($${params.length}) OR LOWER(COALESCE(c.code, '')) LIKE LOWER($${params.length}))`);
    }
    if (args.include_inactive !== true) where.push("COALESCE(c.is_active, 1) = 1");
    params.push(limit);
    const rows = await queryNeon(
      env,
      `SELECT c.id, c.code, c.name, c.type, c.parent_id, c.is_active, c.mcc,
              COUNT(t.id) AS transaction_count,
              MAX(t.occurred_at) AS last_used_at
       FROM public.categories c
       LEFT JOIN public.transactions t ON t.category_id = c.id AND t.status = 'posted'
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       GROUP BY c.id, c.code, c.name, c.type, c.parent_id, c.is_active, c.mcc
       ORDER BY transaction_count DESC, c.name ASC
       LIMIT $${params.length}`,
      params
    );
    return {
      count: rows.length,
      default_analytics_excluded_codes: DEFAULT_EXCLUDED_CATEGORY_CODES,
      categories: rows.map((row) => ({ ...row, transaction_count: Number(row.transaction_count || 0) })),
    };
  }

  /**
   * get_finance_shops. Filter: shop_name (partial, applied to shops and free-text shop_source). Pagination: limit 1–500
   * (default 100) per list. Aggregation owner: database. Side effects: none.
   */
  async function shops(env, args) {
    const limit = intArg(args.limit, 100, 1, 500);
    const filter = args.shop_name ? `%${String(args.shop_name).trim()}%` : null;
    const shopParams = filter ? [filter, limit] : [limit];
    const sourceParams = filter ? [filter, limit] : [limit];
    const [shopRows, sourceRows] = await Promise.all([
      queryNeon(
        env,
        `SELECT s.id, s.name, s.is_active, COUNT(t.id) AS transaction_count, MAX(t.occurred_at) AS last_used_at
         FROM public.shops s
         LEFT JOIN public.transactions t ON t.shop_id = s.id AND t.status = 'posted'
         ${filter ? "WHERE LOWER(s.name) LIKE LOWER($1)" : ""}
         GROUP BY s.id, s.name, s.is_active
         ORDER BY transaction_count DESC, s.name ASC
         LIMIT $${shopParams.length}`,
        shopParams
      ),
      queryNeon(
        env,
        `SELECT TRIM(t.shop_source) AS shop_source, COUNT(*) AS transaction_count,
                SUM(t.amount) AS total_amount, MAX(t.occurred_at) AS last_used_at
         FROM public.transactions t
         WHERE t.status = 'posted' AND COALESCE(TRIM(t.shop_source), '') <> ''
         ${filter ? "AND LOWER(t.shop_source) LIKE LOWER($1)" : ""}
         GROUP BY TRIM(t.shop_source)
         ORDER BY transaction_count DESC
         LIMIT $${sourceParams.length}`,
        sourceParams
      ),
    ]);
    return {
      shops: shopRows.map((row) => ({ ...row, transaction_count: Number(row.transaction_count || 0) })),
      shop_sources: sourceRows.map((row) => ({
        ...row,
        transaction_count: Number(row.transaction_count || 0),
        total_amount: num(row.total_amount),
      })),
      currency: CURRENCY,
    };
  }

  /**
   * get_finance_aliases. Filters: alias (partial alias or target name), target_type (exact, lower-cased).
   * Pagination: limit 1–500 (default 200), ordered by alias. Side effects: none (writes use save_learned_alias).
   */
  async function aliases(env, args) {
    const limit = intArg(args.limit, 200, 1, 500);
    const params = [];
    const where = [];
    if (args.alias) {
      params.push(`%${String(args.alias).trim()}%`);
      where.push(`(LOWER(alias) LIKE LOWER($${params.length}) OR LOWER(target_name) LIKE LOWER($${params.length}))`);
    }
    if (args.target_type) {
      params.push(String(args.target_type).trim().toLowerCase());
      where.push(`LOWER(target_type) = $${params.length}`);
    }
    params.push(limit);
    const rows = await queryNeon(
      env,
      `SELECT alias, target_type, target_name, notes, updated_at
       FROM public.agent_aliases
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY alias ASC
       LIMIT $${params.length}`,
      params
    );
    return { count: rows.length, aliases: rows };
  }

  return { categories, shops, aliases };
}
