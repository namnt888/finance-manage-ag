#!/usr/bin/env python3
"""Auto-post 3 fixed monthly charges on Vcb Digi + the monthly top-up Vcb Salad -> Vcb Digi.

Idempotent: mỗi tháng chỉ ghi 1 lần cho mỗi mục (so khớp notes + tháng VN), chạy lại bao nhiêu lần cũng không nhân đôi.
Mặc định dry-run; thêm --execute để ghi DB (dùng trong GitHub Action).
"""
import argparse
import datetime
import json
import subprocess
import sys
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
CLI = [sys.executable, str(ROOT / "scripts" / "neon_cli.py")]
DIGI, SALAD = "Vcb Digi", "Vcb Salad"

# (tên, số tiền thật bị trừ, ngày trừ cố định trong tháng)
SERVICES = [
    ("Google One", 145456, 1),
    ("YouTube", 175456, 20),
    ("iCloud", 308900, 18),
]
TOTAL = sum(amount for _, amount, _ in SERVICES)

# ponytail: tháng 11/2026 đã gộp vào "Điều chỉnh về số dư thật", nên automation chỉ chạy từ tháng này.
FIRST_MONTH = "2026-12"
VN = datetime.timezone(datetime.timedelta(hours=7))


def cli(*args):
    proc = subprocess.run(CLI + list(args), capture_output=True, text=True, cwd=ROOT)
    if proc.returncode:
        sys.exit(f"neon_cli {' '.join(args)} lỗi:\n{proc.stderr.strip()[-800:]}")
    return proc.stdout


def sql(query):
    return json.loads(cli("sql", query))


def month_of(iso_utc):
    return datetime.datetime.fromisoformat(iso_utc).astimezone(VN).strftime("%Y-%m")


def already_posted(note, month):
    rows = sql(
        "SELECT count(*)::int n FROM public.transactions "
        f"WHERE notes = '{note.replace(chr(39), chr(39) * 2)}' "
        "AND to_char(occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM') = "
        f"'{month}'"
    )
    return rows[0]["n"] > 0


def due_services(month, today):
    """Tên các dịch vụ đã tới ngày trừ tiền trong tháng `month` tính đến `today`."""
    out = []
    for name, amount, day in SERVICES:
        if datetime.date(int(month[:4]), int(month[5:]), day) <= today:
            out.append(name)
    return out


def build_actions(month, today):
    """Trả về list txn cần ghi cho tháng `month` tính đến ngày `today`."""
    actions = []
    transfer_note = f"Auto-pay: Google One + YouTube + iCloud ({month})"
    if not already_posted(transfer_note, month):
        stamp = f"{month}-01T19:00:00+07:00"
        actions += [
            {"amount": TOTAL, "type": "expense", "account": SALAD,
             "category": "Internal Transfer", "note": transfer_note, "occurred_at": stamp},
            {"amount": TOTAL, "type": "income", "account": DIGI,
             "category": "Internal Transfer", "note": f"Từ Vcb Salad chuyển sang ({transfer_note})",
             "occurred_at": stamp},
        ]
    for name, amount, day in SERVICES:
        if name not in due_services(month, today):
            continue
        note = f"Thanh toán {name}"
        if not already_posted(note, month):
            actions.append({
                "amount": amount, "type": "expense", "account": DIGI,
                "category": "Bills & Utilities", "note": note,
                "occurred_at": f"{month}-{day:02d}T19:00:00+07:00",
            })
    return actions


def self_test():
    assert TOTAL == 629812, f'tổng phải 629812, đang {TOTAL}'
    d = datetime.date
    assert due_services("2026-12", d(2026, 12, 1)) == ["Google One"]
    assert due_services("2026-12", d(2026, 12, 18)) == ["Google One", "iCloud"]
    assert due_services("2026-12", d(2026, 12, 20)) == ["Google One", "YouTube", "iCloud"]
    assert due_services("2026-02", d(2026, 2, 28)) == ["Google One", "YouTube", "iCloud"]
    print("self-test OK — TOTAL =", TOTAL, "| ngày trừ Google One 1, iCloud 18, YouTube 20")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--execute", action="store_true", help="Ghi thật vào DB")
    ap.add_argument("--date", help="Mô phỏng ngày VN, dạng YYYY-MM-DD (luôn dry-run)")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()

    today = (datetime.datetime.fromisoformat(args.date) if args.date
             else datetime.datetime.now(VN)).date()
    if args.date:
        args.execute = False
    month = today.strftime("%Y-%m")
    if month < FIRST_MONTH:
        print(f"Tháng {month} < {FIRST_MONTH}: bỏ qua (đã gộp vào điều chỉnh số dư).")
        return

    actions = build_actions(month, today)
    if not actions:
        print(f"{month}: không có khoản nào đến hạn chưa ghi. Không làm gì.")
        return

    for act in actions:
        print(f"  {act['occurred_at'][:10]} {act['account']:9} {act['type']:7} "
              f"{act['amount']:>9,} {act['category']:18} {act['note']}")
    if not args.execute:
        print(f"[dry-run] {len(actions)} txn. Thêm --execute để ghi.")
        return

    out = cli("submit-batch", "--json", json.dumps(actions, ensure_ascii=False))
    res = json.loads(out)
    for item in res.get("results", []):
        t = item.get("transaction") or {}
        print(f"  OK {t.get('id')} {t.get('occurred_at', '')[:10]} {t.get('amount')}")
    if res.get("errors"):
        sys.exit(f"lỗi: {res['errors']}")


if __name__ == "__main__":
    main()
