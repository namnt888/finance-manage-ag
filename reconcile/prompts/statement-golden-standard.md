# Golden Standard: Bank Statement Markdown Format

This document serves as the ground truth format reference for the Mistral Bank Statement Parsing Agent.
When parsing any bank statement PDF, your output must match this exact document structure.

---

# STATEMENT: MB Bank

Account: JCB MB Platinum (****4198)
Cycle: 2026-08
Period: 09/07/2026 – 08/08/2026
Opening Balance: 5,550,974
Closing Balance: 8,083,934

## Transactions

| # | Date | Description | Amount | Type |
|---|------|-------------|--------|------|
| 1 | 07/07 | Purchase VNM HA NOI SHOPEEPAY | 110,940 | debit |
| 2 | 07/07 | Purchase VNM HA NOI SHOPEEPAY | 181,410 | debit |
| 3 | 07/07 | Purchase VNM HA NOI SHOPEEPAY | 312,128 | debit |
| 4 | 07/07 | GD Hoan tra: Credit VNM HA NOI SHOPEEPAY | 278,436 | credit |
| 5 | 09/07 | Purchase HKG CAUSEWAY BAY TIKTOK SHOP SELLER | 185,384 | debit |
| 6 | 15/07 | Purchase VNM HA NOI SHOPEEPAY | 278,436 | debit |
| 7 | 24/07 | Payment I5xJMmle5699 | 4,536,578 | credit |
| 8 | 03/08 | Purchase Thanh toan ELECTRIC So PE16000085315 | 107,136 | debit |

## Fees

| # | Date | Description | Amount | Type |
|---|------|-------------|--------|------|
| 1 | 09/07 | Purchase HKG CAUSEWAY BAY TIKTOK SHOP SELLER | 2,035 | fx_fee |
| 2 | 08/08 | Tong lai trong ky / Total Interest of the Cycle | 83,252 | service_fee |

## Summary

- Total Credits: 4,815,014
- Total Debits: 1,175,434
- Total Fees: 85,287
- Transaction Count: 8
- Fee Count: 2

---

## Key Format Constraints

1. **Section Headers**:
   - Level 1: `# STATEMENT: {BANK_NAME}`
   - Metadata rows: `Account`, `Cycle`, `Period`, `Opening Balance`, `Closing Balance`
   - Level 2 sections: `## Transactions`, `## Fees`, `## Summary`
2. **Transaction Types**:
   - `debit`: Spending, payment out, purchase, charges.
   - `credit`: Refund (hoàn tiền), bill repayment / payment received into card.
3. **Fee Types**:
   - `annual_fee`: Phí thường niên.
   - `fx_fee`: Phí giao dịch quốc tế / chuyển đổi ngoại tệ.
   - `service_fee`: Lãi vay trong kỳ, phí SMS, phí quản lý.
   - `late_fee`: Phí phạt chậm thanh toán.
   - `other_fee`: Các loại phí khác.
4. **Dates**:
   - Header period: `DD/MM/YYYY – DD/MM/YYYY`
   - Table date: `DD/MM`
5. **Cycle vs Debt Rule**:
   - Header `Cycle: YYYY-MM` is strictly the **Card Billing Cycle** (`persisted_cycle_tag`), determined by statement period / card billing day.
   - It is **NOT** a person debt cycle tag (`debt_cycle_tag`). Never add debt tags into statement markdown.
