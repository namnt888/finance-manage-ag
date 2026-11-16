# Shinhan cards (shared limit 365) — đối soát 2026-11-16

Trạng thái: **ĐÃ KHÓA SỔ** — available = **16,612,625** = real, lệch **0**

## Cấu hình (không đổi)

| Account | id | parent_id | credit_limit | billing_day | due_day |
|---|---|---|---:|---:|---:|
| Shinhan Cashback 365 (parent) | `e0000000-0000-0000-0000-000000000102` | — | 103,200,000 | — | — |
| Shinhan Supreme | `435a79c3-7476-4789-acbc-284cbfd4e55b` | `...102` | NULL | 26 | 10 |

2 thẻ **chung 1 hạn mức** ⇒ dùng cột `available_balance` của view `v_account_available_balance`
(cột này family-aware: `root.credit_limit − family_expense + family_income`).
**Không dùng `own_balance`** — với Supreme nó vô nghĩa vì `credit_limit` NULL.

## Số liệu khóa sổ

```
family_expense  167,157,332
family_income    80,531,725
available = 103,200,000 − 167,157,332 + 80,531,725 = 16,612,625
real                                               16,612,625
lệch                                                        0
```

Dư nợ thực (debt) = 86,587,375.

## Đã nhập trong phiên này

| Ngày | Amount | Type | Category | Notes | txn id |
|---|---:|---|---|---|---|
| 11.11 | 4,025,000 | expense | Supermarket | Tâm T11 (person Tâm, `lent`, CB 2.3%) | `f57dab8c-cf5e-433b-adb5-f31d10eda623` |
| 24.10 | 329,100 | expense | Online Shopping | Mua Shopee | `e90590f1-0915-43e1-9351-189e9ce97347` |
| 24.10 | 198,660 | expense | Online Shopping | Mua Shopee | `3bd3f483-ea26-4ec0-99a0-875037077ba0` |
| 24.10 | 198,660 | expense | Online Shopping | Mua Shopee | `e4a44703-d2bb-434b-ae8e-82b3a7556f3c` |
| 26.10 | 69,000 | expense | Supermarket | Emart GV | `1413669c-f0c9-4ec1-a4e2-adf62a2ce8e7` |
| 26.10 | 77,600 | expense | Supermarket | Emart GV | `cd2ab404-63ed-413d-ba2b-c8265abdec30` |
| 26.10 | 38,232 | income | Create Initial | Điều chỉnh lệch hạn mức Shinhan 16.11 | `4d8a56be-5778-489f-a11e-84997c815b16` |

Trên TPBank: `1dd7b412-600a-4e42-80d6-4e615f9a42a8` — income 3,932,000, 14.11,
"Tâm Repay 14.11", person Tâm, `repayment`.

Đã sửa notes 3 txn sai nguồn (tiktok → Shopee): `bcdfea67-5587-4dd3-8080-387329667e9f`,
`2ec33ec6-2cd4-4b00-b522-dbf730d5b065`, `bc352766-faa2-4935-9475-be7c9ba1e64d`.
`120,650` "Đơn 4 - tiktok" (11.11) vẫn là TikTok, không phải Shopee.

## Số dư gốc của phép đối soát

- Trước phiên: DB 17,447,413 vs real 16,612,625 → **thiếu 834,788 chi tiêu**.
- Nhập 5 txn thật = 873,020 ⇒ vượt 38,232 ⇒ đã bù bằng 1 dòng `Create Initial` income 38,232.
- Nguồn gốc 834,788 chưa truy được ra sao kê; 5 txn trên là do user cung cấp, phần 38,232 là
  plug có chủ đích (giữ để khoá sổ, không phải chi tiêu thật).

## Verify lại sau này (chạy 1 lệnh)

```bash
python3 scripts/neon_cli.py sql "SELECT account_name, available_balance::bigint, effective_credit_limit::bigint
FROM public.v_account_available_balance
WHERE account_id IN ('e0000000-0000-0000-0000-000000000102','435a79c3-7476-4789-acbc-284cbfd4e55b')"
```

Mốc so sánh: **available = 16,612,625 tại 16.11.2026**.

## Nếu vài hôm nữa submit txn mới mà thấy lệch

Chênh lệch mới **phải giải thích được bằng txn phát sinh sau 16.11** (chi tiêu, thanh toán thẻ,
hoàn tiền). Quy trình:

1. Chạy lệnh verify ở trên, so với mốc 16,612,625.
2. Nếu lệch: liệt kê txn của 2 thẻ có `occurred_at > 2026-11-16` và cộng tay theo
   `limit − expense + income`, xem có khớp phần chênh không.
3. Khớp ⇒ không phải lỗi, chỉ là phát sinh mới. Không khớp ⇒ tìm txn thiếu, đừng tạo plug vội.
4. Mọi dòng `Create Initial` điều chỉnh phải giữ notes có chữ "Điều chỉnh" + ngày để lần sau
   biết đó là plug, không phải giao dịch thật.

## Ghi chú kỹ thuật

- 3 dòng góp `17 pm silver Nhu Ngoc` 2,767,150 (01.09 / 01.10 / 01.11) có `not_calculate_balance=true`
  — đúng, vì khoản gốc 33,205,799 đã tính 1 lần lúc 04.08. Không đụng.
- Mọi cặp thanh toán thẻ đều đủ 2 leg: 15,910,000 (VPBank→Shinhan→Supreme),
  14,822,242 (Shinhan→Supreme), 15,643,491 (Premier→Shinhan).
