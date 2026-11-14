# Prompt: Parse Bank Statement PDF → Markdown

Paste this prompt + upload the bank statement PDF to any AI (Claude, ChatGPT, Gemini...).

---

Convert the uploaded bank statement PDF into this EXACT markdown format. Do NOT skip any transaction. Do NOT summarize. Do NOT add commentary.

## Format

```
# STATEMENT: {BANK_NAME}

Account: {card/holder name (****last 4 digits)}
Cycle: {YYYY-MM}
Period: {dd/mm/yyyy} – {dd/mm/yyyy}
Opening Balance: {amount}
Closing Balance: {amount}

## Transactions

| # | Date | Description | Amount | Type |
|---|------|-------------|--------|------|
| 1 | {dd/mm} | {original text from PDF} | {unsigned amount} | credit |

## Fees

| # | Date | Description | Amount | Type |
|---|------|-------------|--------|------|
| 1 | {dd/mm} | {fee text} | {unsigned amount} | {annual_fee|fx_fee|service_fee|late_fee|other_fee} |

## Summary

- Total Credits: {sum}
- Total Debits: {sum}
- Total Fees: {sum}
- Transaction Count: {N}
- Fee Count: {M}
```

## Rules

1. Amount: Always positive (unsigned). Dot `.` thousands separator: `1,500,000`
2. Type = `credit` (money IN) or `debit` (money OUT)
   - PDF "+"/"Credit"/"tindu" → credit
   - PDF "-"/"Debit"/"tinhno" → debit
3. Fees go in separate `## Fees` section. Types: annual_fee, fx_fee, service_fee, late_fee, other_fee
4. Description: keep original Vietnamese/English text from PDF, do NOT translate
5. Date: `dd/mm` only (year from Cycle header)
6. Count: every PDF row must appear. If 50 rows in PDF → 50 rows in output
7. Balance column: include only if PDF shows running balance, otherwise omit
8. Multiple accounts: separate `# STATEMENT:` block per account

## Example

```
# STATEMENT: VIB Credit Card

Account: VIB Super Card (****1234)
Cycle: 2026-08
Period: 01/08/2026 – 31/08/2026
Opening Balance: 26,003,937
Closing Balance: 31,037,816

## Transactions

| # | Date | Description | Amount | Type |
|---|------|-------------|--------|------|
| 1 | 01/08 | SHOPEE 8.8 SUPER SALE | 250,000 | debit |
| 2 | 01/08 | PHI NAM DUONG THE | 500,000 | debit |
| 3 | 02/08 | LOTTE MART HA NOI | 1,850,000 | debit |
| 4 | 03/08 | PAYMENT - VIB BANK | 5,033,879 | credit |
| 5 | 05/08 | GUU VIET NAM | 320,000 | debit |
| 6 | 07/08 | TIEN LAI THANG 07 | 11,126 | credit |
| 7 | 10/08 | ACB - TRANSFER FROM SAVINGS | 2,137,000 | credit |
| 8 | 12/08 | SHOPEE PAY | 189,000 | debit |
| 9 | 15/08 | PHI GIAO DICH NGOAI TE | 11,000 | debit |
| 10 | 18/08 | COFFEE HOUSE | 120,000 | debit |
| 11 | 20/08 | PAYMENT - VIB BANK | 10,563,325 | credit |
| 12 | 20/08 | PAYMENT - VIB BANK | 1,357,528 | credit |
| 13 | 22/08 | NGUYEN HOANG TAI | 450,000 | debit |
| 14 | 28/08 | ANNI shop | 280,000 | debit |
| 15 | 30/08 | TIEN LAI THANG 08 | 12,450 | credit |

## Fees

| # | Date | Description | Amount | Type |
|---|------|-------------|--------|------|
| 1 | 01/08 | PHI NAM DUONG THE | 500,000 | annual_fee |
| 2 | 15/08 | PHI GIAO DICH NGOAI TE | 11,000 | fx_fee |
| 3 | 30/08 | PHI QUAN LY THANG 08 | 30,000 | service_fee |

## Summary

- Total Credits: 19,101,808
- Total Debits: 4,709,000
- Total Fees: 541,000
- Transaction Count: 15
- Fee Count: 3
```

## Output

Save as `{bank-name}-{cycle}.md` (e.g. `vib-super-card-2026-08.md`).
