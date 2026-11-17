#!/usr/bin/env python3
"""Generate SQLite D1 seed SQL from git snapshot (2b145fc) + latest neon_snapshot.json.
Calibrates each account's initial_balance so v_account_available_balance matches 100% of live balances.
"""
import json
import pathlib
import subprocess
import uuid

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT_SQL = pathlib.Path("/tmp/d1_seed.sql")


def q(val):
    if val is None:
        return "NULL"
    if isinstance(val, bool):
        return "1" if val else "0"
    if isinstance(val, (int, float)):
        return str(val)
    s = str(val).replace("'", "''")
    return f"'{s}'"


def main():
    hist_raw = subprocess.check_output(["git", "show", "2b145fc:dashboards/_data/neon_snapshot.json"], cwd=ROOT)
    hist = json.loads(hist_raw)
    curr = json.loads((ROOT / "dashboards/_data/neon_snapshot.json").read_text())

    # Merge txns (curr overwrites hist by id)
    txn_map = {t["id"]: t for t in hist.get("recent_txns", []) if t.get("id")}
    for t in curr.get("recent_txns", []):
        if t.get("id"):
            txn_map[t["id"]] = t
    txns = list(txn_map.values())

    # Merge balances (use curr balances as truth)
    balances = curr.get("balances") or hist.get("balances", [])
    acct_id_by_name = {b["account_name"].lower(): b["account_id"] for b in balances}

    # Compute txn sum per account_id from seeded txns to calibrate initial_balance
    inc_by_acct = {}
    exp_by_acct = {}
    for t in txns:
        if t.get("status", "posted") != "posted" or t.get("not_calculate_balance"):
            continue
        aid = t.get("account_id")
        amt = float(t.get("amount") or 0)
        if t.get("type") == "income":
            inc_by_acct[aid] = inc_by_acct.get(aid, 0.0) + amt
        elif t.get("type") == "expense":
            exp_by_acct[aid] = exp_by_acct.get(aid, 0.0) + amt

    lines = ["-- Generated D1 seed from Finance OS snapshots"]

    # 1. Accounts
    for b in balances:
        aid = b["account_id"]
        inc = inc_by_acct.get(aid, 0.0)
        exp = exp_by_acct.get(aid, 0.0)
        target_own = float(b.get("own_balance") or 0)
        limit = float(b.get("own_credit_limit") or 0)
        if b.get("type") == "credit_card" and limit > 0:
            # For credit card in view: own_balance = credit_limit - own_expense + own_income
            # Adjust virtual initial_balance = 0; if older txns missing, adjust credit_limit or insert opening adj
            init_bal = 0.0
            calc_own = limit - exp + inc
            diff = round(target_own - calc_own, 2)
            if abs(diff) > 0.01:
                adj_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"opening-adj-{aid}"))
                txns.append({
                    "id": adj_id,
                    "amount": abs(diff),
                    "type": "income" if diff > 0 else "expense",
                    "account_id": aid,
                    "ngay": "2026-01-01 00:00",
                    "notes": "Opening balance calibration (D1 migration)",
                    "status": "posted",
                    "persisted_cycle_tag": "2026-01",
                    "category_name": "Create Initial",
                })
        else:
            # bank/wallet: own_balance = initial_balance + own_income - own_expense
            init_bal = round(target_own - inc + exp, 2)

        parent_id = acct_id_by_name.get(str(b.get("parent_account_name") or "").lower()) if b.get("parent_account_name") else b.get("parent_id")
        lines.append(
            f"INSERT OR REPLACE INTO accounts (id, name, type, initial_balance, is_active, parent_id, credit_limit, image_url, cashback_type, billing_day, payment_due_day, receiver_name, account_number) "
            f"VALUES ({q(aid)}, {q(b['account_name'])}, {q(b['type'])}, {q(init_bal)}, {q(b.get('is_active', True))}, {q(parent_id)}, {q(limit)}, {q(b.get('image_url'))}, {q(b.get('cashback_type') or 'standard')}, {q(b.get('billing_day'))}, {q(b.get('payment_due_day'))}, {q(b.get('receiver_name'))}, {q(b.get('account_number'))});"
        )

    # 2. People
    people = curr.get("people") or hist.get("people", [])
    for p in people:
        lines.append(
            f"INSERT OR REPLACE INTO people (id, name, label, image_url, sheet_url, is_favorite, repay_account_id, is_active) "
            f"VALUES ({q(p['person_id'])}, {q(p['person_name'])}, {q(p.get('person_label'))}, {q(p.get('image_url'))}, {q(p.get('sheet_url'))}, {q(p.get('is_favorite', False))}, {q(p.get('repay_account_id'))}, 1);"
        )

    # 3. Categories (standard + discovered from txns)
    known_cats = {
        "Withdraw": "0f7cc99e-313e-42c8-b481-3403da00b44d",
        "Uncategorized": "650df87e-4c0a-447a-b7a9-34d258862a51",
        "Repayment": "c1000000-0000-0000-0000-000000000012",
        "Refund": "c1000000-0000-0000-0000-000000000011",
        "Internal Transfer": "e2443534-cf57-4e0b-a8f7-d797af865094",
    }
    cat_names = set(known_cats.keys()) | {t.get("category_name") for t in txns if t.get("category_name")}
    cat_names |= {"Salary", "Other Income", "Bills & Utilities", "Food & Dining", "Create Initial"}
    cat_id_by_name = {}
    for cname in sorted(cat_names):
        cid = known_cats.get(cname) or str(uuid.uuid5(uuid.NAMESPACE_DNS, f"cat-{cname.lower()}"))
        cat_id_by_name[cname] = cid
        lines.append(f"INSERT OR REPLACE INTO categories (id, name, code, is_active) VALUES ({q(cid)}, {q(cname)}, {q(cname.lower().replace(' ', '_'))}, 1);")

    # 4. Shops discovered from txns
    shop_names = {t.get("shop_name") for t in txns if t.get("shop_name")}
    shop_id_by_name = {}
    for sname in sorted(shop_names):
        sid = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"shop-{sname.lower()}"))
        shop_id_by_name[sname] = sid
        lines.append(f"INSERT OR REPLACE INTO shops (id, name, is_active) VALUES ({q(sid)}, {q(sname)}, 1);")

    # 5. Transactions
    for t in txns:
        cid = cat_id_by_name.get(t.get("category_name")) if t.get("category_name") else None
        sid = shop_id_by_name.get(t.get("shop_name")) if t.get("shop_name") else None
        ngay = t.get("ngay") or "2026-11-01 00:00"
        occ = ngay.replace(" ", "T") + ":00+07:00" if len(ngay) == 16 else ngay
        lines.append(
            f"INSERT OR REPLACE INTO transactions (id, amount, type, subtype, account_id, category_id, person_id, shop_id, occurred_at, notes, status, persisted_cycle_tag, debt_cycle_tag, cashback_share_percent, cashback_share_fixed, from_account_id, final_price, recon, not_calculate_balance, is_sync_sheet) "
            f"VALUES ({q(t['id'])}, {q(float(t.get('amount') or 0))}, {q(t.get('type') or 'expense')}, {q(t.get('subtype'))}, {q(t.get('account_id'))}, {q(cid)}, {q(t.get('person_id'))}, {q(sid)}, {q(occ)}, {q(t.get('notes'))}, {q(t.get('status') or 'posted')}, {q(t.get('persisted_cycle_tag'))}, {q(t.get('debt_cycle_tag'))}, {q(float(t.get('cashback_share_percent') or 0))}, {q(float(t.get('cashback_share_fixed') or 0))}, {q(t.get('from_account_id'))}, {q(float(t.get('final_price') if t.get('final_price') is not None else (t.get('amount') or 0)))}, {q(t.get('recon'))}, {q(bool(t.get('not_calculate_balance')))}, {q(t.get('is_sync_sheet', True))});"
        )

    # 6. Cashback cycles
    for cb in (curr.get("cashback") or hist.get("cashback", [])):
        cbid = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"cb-{cb.get('account_id')}-{cb.get('cycle_tag')}"))
        lines.append(
            f"INSERT OR REPLACE INTO cashback_cycles (id, account_id, cycle_tag, spent_amount, virtual_profit, real_awarded, cb_min_spend, cb_max_budget) "
            f"VALUES ({q(cbid)}, {q(cb.get('account_id'))}, {q(cb.get('cycle_tag'))}, {q(float(cb.get('spent_amount') or 0))}, {q(float(cb.get('est_cashback') or 0))}, {q(float(cb.get('real_awarded') or 0))}, {q(float(cb.get('min_spend_required') or 0))}, {q(float(cb.get('max_cashback_cap') or 0))});"
        )

    # 7. Services & Subscriptions
    for srv in hist.get("services", []):
        lines.append(
            f"INSERT OR REPLACE INTO services (id, name, code, price_per_cycle, total_slots, is_active, account_id) "
            f"VALUES ({q(srv['id'])}, {q(srv['name'])}, {q(srv.get('code'))}, {q(float(srv.get('price_per_cycle') or 0))}, {q(int(srv.get('total_slots') or 1))}, {q(srv.get('is_active', True))}, {q(srv.get('account_id'))});"
        )
    for sub in hist.get("subscriptions", []):
        lines.append(
            f"INSERT OR REPLACE INTO subscriptions (id, service_id, person_id, account_id, slot_number, next_due, prepaid_until, is_active) "
            f"VALUES ({q(sub['id'])}, {q(sub.get('service_id'))}, {q(sub.get('person_id'))}, {q(sub.get('account_id'))}, {q(int(sub.get('slot_number') or 1))}, {q(sub.get('next_due'))}, {q(sub.get('prepaid_until'))}, {q(sub.get('is_active', True))});"
        )

    # 8. Seeded agent_aliases
    aliases = [
        ("dw", "account", "VPBank Diamond World"),
        ("sh pre", "account", "Shinhan Premier"),
        ("sh sup", "account", "Shinhan Supreme"),
        ("vcb sig", "account", "VCB Visa Signature"),
        ("vpb pre", "account", "Vpbank Premier"),
    ]
    for al, tt, tn in aliases:
        lines.append(f"INSERT OR REPLACE INTO agent_aliases (alias, target_type, target_name, notes) VALUES ({q(al)}, {q(tt)}, {q(tn)}, 'Seeded');")

    OUT_SQL.write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote {len(lines)} SQL statements to {OUT_SQL} ({len(balances)} accounts, {len(txns)} txns, {len(people)} people)")


if __name__ == "__main__":
    main()
