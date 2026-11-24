/**
 * Purpose: Distinguish a rejected write from a lost database acknowledgement.
 * Owns: Failure classification at the adapter dispatch boundary.
 * Dependencies: None.
 * Invariants: Unknown transport/protocol failures after dispatch are never proof of rollback.
 */
const rejectedSqlite = /^SQLITE_(?:CONSTRAINT(?:_\w+)?|ERROR|MISMATCH|RANGE|READONLY|AUTH|TOOBIG|BUSY|LOCKED)$/;

function rejected(error) {
  // libSQL, node:sqlite (local D1), or D1's serialized SQLite result code.
  if (rejectedSqlite.test(error?.code) || error?.code === "SQL_INPUT_ERROR") return true;
  if (error?.code === "ERR_SQLITE_ERROR" && [1, 5, 6, 8, 18, 19, 20, 23, 25].includes(error.errcode & 255)) return true;
  const d1Code = /^D1_ERROR:[\s\S]*:\s*(SQLITE_\w+)$/.exec(error?.message)?.[1];
  return rejectedSqlite.test(d1Code) || error?.databaseRejected === true;
}

export async function dispatch(write, operation) {
  try {
    return await operation();
  } catch (error) {
    if (!write || rejected(error)) throw error;
    throw Object.assign(new Error(String(error?.message || error), { cause: error }), { writeOutcomeUnknown: true });
  }
}
