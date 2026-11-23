# Phase 1 — Impact Checklist

## Moved symbols

For every moved function:

- [ ] callers identified
- [ ] imports updated
- [ ] circular dependency check passed
- [ ] old definition removed
- [ ] unit/characterization test exists
- [ ] comment header records purpose/inputs/side effects/invariants

## MCP impact

- [ ] tool count unchanged
- [ ] required names unchanged
- [ ] registry fingerprint unchanged
- [ ] initialize/serverInfo unchanged
- [ ] read/write/simulate facade behavior unchanged
- [ ] Cache-Control and version headers unchanged

## Database impact

- [ ] Turso query path unchanged
- [ ] D1 read fallback unchanged
- [ ] writes fail closed on fallback
- [ ] timeout/cancellation behavior unchanged
- [ ] runtime diagnostics retain active database and last error

## OAuth/security impact

- [ ] protected-resource discovery unchanged
- [ ] authorization/token endpoints unchanged
- [ ] PKCE and signed-code verification covered
- [ ] bearer/token matching preserves exact header support
- [ ] no credentials added to source/docs/output

## Telegram impact

- [ ] slash fast paths still bypass AI providers
- [ ] callback routing unchanged
- [ ] provider outage fallback remains compact
- [ ] simulator does not call real Telegram

## GitHub Actions/workflow impact

- [ ] Worker test command still resolves modules
- [ ] deploy workflows use the composition root successfully
- [ ] backup/scheduled workflows unaffected
- [ ] no path-based workflow assumption was broken

## Data safety

- [ ] test data is local D1 or approved fixture only
- [ ] all temporary test rows cleaned
- [ ] no live Turso transaction created
- [ ] no local snapshot or `.env.local` committed
