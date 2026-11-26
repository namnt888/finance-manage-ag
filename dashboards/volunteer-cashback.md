---
title: "Volunteer Cashback & Savings Offset Tracker"
tags: [dashboard, volunteer-cashback, savings-offset, installment]
---

# 🤝 Volunteer Cashback & Savings Offset Tracker

Nội dung live phải lấy từ MCP `get_finance_cashback_summary` / `get_finance_snapshot`; trang không hardcode số dư hoặc lãi thực.

```dataviewjs
await dv.view("_views/09-volunteer-cashback");
```

## Break-even Savings Calculator

Nhập dữ liệu bằng công thức live/DataviewJS; không ghi công thức kinh tế vào giao dịch.

- Chế độ rút gốc đều: hòa vốn khi lãi năm kỳ vọng xấp xỉ chi phí Volunteer chia vốn bình quân gửi tiết kiệm.
- Chế độ gửi nguyên cục: hòa vốn khi lãi năm × vốn gốc × số năm khớp chi phí cần bù.
- Tất cả kết quả sau khi so với `savings_interest_offset` thực tế từ ledger.
