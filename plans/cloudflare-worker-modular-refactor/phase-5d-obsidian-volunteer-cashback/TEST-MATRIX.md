# Phase 5D — Test Matrix

| ID | Scenario | Required result |
|---|---|---|
| 5D-A-1 | Obsidian preview new file | confirmation_required; no GitHub call/no DB write |
| 5D-A-2 | Obsidian confirm create/update | commit SHA, file_path, html_url |
| 5D-A-3 | Path traversal/absolute/disallowed extension | validation error; no GitHub call |
| 5D-A-4 | Missing GitHub token/repo | structured missing credential error |
| 5D-A-5 | create account confirm=true | DB row/audit plus matching Obsidian page |
| 5D-B-1 | update shop_id exact UUID | before/after preview; confirm required |
| 5D-B-2 | update shop_name exact match | resolves shop_id and shop_name |
| 5D-B-3 | unknown/ambiguous shop | structured not found/ambiguous error |
| 5D-B-4 | six Tuấn IDs | preview 6 individual changes, no live write until approval |
| 5D-B-5 | confirmed updates | real transaction UUIDs and one Tuấn/2026-11 sheet sync |
| 5D-C-1 | Shinhan installment 31,290,000, 2% | real=0, shared=625,800, volunteer cost=625,800 |
| 5D-C-2 | VIB installment | real cashback policy enabled; non-zero only from eligible view/rule |
| 5D-C-3 | Non-VIB installment | real cashback 0 |
| 5D-C-4 | lent with shared > real | is_volunteer_cashback=true |
| 5D-C-5 | savings offset break-even | live income rows feed offset; no mental hardcode |
| 5D-D-1 | Volunteer dashboard | KPI/detail/break-even render without live hardcoded totals |
| 5D-E-1 | MCP registry/fingerprints | fingerprint changed only by intentional approved tool contract |
| 5D-E-2 | Gemini Write allowlist | upsert and other writes remain explicit-confirm |
| 5D-E-3 | Live health/status | Turso connected/no fallback and Telegram readiness if applicable |
