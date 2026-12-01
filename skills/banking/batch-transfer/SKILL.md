---
name: batch-transfer
description: Universal Batch Transfer workflow (/batch) for MBB, VIB, and any new bank .xlsx template. Supports Direct Card Pay vs Linked Bank Waiting Clear (BATCH_CLEARING_ID).
triggers:
  - /batch
  - batch transfer
  - tạo file batch
  - xuất excel batch
---

# Skill: Universal Batch Transfer (`batch-transfer`)

## 1. Core Architecture & 2-Way Clearing Rules
- **Source Templates:** `batches/templates/mbb.xlsx`, `batches/templates/vib.xlsx`, or any new `<bank>.xlsx` registered in `batches/templates/_TEMPLATE_SCHEMAS.md`.
- **Two Transfer Modes (`v_batch_pending_clear`):**
  1. **`DIRECT_CARD_PAY` (`cleared_account_id IS NULL`):** Money transfers directly into the credit card account (`target_account_id`) and immediately restores card `available_balance`.
  2. **`LINKED_BANK_WAIT_DEBIT` (`cleared_account_id IS NOT NULL`):** Money transfers into the card's linked bank account (e.g. MSB / Shinhan / Techcombank) and waits for the bank's auto-debit date to clear the credit card balance.
- **Invariant `BATCH_CLEARING_ID`:** `88888888-9999-9999-9999-888888888888`.

## 2. Workflows

### A. Generate Batch Excel from User Prompt (`/batch`)
When the user provides a list of cards/amounts or asks to export a batch for `MBB` or `VIB`:
1. **Option 1 — From JSON items (Quick Fill):**
   Create a JSON array of items or pass directly to `scripts/batch_xlsx.py`:
   ```bash
   python3 scripts/batch_xlsx.py generate \
     --bank VIB \
     --items-json '[{"receiver_name":"NGUYEN THANH NAM","bank_number":"0389191959","bank_code":"SHBVN","amount":15000000,"note":"Shinhan Supreme Nov2026"}]' \
     --output batches/exports/VIB_Batch_Nov2026.xlsx
   ```
2. **Option 2 — From Live DB (Turso) Batch (`--batch-id` or `--latest-batch`):**
   ```bash
   python3 scripts/batch_xlsx.py generate --bank MBB --latest-batch
   ```

### B. Onboard a Brand-New Bank Excel Template (Any Structure)
If the user drops a new `.xlsx` file (e.g., `batches/templates/tcb.xlsx` or `vcb.xlsx`) with a completely different layout:
1. Run the zero-dependency inspector:
   ```bash
   python3 scripts/batch_xlsx.py inspect batches/templates/<new_bank>.xlsx
   ```
2. Review the auto-detected `header_row`, `start_row`, `existing_sample_rows`, and `columns` (`index`, `bank_number`, `receiver_name`, `mapped_bank_name`, `amount`, `note`).
3. Append the schema documentation to `batches/templates/_TEMPLATE_SCHEMAS.md` and update `bank_mappings` on Live DB (Turso) if the new template has a custom bank dropdown sheet.
