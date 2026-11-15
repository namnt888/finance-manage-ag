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
    # Auto-refresh Vault snapshot so Obsidian on Mac & iPad reflects the new transaction immediately
    try:
        generate_vault_snapshot()
    except Exception as e:
        sys.stderr.write(f"[warn] Snapshot refresh skipped: {e}\n")
    print(json.dumps(rows, ensure_ascii=False, indent=2))


def main():
    parser = argparse.ArgumentParser(description="Zero-Dependency Neon Finance CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_sql = sub.add_parser("sql", help="Run parameterized SQL query")
    p_sql.add_argument("query", help="SQL query string")
    p_sql.add_argument("--params", help="JSON array of parameters")
    p_sql.set_defaults(func=cmd_sql)

    p_bal = sub.add_parser("balances", help="Query v_account_available_balance")
    p_bal.add_argument("--type", help="Filter by account type (credit_card, bank, savings, investment)")
    p_bal.set_defaults(func=cmd_balances)

    p_debt = sub.add_parser("debts", help="Query v_person_cycle_debt")
    p_debt.add_argument("--person", help="Filter by person name or label")
    p_debt.set_defaults(func=cmd_debts)

    p_cb = sub.add_parser("cashback", help="Query v_card_cycle_cashback")
    p_cb.add_argument("--card", help="Filter by card name")
    p_cb.set_defaults(func=cmd_cashback)

    p_pb = sub.add_parser("pending-batches", help="Query v_batch_pending_clear")
    p_pb.set_defaults(func=cmd_pending_batches)

    p_snap = sub.add_parser("sync-snapshot", help="Refresh dashboards/_data/neon_snapshot.json for Mac & iPad Obsidian")
    p_snap.set_defaults(func=cmd_sync_snapshot)

    p_sub = sub.add_parser("submit-txn", help="Submit an atomic transaction via submit_agent_txn RPC")
    p_sub.add_argument("--amount", required=True, type=float, help="Positive numeric amount in VND")
    p_sub.add_argument("--type", required=True, choices=["expense", "income", "transfer"], help="Transaction type")
    p_sub.add_argument("--account", required=True, help="Account name (e.g. 'Shinhan Supreme' or 'MBB Bank')")
    p_sub.add_argument("--person", help="Optional Person name or label (e.g. 'Tuấn')")
    p_sub.add_argument("--note", required=True, help="Transaction note")
    p_sub.add_argument("--occurred-at", help="ISO timestamp (defaults to now)")
    p_sub.add_argument("--subtype", help="Optional subtype (e.g. 'repayment')")
    p_sub.add_argument("--shop", help="Optional shop/merchant source")
    p_sub.add_argument("--cashback-share-percent", type=float, default=0, help="Percent e.g. 5 for 5%%")
    p_sub.add_argument("--cashback-share-fixed", type=float, default=0, help="Fixed VND cashback shared")
    p_sub.add_argument("--persisted-cycle-tag", help="Override card cycle tag (e.g. 2026-11)")
    p_sub.add_argument("--debt-cycle-tag", help="Override person debt cycle tag (e.g. 2026-11)")
    p_sub.set_defaults(func=cmd_submit_txn)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
