#!/usr/bin/env python3
"""
Zero-Dependency Neon HTTP SQL & Finance CLI (`neon_cli.py`)
===========================================================
Provides deterministic database operations for AI Agents (Antigravity, Claude Code,
Hermes, Mistral Bridge) without requiring `psql`, `node`, or `pip` packages.
Reads `NEON_DATABASE_URL` from `.env.local` (or environment).
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from urllib.parse import urlparse

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SNAPSHOT_PATH = os.path.join(REPO_ROOT, "dashboards", "_data", "neon_snapshot.json")


def load_neon_url():
    env_url = os.environ.get("NEON_DATABASE_URL")
    if env_url:
        return env_url.strip().strip("\"'")
    env_file = os.path.join(REPO_ROOT, ".env.local")
    if os.path.exists(env_file):
        with open(env_file, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line.startswith("NEON_DATABASE_URL="):
                    return line.split("=", 1)[1].strip().strip("\"'")
    raise RuntimeError("NEON_DATABASE_URL not found in .env.local or environment")


def run_sql(query, params=None):
    db_url = load_neon_url()
    u = urlparse(db_url)
    endpoint = f"https://{u.hostname}/sql"
    body = json.dumps({"query": query, "params": params or []}).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Neon-Connection-String": db_url,
        },
    )
    try:
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_msg = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Neon SQL HTTP {e.code}: {err_msg}")


def generate_vault_snapshot():
    """Fetch deterministic views from Neon and write dashboards/_data/neon_snapshot.json for iPad/Mac instant render."""
    os.makedirs(os.path.dirname(SNAPSHOT_PATH), exist_ok=True)
    balances = run_sql("""
        SELECT
            account_id, account_name, type, is_active, family_root_name, is_family,
            account_number, billing_day, payment_due_day, cashback_type,
            own_credit_limit, effective_credit_limit, own_balance, available_balance,
            (effective_credit_limit - available_balance) AS utilized_debt
        FROM public.v_account_available_balance
        WHERE is_active = true
        ORDER BY type, account_name
    """).get("rows", [])

    recent_txns = run_sql("""
        SELECT
            id,
            to_char(occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') AS ngay,
            type, subtype, account_name, person_name, category_name, shop_name,
            amount, final_price, computed_sum_back, notes, persisted_cycle_tag, effective_debt_cycle AS debt_cycle_tag
        FROM public.v_transactions_enriched
        WHERE status = 'posted'
        ORDER BY occurred_at DESC
        LIMIT 250
    """).get("rows", [])

    cashback = run_sql("""
        SELECT
            account_id, account_name, billing_day, cashback_type, cycle_tag,
            spent_amount, min_spend_required, is_min_spend_met, min_spend_needed,
            est_cashback, max_cashback_cap, remaining_cb_cap, shared_cashback, net_vol_profit, real_awarded
        FROM public.v_card_cycle_cashback
        WHERE cycle_tag IS NOT NULL
        ORDER BY cycle_tag DESC, spent_amount DESC
        LIMIT 150
    """).get("rows", [])

    debts = run_sql("""
        SELECT
            person_id, person_name, person_label, debt_cycle_tag,
            total_original, total_cashback, total_final_price, total_repaid, net_debt, txn_count, sheet_url
        FROM public.v_person_cycle_debt
        ORDER BY debt_cycle_tag DESC, net_debt DESC
    """).get("rows", [])

    batches = run_sql("""
        SELECT
            batch_item_id, batch_id, batch_name, month_year, phase_name,
            source_bank_type, source_account_name, receiver_name, bank_code, bank_number,
            amount, item_status, target_card_name, cleared_linked_bank_name, transfer_mode, note, created_at
        FROM public.v_batch_pending_clear
        ORDER BY created_at DESC
        LIMIT 100
    """).get("rows", [])

    snapshot = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "balances": balances,
        "recent_txns": recent_txns,
        "cashback": cashback,
        "debts": debts,
        "batches": batches,
    }
    with open(SNAPSHOT_PATH, "w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False, indent=2)
    return snapshot


def sync_person_sheet(person_query, cycle_tag=None):
    """Push FULL_SYNC for a person's cycle to their Google Apps Script Web App (`sheet_url`)."""
    p_rows = run_sql("""
        SELECT
            p.id, p.name, p.label,
            COALESCE(NULLIF(dc.sheet_url, ''), CASE WHEN p.sheet_url LIKE 'https://script.google.com/%' THEN p.sheet_url ELSE NULL END) AS gas_url,
            COALESCE(NULLIF(dc.spreadsheet_url, ''), p.sheet_url) AS spreadsheet_url,
            p.sheet_receipt_info,
            COALESCE(p.sheet_show_bank_account, false) AS sheet_show_bank_account,
            COALESCE(p.sheet_show_qr_image, false) AS sheet_show_qr_image
        FROM public.people p
        LEFT JOIN public.deploy_configs dc
          ON dc.person_id = p.id AND dc.type = 'people_sync'
        WHERE LOWER(p.name) = LOWER(TRIM($1))
           OR LOWER(COALESCE(p.label, '')) = LOWER(TRIM($1))
           OR p.id::text = TRIM($1)
        LIMIT 1
    """, [person_query]).get("rows", [])

    if not p_rows:
        return {"status": "error", "message": f"Person not found: {person_query}"}

    person = p_rows[0]
    sheet_url = person.get("gas_url")
    if not sheet_url:
        return {"status": "skipped", "person": person["name"], "message": "No GAS Web App URL configured in deploy_configs"}

    if not cycle_tag:
        cycle_tag = datetime.now(timezone.utc).strftime("%Y-%m")

    txns = run_sql("""
        SELECT
            t.id,
            t.type,
            t.subtype,
            to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI:SS') AS occurred_at,
            t.notes,
            ROUND(COALESCE(t.amount, 0))::bigint AS amount,
            COALESCE(t.cashback_share_percent, 0) AS cashback_share_percent,
            ROUND(COALESCE(t.cashback_share_fixed, 0))::bigint AS cashback_share_fixed,
            COALESCE(t.shop_source, s.name, a.name, '') AS shop_source,
            COALESCE(t.recon, '') AS recon,
            COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) AS cycle_tag
        FROM public.transactions t
        LEFT JOIN public.accounts a ON a.id = t.account_id
        LEFT JOIN public.shops s ON s.id = t.shop_id
        WHERE t.person_id = $1::uuid
          AND t.status = 'posted'
          AND COALESCE(t.is_sync_sheet, true) = true
          AND COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) = $2
        ORDER BY t.occurred_at ASC, t.created_at ASC
    """, [person["id"], cycle_tag]).get("rows", [])

    records = []
    for r in txns:
        pct = float(r.get("cashback_share_percent") or 0)
        fix = int(r.get("cashback_share_fixed") or 0)
        records.append({
            "id": r["id"],
            "type": r["type"],
            "subtype": r.get("subtype"),
            "occurred_at": r["occurred_at"],
            "notes": r.get("notes") or "",
            "amount": int(r.get("amount") or 0),
            "cashback_share_percent": pct if pct > 0 else "",
            "cashback_share_fixed": fix if fix > 0 else "",
            "shop_source": r.get("shop_source") or "",
            "recon": r.get("recon") or "",
            "cycle_tag": cycle_tag,
        })

    receipt_info = person.get("sheet_receipt_info") or {}
    if isinstance(receipt_info, str):
        try:
            receipt_info = json.loads(receipt_info)
        except Exception:
            receipt_info = {}

    bank_info_str = ""
    if receipt_info.get("bank_receive") and receipt_info.get("account_number") and receipt_info.get("receiver_name"):
        bank_info_str = f"{receipt_info['bank_receive']} {receipt_info['account_number']} {receipt_info['receiver_name']}"

    payload = {
        "type": "FULL_SYNC",
        "table": "transactions",
        "record": {
            "cycle_tag": cycle_tag,
            "records": records,
            "sheet_bank_info": bank_info_str,
            "sheet_full_img": receipt_info.get("sheet_full_img") or "",
            "sheet_show_bank_account": bool(person.get("sheet_show_bank_account", False)),
            "sheet_show_qr_image": bool(person.get("sheet_show_qr_image", False)),
        },
    }

    class GASRedirectHandler(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return urllib.request.Request(newurl, method="GET")

    opener = urllib.request.build_opener(GASRedirectHandler)
    req = urllib.request.Request(
        sheet_url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with opener.open(req, timeout=60) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                gas_resp = json.loads(raw)
            except Exception:
                gas_resp = {"raw": raw[:300]}
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        return {
            "status": "error",
            "person": person["name"],
            "cycle_tag": cycle_tag,
            "http_code": e.code,
            "error": err_body[:400],
        }

    return {
        "status": "ok",
        "person": person["name"],
        "cycle_tag": cycle_tag,
        "synced_count": len(records),
        "spreadsheet_url": person.get("spreadsheet_url"),
        "gas_response": gas_resp,
    }


def cmd_sql(args):
    params = json.loads(args.params) if args.params else []
    res = run_sql(args.query, params)
    print(json.dumps(res.get("rows", []), ensure_ascii=False, indent=2))


def cmd_balances(args):
    q = """
    SELECT
        account_id, account_name, type, is_active, family_root_name, is_family,
        account_number, billing_day, payment_due_day, own_credit_limit,
        effective_credit_limit, own_balance, available_balance
    FROM public.v_account_available_balance
    WHERE is_active = true
    """
    params = []
    if args.type:
        q += " AND type = $1"
        params.append(args.type)
    q += " ORDER BY type, account_name"
    res = run_sql(q, params)
    print(json.dumps(res.get("rows", []), ensure_ascii=False, indent=2))


def cmd_debts(args):
    q = """
    SELECT
        person_id, person_name, person_label, debt_cycle_tag,
        total_original, total_cashback, total_final_price, total_repaid, net_debt, txn_count, sheet_url
    FROM public.v_person_cycle_debt
    """
    params = []
    if args.person:
        q += " WHERE person_name ILIKE $1 OR person_label ILIKE $1"
        params.append(f"%{args.person}%")
    q += " ORDER BY debt_cycle_tag DESC, net_debt DESC"
    res = run_sql(q, params)
    print(json.dumps(res.get("rows", []), ensure_ascii=False, indent=2))


def cmd_cashback(args):
    q = """
    SELECT
        account_id, account_name, billing_day, cashback_type, cycle_tag,
        spent_amount, min_spend_required, is_min_spend_met, min_spend_needed,
        est_cashback, max_cashback_cap, remaining_cb_cap, shared_cashback, net_vol_profit, real_awarded
    FROM public.v_card_cycle_cashback
    """
    params = []
    if args.card:
        q += " WHERE account_name ILIKE $1"
        params.append(f"%{args.card}%")
    q += " ORDER BY cycle_tag DESC NULLS LAST, account_name ASC"
    res = run_sql(q, params)
    print(json.dumps(res.get("rows", []), ensure_ascii=False, indent=2))


def cmd_pending_batches(args):
    q = "SELECT * FROM public.v_batch_pending_clear ORDER BY created_at DESC"
    res = run_sql(q)
    print(json.dumps(res.get("rows", []), ensure_ascii=False, indent=2))


def cmd_sync_snapshot(args):
    snap = generate_vault_snapshot()
    print(json.dumps({
        "status": "ok",
        "snapshot_file": SNAPSHOT_PATH,
        "updated_at": snap["updated_at"],
        "counts": {
            "balances": len(snap["balances"]),
            "recent_txns": len(snap["recent_txns"]),
            "cashback": len(snap["cashback"]),
            "debts": len(snap["debts"]),
            "batches": len(snap["batches"]),
        },
    }, ensure_ascii=False, indent=2))


def cmd_sync_sheet(args):
    res = sync_person_sheet(args.person, args.cycle)
    print(json.dumps(res, ensure_ascii=False, indent=2))


def cmd_submit_txn(args):
    occurred = args.occurred_at or datetime.now(timezone.utc).isoformat()
    sql = """
    SELECT public.submit_agent_txn(
        $1::numeric,
        $2::text,
        $3::text,
        $4::text,
        $5::text,
        $6::timestamptz,
        $7::text,
        $8::text,
        $9::numeric,
        $10::numeric,
        $11::text,
        $12::text
    ) AS result
    """
    params = [
        args.amount,
        args.type,
        args.account,
        args.person,
        args.note,
        occurred,
        args.subtype,
        args.shop,
        args.cashback_share_percent,
        args.cashback_share_fixed,
        args.persisted_cycle_tag,
        args.debt_cycle_tag,
    ]
    res = run_sql(sql, params)
    rows = res.get("rows", [])
    txn_result = rows[0].get("result", {}) if rows else {}

    sheet_sync_result = None
    if args.person and not args.no_sync_sheet:
        cycle_tag = txn_result.get("debt_cycle_tag") or txn_result.get("persisted_cycle_tag")
        try:
            sheet_sync_result = sync_person_sheet(args.person, cycle_tag)
        except Exception as e:
            sheet_sync_result = {"status": "error", "error": str(e)}

    # Auto-refresh Vault snapshot so Obsidian on Mac & iPad reflects the new transaction immediately
    try:
        generate_vault_snapshot()
    except Exception as e:
        sys.stderr.write(f"[warn] Snapshot refresh skipped: {e}\n")

    print(json.dumps({
        "transaction": txn_result,
        "sheet_sync": sheet_sync_result,
    }, ensure_ascii=False, indent=2))


def main():
    parser = argparse.ArgumentParser(description="Zero-Dependency Neon Finance CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_sql = sub.add_parser("sql", help="Run parameterized SQL query")
    p_sql.add_argument("query", help="SQL query string")
    p_sql.add_argument("--params", help="JSON array of parameters", default=None)
    p_sql.set_defaults(func=cmd_sql)

    p_bal = sub.add_parser("balances", help="Get real-time account balances")
    p_bal.add_argument("--type", choices=["bank", "credit_card", "savings", "investment"], default=None)
    p_bal.set_defaults(func=cmd_balances)

    p_debt = sub.add_parser("debts", help="Get person cycle debt ledger")
    p_debt.add_argument("--person", default=None, help="Filter by person name/label")
    p_debt.set_defaults(func=cmd_debts)

    p_cb = sub.add_parser("cashback", help="Get credit card cycle cashback & min-spend tracker")
    p_cb.add_argument("--card", default=None, help="Filter by card name")
    p_cb.set_defaults(func=cmd_cashback)

    p_batch = sub.add_parser("pending-batches", help="Get batch items waiting for card auto-debit clear")
    p_batch.set_defaults(func=cmd_pending_batches)

    p_snap = sub.add_parser("sync-snapshot", help="Refresh dashboards/_data/neon_snapshot.json for Mac/iPad Obsidian")
    p_snap.set_defaults(func=cmd_sync_snapshot)

    p_sheet = sub.add_parser("sync-sheet", help="Sync a person's cycle transactions to Google Sheets via GAS Web App")
    p_sheet.add_argument("--person", required=True, help="Person name or label (e.g. 'Tuấn')")
    p_sheet.add_argument("--cycle", default=None, help="Cycle tag YYYY-MM (defaults to current month)")
    p_sheet.set_defaults(func=cmd_sync_sheet)

    p_sub = sub.add_parser("submit-txn", help="Submit a transaction via submit_agent_txn RPC + auto-sync Sheet + refresh Snapshot")
    p_sub.add_argument("--amount", type=float, required=True, help="Positive amount in VND")
    p_sub.add_argument("--type", choices=["expense", "income", "transfer"], required=True)
    p_sub.add_argument("--account", required=True, help="Account or Card name (or Yield Pocket like 'Vpbank Premier')")
    p_sub.add_argument("--person", default=None, help="Person name (optional)")
    p_sub.add_argument("--note", default=None, help="Transaction note")
    p_sub.add_argument("--occurred-at", default=None, help="ISO timestamp (defaults to now)")
    p_sub.add_argument("--subtype", default=None, help="e.g. repayment, lent")
    p_sub.add_argument("--shop", default=None, help="Shop or bank source")
    p_sub.add_argument("--cashback-share-percent", type=float, default=0)
    p_sub.add_argument("--cashback-share-fixed", type=float, default=0)
    p_sub.add_argument("--persisted-cycle-tag", default=None)
    p_sub.add_argument("--debt-cycle-tag", default=None)
    p_sub.add_argument("--no-sync-sheet", action="store_true", help="Skip Google Sheet sync")
    p_sub.set_defaults(func=cmd_submit_txn)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
