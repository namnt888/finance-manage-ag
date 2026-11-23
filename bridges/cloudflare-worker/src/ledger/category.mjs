/**
 * Purpose: Resolve the default ledger category.
 * Owns: inferCategoryName.
 * Dependencies: None.
 * Invariants: Pure; never queries or submits.
 */
export function inferCategoryName(parsed) {
  const explicit = parsed.category_name || parsed.category;
  if (explicit && String(explicit).trim()) return String(explicit).trim();
  const t = String(parsed.type || "expense").toLowerCase();
  const st = String(parsed.subtype || "").toLowerCase();
  const notes = String(parsed.notes || "");
  if (st === "repayment") return "Repayment";
  if (/hoàn tiền|refund/i.test(notes)) return "Refund";
  if (t === "transfer" || /chuyển|rút|internal transfer|pay .*sao kê/i.test(notes)) return "Internal Transfer";
  if (t === "income") {
    if (/lương|salary|salad\s*t\d+/i.test(notes)) return "Salary";
    return "Other Income";
  }
  if (/youtube|icloud|google one|tiền điện|tiền nước|internet|bill/i.test(notes)) return "Bills & Utilities";
  if (/ăn|uống|cơm|phở|bún|cafe|coffee|trà sữa|grabfood|shopeefood/i.test(notes)) return "Food & Dining";
  if (st === "lent") return "Withdraw";
  return "Uncategorized";
}
