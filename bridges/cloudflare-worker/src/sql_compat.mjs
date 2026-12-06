/** Purpose: Translate supported legacy SQL to SQLite; Owns: SQL and positional-parameter conversion.
 * Dependencies: None; Invariants: no SQL execution or database access.
 */
export function translatePgToSqlite(sql, params = []) {
  const outParams = [];
  let outSql = String(sql || "")
    .replace(/\bpublic\./gi, "")
    .replace(/::[a-z_]+(\[\])?/gi, "")
    .replace(/\bNULLS\s+LAST\b/gi, "")
    .replace(/\bILIKE\b/gi, "LIKE")
    .replace(/COALESCE\(([^,]+),\s*ARRAY\[\]\)/gi, "COALESCE($1, '')")
    .replace(/\btrue\b/gi, "1")
    .replace(/\bfalse\b/gi, "0")
    .replace(/to_char\(([^,]+?)\s+AT\s+TIME\s+ZONE\s+'Asia\/Ho_Chi_Minh',\s*'YYYY-MM-DD"T"HH24:MI:SS'\)/gi, "strftime('%Y-%m-%dT%H:%M:%S', datetime($1, '+7 hours'))")
    .replace(/to_char\(([^,]+?)\s+AT\s+TIME\s+ZONE\s+'Asia\/Ho_Chi_Minh',\s*'YYYY-MM-DD HH24:MI'\)/gi, "strftime('%Y-%m-%d %H:%M', datetime($1, '+7 hours'))")
    .replace(/to_char\(([^,]+?)\s+AT\s+TIME\s+ZONE\s+'Asia\/Ho_Chi_Minh',\s*'YYYY-MM-DD HH24:MI:SS'\)/gi, "strftime('%Y-%m-%d %H:%M:%S', datetime($1, '+7 hours'))")
    .replace(/to_char\(([^,]+?)\s+AT\s+TIME\s+ZONE\s+'Asia\/Ho_Chi_Minh',\s*'YYYY-MM'\)/gi, "strftime('%Y-%m', datetime($1, '+7 hours'))")
    .replace(/ABS\(EXTRACT\(EPOCH\s+FROM\s+\(([^-]+?)\s*-\s*(\$\d+)\)\)\)\s*<=\s*(\d+)/gi, "(ABS(julianday($1) - julianday($2)) * 86400 <= $3)")
    .replace(/array_agg\((?:DISTINCT\s+)?([^)]+?)\s+ORDER\s+BY\s+[^)]+\)/gi, "GROUP_CONCAT(DISTINCT $1)")
    .replace(/\bnow\(\)/gi, "datetime('now')")
    .replace(/\$\d+/g, (m) => {
      const idx = Number(m.slice(1)) - 1;
      const v = idx >= 0 && idx < params.length ? params[idx] : null;
      outParams.push(typeof v === "boolean" ? (v ? 1 : 0) : (v === undefined ? null : v));
      return "?";
    });
  return { sql: outSql, params: outParams };
}
