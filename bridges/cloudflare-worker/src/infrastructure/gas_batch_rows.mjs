/**
 * Purpose: Project explicit legacy Sheet row identities into the batch sync contract.
 * Owns: Stable synthetic row metadata for unkeyed draft-row pruning.
 * Dependencies: None.
 * Invariants: These rows are marked archived and can only flow through prune-only handling.
 */
export function mapManualBatchSheetRows(items, cycleMonth, bankTag) {
  return items.map((item, index) => {
    const cycleId = String(item.cycle_id || `manual-${index + 1}`).trim();
    const cardId = String(item.card_account_id || `row-${index + 1}`).trim();
    return {
      cycle_id: cycleId,
      cluster_key: item.cluster_key || "",
      cycle_month: cycleMonth,
      item_id: item.item_id || `manual-row-${index + 1}`,
      card_account_id: cardId,
      cluster_name: item.cluster_name || "Sheet draft row",
      source_bank_name: "",
      card_name: item.card_name || "Sheet draft row",
      export_bank: bankTag,
      receiver_name: item.receiver_name || "",
      account_number: String(item.account_number || ""),
      bank_name: "",
      mapped_bank_name: "",
      bank_id: "",
      amount: Math.round(Number(item.amount || 0)),
      memo: String(item.memo || ""),
      status: "ARCHIVED",
      paid_in_month: 0,
      item_status: "archived",
      txn_uuid: "",
      row_key: item.row_key || `${cycleId}:${cardId}`,
    };
  });
}