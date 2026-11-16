# Lệch số dư family VPBank — 2026-11-16

Trạng thái: **ĐÃ KHÓA SỔ** — cả 3 account khớp real, lệch 0 (16.11)

## Số liệu hiện tại

| Account | DB | Thực tế | Lệch |
| :---- | ---: | ---: | ---: |
| VPBank | 338 | 338 | 0 |
| Vpbank Premier | 248,049,395 | 248,049,395 | 0 |
| VPBank Diamond World | 149,925,910 | 149,925,910 | 0 |

Khoản 30,841 của Premier đã đóng bằng txn expense `6a197434-7705-4a0e-9481-71e1f9fcbe03`
"Điều chỉnh lệch sao kê Vpbank Premier" (16.11). Diamond World từng sai chiều `Create Initial`
(income thay vì expense) → đã sửa; chi tiết trong `vpbank-family` lịch sử chat 16.11.

## Nguyên nhân

Số rút Premier → VPBank lúc submit (46,824,591) được suy ngược từ VPBank = 338 **trong khi** DB còn một bản trùng 5.300.000 (txn "Tiền vật liệu: bộ bàn ghế" 19.10 bị import 2 lần). Bản trùng đã được dọn, nên VPBank hiện cao hơn thực tế đúng 5.300.000.

Phần lệch thật của family chỉ còn **+30,841**, không phải 5.269.159 như ghi nhận ban đầu.

## Việc cần làm

1. ~~Chốt số rút Premier → VPBank = 41,524,591~~ **Đã sửa 16.11 19:0x**: 2 leg `Rút Vpbank Premier -> VPBank` và `Từ Vpbank Premier chuyển sang` đổi từ 46.824.591 → 41.524.591. VPBank = 338 khớp real.
2. Rà sao kê VPBank/Premier tìm khoản **30.841** (lãi hoặc phí nhỏ) để đóng lệch hẳn.

## Dup ngày 19.10 (đã xử lý 1 cặp)

Batch import ngày 19.10 chạy 2 lần (08:37:29 và 08:37:47), mỗi lần 7 dòng. Đã gộp cặp 5.3M về một dòng duy nhất giữ bản 08:37:47:

- Giữ: `d92474e1-266f-4012-8b49-d28eee84acf0` (5.300.000, 19.10, VPBank)
- Đã xóa: `2752532e-e463-4f21-8a60-eecc0ba6f65a` (bản 08:37:29)

Theo yêu cầu, **không** đụng tới 6 dòng còn lại của batch thứ 2: `83bbd316` (75,495 VPBank), `95a03ca2` (69,000), `6bbc2768` (70,000), `64c4501e` (820,000), `284d34ca` (140,955), `91e46b23` (140,955).

## Ghi chú kỹ thuật

- RPC `public.submit_agent_txn` lỗi `record "v_person" has no field "id"` khi `p_person_name` là NULL (deployed function thiếu guard). 4 txn lẻ của VCB Visa Signature và 10 leg chuyển nội bộ ngày 16.11 đã insert trực tiếp bằng SQL với `compute_card_cycle_tag`.
