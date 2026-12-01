/**
 * Purpose: Identify legacy-compatible yield pockets.
 * Owns: The account role predicate shared by reads and writes.
 * Dependencies: None.
 * Invariants: A bank/savings child is a yield pocket; account types remain unchanged.
 */
export function isYieldPocket(account) {
  return account.parent_id != null && (account.type === "bank" || account.type === "savings");
}
