# Reconciliation Report Template

After reconciliation is complete, the agent generates a report following this format:

---

## Reconciliation Report: {Account Name} — Cycle {YYYY-MM}

### Statement Info

| Field | Value |
|-------|-------|
| Account | {account name} |
| Cycle | {YYYY-MM} |
| Period | {start} – {end} |
| Statement Txns | {N} |
| Statement Amount (debit) | {total debits} |
| Statement Amount (credit) | {total credits} |
| Statement Fees | {total fees} |

### DB Info

| Field | Value |
|-------|-------|
| DB Txns (this cycle) | {M} |
| DB Expenses | {total expense amount} |
| DB Income | {total income amount} |

### Match Results

| Status | Count | Amount |
|--------|-------|--------|
| Matched | {n} | {total} |
| Missing from DB | {n} | {total} |
| Extra in DB | {n} | {total} |
| Fee (not tracked) | {n} | {total} |

### Matched Transactions

| # | Date | Description (Statement) | Amount | DB Transaction ID |
|---|------|------------------------|--------|--------------------|
| 1 | {date} | {desc} | {amount} | {uuid} |

### Split Bill Matches (1 statement line = N child txns)

| # | Date | Description (Statement) | Statement Amount | Child Txn IDs (sum) | Σ Children |
|---|------|------------------------|------------------|---------------------|------------|
| 1 | {date} | {desc} | {amount} | {uuid1, uuid2} | {sum} |

### Missing from DB (need to create)

| # | Date | Description | Amount | Type | Action |
|---|------|-------------|--------|------|--------|
| 1 | {date} | {desc} | {amount} | debit/credit | Create txn? [Y/N] |

### Extra in DB (not on statement)

| # | Date | Notes | Amount | Type | Action |
|---|------|-------|--------|------|--------|
| 1 | {date} | {notes} | {amount} | expense/income | Keep/Move/Delete? |

### Cycle Mismatch (potential moves)

| # | Current Cycle | Amount | Notes | Suggested Cycle |
|---|---------------|--------|-------|-----------------|
| 1 | {YYYY-MM} | {amount} | {notes} | {YYYY-MM} |

### Fee Tracking

| # | Date | Fee Description | Amount | Create as expense? |
|---|------|----------------|--------|-------------------|
| 1 | {date} | {desc} | {amount} | [Y/N] |

### Actions Taken

| # | Action | Details | Result |
|---|--------|---------|--------|
| 1 | Created txn | {amount} {type} on {account} | ✅ {txn_id} |
| 2 | Moved cycle | {txn_id} from {old} to {new} | ✅ |
| 3 | Skipped fee | {desc} | ⏭️ |

### Final Balance Check

- Statement closing: {amount}
- DB calculated: {amount}
- Difference: {amount}
- Status: {MATCHED / MISMATCHED by {amount}}
