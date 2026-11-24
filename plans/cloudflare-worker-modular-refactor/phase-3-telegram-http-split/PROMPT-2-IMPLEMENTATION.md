# Prompt 2 — Phase 3 Implementation

```text
Bạn là Senior Worker Transport Refactoring Engineer.

Thực thi Phase 3:
- Branch: refactor/phase-3-telegram-http-split từ main mới nhất
- Spec: plans/cloudflare-worker-modular-refactor/phase-3-telegram-http-split/README.md
- Tests: TEST-MATRIX.md
- Impact: IMPACT-CHECKLIST.md
- Completion: DONE.md

Phạm vi:
- extract Telegram client/session/formatters/fast paths/approvals/callbacks/agent providers/router
- extract HTTP routes: Telegram, Samsung, MCP, OAuth, REST ledger, snapshot/settings, OpenAPI
- giữ index.js là composition + dispatch

Invariants:
1. Deterministic slash paths gọi 0 AI provider.
2. Telegram webhook secret + authorized chat là bắt buộc.
3. Callback destructive phải bind approval ID/fingerprint/expiry/current pending action.
4. Samsung signed draft giữ nguyên.
5. Routes không chứa financial SQL; chỉ gọi service/repository.
6. MCP 46 tools, fingerprints, headers, OAuth/response shapes không đổi.
7. Provider errors compact; không leak raw body/headers.
8. Confirm/authorization/timeout semantics không đổi.

Verification:
- full suite
- Telegram fixture matrix
- MCP simulator all/autopay_batch
- MCP handshake chain
- OAuth discovery/PKCE
- local Wrangler read-only smoke
- Wrangler dry-run
- architecture/import/route impact
- Live Turso writes = 0

Review:
1. Open/update PR.
2. Run independent read-only code-review agent on full diff.
3. Fix every P0/P1.
4. Rerun full matrix.
5. Merge only on APPROVE/no significant issues.
6. No production deploy.

Completion:
- Fill DONE.md, TEST-MATRIX.md, IMPACT-CHECKLIST.md.
- Commit/push.
- Merge main and report merge commit, test totals, review and line-count delta.
```
