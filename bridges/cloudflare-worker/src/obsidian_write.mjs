/**
 * Purpose: Dispatch guarded Obsidian Markdown upserts from MCP write transport.
 * Owns: Preview/commit payload binding and GitHub note settings.
 * Dependencies: obsidian_sync.mjs and runtime config only.
 * Invariants: confirm=true is the only commit gate; missing credentials fail before GitHub.
 */
import { buildObsidianNote, upsertObsidianMarkdownPage } from "./obsidian_sync.mjs";

export async function executeObsidianMarkdownUpsert(env, args, config, queryPrimary) {
  let input = { ...args };
  const entity = input.auto_generate_from_entity;
  if (entity?.entity_type && entity?.entity_id) {
    if (String(input.content || "").trim()) throw new Error("Do not pass content together with auto_generate_from_entity");
    const table = entity.entity_type === "shop" ? "shops" : entity.entity_type === "person" ? "people" : "accounts";
    const rows = await queryPrimary(env, `SELECT * FROM public.${table} WHERE id = $1 LIMIT 2`, [String(entity.entity_id).trim()]);
    if (!rows.length) throw new Error(`${entity.entity_type} not found: ${entity.entity_id}`);
    if (rows.length > 1) throw new Error(`${entity.entity_type} lookup is ambiguous: ${entity.entity_id}`);
    const record = rows[0];
    let parentAccountName = null;
    let repayAccountName = null;
    if (entity.entity_type === "account" && record.parent_id) {
      const parents = await queryPrimary(env, "SELECT name FROM public.accounts WHERE id = $1 LIMIT 1", [record.parent_id]);
      parentAccountName = parents[0]?.name || null;
    }
    if (entity.entity_type === "person" && record.repay_account_id) {
      const repay = await queryPrimary(env, "SELECT name FROM public.accounts WHERE id = $1 LIMIT 1", [record.repay_account_id]);
      repayAccountName = repay[0]?.name || null;
    }
    const note = buildObsidianNote({ resource: entity.entity_type, record, parentAccountName, repayAccountName });
    if (!note) throw new Error(`Cannot generate Obsidian page for ${entity.entity_type}`);
    input = { ...input, file_path: input.file_path || note.path, content: note.content };
  }
  if (!String(input.content || "").trim()) throw new Error("content is required unless auto_generate_from_entity is provided");
  return await upsertObsidianMarkdownPage(config.github(env), { ...input, confirm: input.confirm === true });
}
