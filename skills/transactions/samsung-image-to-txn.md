---
name: samsung-image-to-txn
description: Parse banking app screenshots, VietQR receipts, or notification captures (from Samsung Modes & Routines, Telegram, or local chat) into structured transactions and submit to Live DB (Turso).
triggers:
  - /image-txn
  - parse ảnh giao dịch
  - chụp màn hình bank
---

# Skill: Banking Screenshot / OCR to Transaction (`samsung-image-to-txn`)

## 1. Extraction Schema
From the banking screenshot or notification image, extract:
- `amount`: Numeric VND (strip `.`, `,`, `VND`, `đ`).
- `type`: `expense` (payment/debit), `income` (credit/received), or `transfer`.
- `account`: Match card digits or bank logo against `accounts/cards/_INDEX.md` and `accounts/banks/_INDEX.md`.
- `occurred_at`: Timestamp shown on receipt (convert to ISO `+07:00`).
- `shop` / `note`: Merchant name and transfer description.
- `person`: Detect if transfer description or recipient matches `people/_INDEX.md`.

## 2. Execution
- If confidence >= 90% and user requested immediate submit, call `python3 scripts/neon_cli.py submit-txn ...`.
- Otherwise, show the parsed preview table and ask for 1-click confirmation.
