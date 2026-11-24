/**
 * Purpose: Persist Telegram conversation and approval state.
 * Owns: Session JSON decoding, load and save.
 * Dependencies: Injected database query adapter.
 * Invariants: Signed pending-action persistence errors are propagated; financial ledger SQL is not owned here.
 */
export function createTelegramSessions({ queryNeon, queryPrimary }) {
  function parseJsonColumn(value, fallback = null) {
    if (value === null || value === undefined || value === "") return fallback;
    if (typeof value === "string") {
      try {
        return JSON.parse(value);
      } catch {
        return fallback;
      }
    }
    return value;
  }

  async function loadTgSession(env, chatId) {
    try {
      const rows = await queryNeon(
        env,
        `SELECT history, pending_action FROM public.telegram_sessions WHERE chat_id = $1 LIMIT 1`,
        [String(chatId)]
      );
      if (!rows.length) return { history: [], pending_action: null };
      const parsedHistory = parseJsonColumn(rows[0].history, []);
      const parsedPending = parseJsonColumn(rows[0].pending_action, null);
      return {
        history: Array.isArray(parsedHistory) ? parsedHistory : [],
        pending_action: parsedPending && typeof parsedPending === "object" ? parsedPending : null,
      };
    } catch (e) {
      return { history: [], pending_action: null };
    }
  }

  async function saveTgSession(env, chatId, history, pendingAction) {
    try {
      const trimmed = (Array.isArray(history) ? history : []).slice(-8);
      await queryNeon(
        env,
        `INSERT INTO public.telegram_sessions (chat_id, history, pending_action, updated_at)
       VALUES ($1, $2::jsonb, $3::jsonb, now())
       ON CONFLICT (chat_id) DO UPDATE SET
         history = EXCLUDED.history,
         pending_action = EXCLUDED.pending_action,
         updated_at = now()`,
        [String(chatId), JSON.stringify(trimmed), pendingAction ? JSON.stringify(pendingAction) : null]
      );
    } catch (error) {
      if (pendingAction?.fingerprint) throw error;
    }
  }
  function getRecentChatRows(env) {
    return queryPrimary(env, "SELECT chat_id FROM public.telegram_sessions ORDER BY updated_at DESC LIMIT 1");
  }

  return { loadTgSession, saveTgSession, getRecentChatRows };
}
