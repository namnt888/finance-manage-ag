# Phase 5D — Context Prompt

```text
Read and understand this repository before implementing Phase 5D:
- AGENTS.md
- CLAUDE.md
- skills/_INDEX.md
- HANDOVER-MEMORY.md
- plans/cloudflare-worker-modular-refactor/phase-5d-obsidian-volunteer-cashback/PLAN.md
- the current git diff and branch status

Rules:
- Turso/libSQL is primary; writes fail closed away from Turso.
- Never print .env.local or credentials.
- Never commit directly to main.
- Keep Live DB writes behind confirm=false preview then confirm=true approval.
- Work only on feat/obsidian-volunteer-cashback.
- Preserve existing 46-tool contract unless the 5D plan deliberately updates the registry and tests.
- Do not modify the unrelated dashboards/_data/neon_snapshot.json dirty file.
- Reproduce existing module boundaries and run pnpm test plus Wrangler dry-run.

Report the exact baseline, existing Volunteer implementation, target files, and any scope ambiguity before editing.
```
