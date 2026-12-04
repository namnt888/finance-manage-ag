/**
 * Purpose: Single source of truth for the Worker's externally visible version identifiers.
 * Owns: BRIDGE_VERSION, SCHEMA_VERSION, MIGRATION_VERSION and the frozen VERSION_INFO snapshot.
 * Dependencies: none.
 * Invariants:
 *  - These values appear in MCP headers (X-Finance-*-Version), serverInfo, ping/health payloads and connector
 *    caches; a refactor must keep them byte-identical.
 *  - BRIDGE_VERSION changes only with an approved behaviour release, SCHEMA_VERSION only with a DB migration.
 *  - A module-layout version, if ever added, is diagnostic metadata only and must never reach MCP responses.
 */

/** Worker/MCP capability release identifier (YYYY.MM.DD.N). */
export const BRIDGE_VERSION = "2026.12.04.1";

/** Expected database schema release identifier; reported by health/status tools. */
export const SCHEMA_VERSION = "2026.12.04.1";

/** Latest additive migration the Worker expects to find applied. */
export const MIGRATION_VERSION = "20_add_autopay_settlement_stage";

/** Frozen diagnostic snapshot of the identifiers above. Read-only, no I/O. */
export const VERSION_INFO = Object.freeze({
  bridge_version: BRIDGE_VERSION,
  schema_version: SCHEMA_VERSION,
  migration_version: MIGRATION_VERSION,
});
