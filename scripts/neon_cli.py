#!/usr/bin/env python3
"""
Live DB Turso/Bridge & Finance CLI (`neon_cli.py`)
===========================================================
Provides 100% dynamic, deterministic database operations for AI Agents (Antigravity,
Claude Code, Hermes, Mistral Bridge) without requiring `psql`, `node`, or `pip` packages.
Keeps its historical filename but reads Turso configuration from `.env.local` by default, with D1 and legacy Neon fallbacks.
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from urllib.parse import urlparse

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SNAPSHOT_PATH = os.path.join(REPO_ROOT, "dashboards", "_data", "neon_snapshot.json")

VN_MAP = {
    "à":"a","á":"a","ạ":"a","ả":"a","ã":"a","â":"a","ầ":"a","ấ":"a","ậ":"a","ẩ":"a","ẫ":"a","ă":"a","ằ":"a","ắ":"a","ặ":"a","ẳ":"a","ẵ":"a",
    "è":"e","é":"e","ẹ":"e","ẻ":"e","ẽ":"e","ê":"e","ề":"e","ế":"e","ệ":"e","ể":"e","ễ":"e",
    "ì":"i","í":"i","ị":"i","ỉ":"i","ĩ":"i",
    "ò":"o","ó":"o","ọ":"o","ỏ":"o","õ":"o","ô":"o","ồ":"o","ố":"o","ộ":"o","ổ":"o","ỗ":"o","ơ":"o","ờ":"o","ớ":"o","ợ":"o","ở":"o","ỡ":"o",
    "ù":"u","ú":"u","ụ":"u","ủ":"u","ũ":"u","ư":"u","ừ":"u","ứ":"u","ự":"u","ử":"u","ữ":"u",
    "ỳ":"y","ý":"y","ỵ":"y","ỷ":"y","ỹ":"y","đ":"d"
}


def slugify(name):
    s = "".join(VN_MAP.get(c, c) for c in str(name or "").lower().strip())
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def load_env_var(key, default=None):
    val = os.environ.get(key)
    if val:
        return val.strip().strip("\"'")
    env_file = os.path.join(REPO_ROOT, ".env.local")
    if os.path.exists(env_file):
        with open(env_file, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line.startswith(f"{key}="):
                    return line.split("=", 1)[1].strip().strip("\"'")
    return default


def load_neon_url():
    val = load_env_var("NEON_DATABASE_URL")
    if val:
        return val
    raise RuntimeError("NEON_DATABASE_URL not found in .env.local or environment")


def run_bridge_sql(query, params=None):
    bridge_url = load_env_var("BRIDGE_URL", "https://finance-manage-ag-bridge.namnt05.workers.dev").rstrip("/")
    tok = load_env_var("BRIDGE_API_TOKEN", "")
    body = json.dumps({"query": query, "params": params or []}).encode("utf-8")
    req = urllib.request.Request(
        f"{bridge_url}/api/sql",
        data=body,
        headers={"Content-Type": "application/json", "X-Bridge-Token": tok, "User-Agent": "finance-neon-cli/1.0"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def run_direct_sql(query, params=None):
    """Execute SQL directly against Turso via libsql client (bypasses Worker Bridge).
    Uses the same translatePgToSqlite logic as the bridge for compatibility.
    """
    turso_url = load_env_var("TURSO_DATABASE_URL", "")
    turso_token = load_env_var("TURSO_AUTH_TOKEN", "")
    if not turso_url or not turso_token:
        raise RuntimeError("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN required in .env.local for --direct mode")
    
    # Path to the Node.js script that uses @libsql/client with translation
    script_path = os.path.join(os.path.dirname(__file__), "..", "bridges", "cloudflare-worker", "scripts", "turso_sql.mjs")
    
    input_data = json.dumps({"query": query, "params": params or []}).encode("utf-8")
    env = os.environ.copy()
    env["TURSO_DATABASE_URL"] = turso_url
    env["TURSO_AUTH_TOKEN"] = turso_token
    
    try:
        result = subprocess.run(
            ["node", script_path],
            input=input_data,
            capture_output=True,
            timeout=30,
            env=env,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError("Direct Turso query timed out after 30s")
    except FileNotFoundError:
        raise RuntimeError("Node.js not found; install Node.js to use --direct mode")
    
    if result.returncode != 0:
        stderr = result.stderr.decode("utf-8", errors="replace") if result.stderr else ""
        raise RuntimeError(f"Direct Turso query failed (exit {result.returncode}): {stderr}")
    
    stdout = result.stdout.decode("utf-8", errors="replace")
    try:
        data = json.loads(stdout)
        return {"rows": data.get("rows", [])}
    except json.JSONDecodeError:
        raise RuntimeError(f"Direct Turso returned invalid JSON: {stdout[:500]}")


def _bridge_auth():
    bridge_url = load_env_var("BRIDGE_URL", "https://finance-manage-ag-bridge.namnt05.workers.dev").rstrip("/")
    tok = load_env_var("BRIDGE_API_TOKEN", "")
    if not tok:
        raise RuntimeError(
            "BRIDGE_API_TOKEN is required in .env.local or environment to write transactions via Cloudflare Worker Bridge."
        )
    return bridge_url, tok


def submit_via_bridge(payload):
    """Submit a single transaction through Cloudflare Worker Bridge (/api/submit-txn).
    Reuses the single source of truth for Turso/SQLite Yield-Pocket split, cycle tags,
    final_price, idempotency, duplicate guard, audit log and optional GAS sheet sync.
    """
    bridge_url, tok = _bridge_auth()
    clean_payload = {k: v for k, v in payload.items() if v is not None}
    body = json.dumps(clean_payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        f"{bridge_url}/api/submit-txn",
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Bridge-Token": tok,
            "User-Agent": "finance-neon-cli/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Bridge /api/submit-txn HTTP {e.code}: {err_body}") from e
    result = data.get("result", data)
    if payload.get("confirm") is True:
        txn = result.get("transaction", result) if isinstance(result, dict) else {}
        txn_id = txn.get("id") if isinstance(txn, dict) else None
        if not isinstance(txn_id, str) or not re.fullmatch(
            r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}",
            txn_id,
        ):
            raise RuntimeError(
                "Bridge confirmed a transaction but returned no UUID receipt; "
                "refusing to advance automation state."
            )
    return result


def call_bridge_mcp_write(operation, arguments, confirm=True):
    """Call a guarded mutation via Cloudflare Worker Bridge (/mcp/write -> finance_write)."""
    bridge_url, tok = _bridge_auth()
    rpc_body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "finance_write",
            "arguments": {
                "operation": operation,
                "arguments": {k: v for k, v in (arguments or {}).items() if v is not None},
                "confirm": bool(confirm),
            },
        },
    }
    req = urllib.request.Request(
        f"{bridge_url}/mcp/write",
        data=json.dumps(rpc_body, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "X-Bridge-Token": tok,
            "User-Agent": "finance-neon-cli/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            raw = resp.read().decode("utf-8")
            ct = resp.headers.get("Content-Type", "")
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Bridge /mcp/write HTTP {e.code}: {err_body}") from e

    if "text/event-stream" in ct:
        data_line = next((line[5:].strip() for line in raw.splitlines() if line.startswith("data:")), "")
        rpc = json.loads(data_line) if data_line else {}
    else:
        rpc = json.loads(raw)
    if rpc.get("error"):
        raise RuntimeError(f"Bridge MCP write error: {json.dumps(rpc['error'], ensure_ascii=False)}")
    content = (rpc.get("result") or {}).get("content") or []
    if content and isinstance(content[0], dict) and content[0].get("text"):
        return json.loads(content[0]["text"])
    return (rpc.get("result") or {}).get("structuredContent") or rpc.get("result") or rpc


def run_turso_sql(query, params=None):
    if load_env_var("BRIDGE_API_TOKEN"):
        return run_bridge_sql(query, params)
    db_url = load_env_var("TURSO_DATABASE_URL")
    auth_token = load_env_var("TURSO_AUTH_TOKEN")
    if not db_url or not auth_token:
        raise RuntimeError("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required for DB_BACKEND=turso")
    helper = os.path.join(REPO_ROOT, "bridges", "cloudflare-worker", "scripts", "turso_sql.mjs")
    body = json.dumps({"query": query, "params": params or []})
    result = subprocess.run(
        ["node", helper],
        input=body,
        text=True,
        capture_output=True,
        env={**os.environ, "TURSO_DATABASE_URL": db_url, "TURSO_AUTH_TOKEN": auth_token},
    )
    if result.returncode != 0:
        raise RuntimeError(f"Turso local SQL failed: {result.stderr.strip()}")
    return json.loads(result.stdout)


def run_sql(query, params=None, direct=False):
    """Execute SQL query. If direct=True, bypass bridge and query Turso directly."""
    if direct:
        return run_direct_sql(query, params)
    backend = (load_env_var("DB_BACKEND", "turso") or "turso").lower()
    if backend in {"turso", "libsql"}:
        return run_turso_sql(query, params)
    if backend == "d1":
        return run_bridge_sql(query, params)
    if backend not in {"postgres", "neon"}:
        return run_turso_sql(query, params)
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
        if e.code == 402 and load_env_var("BRIDGE_API_TOKEN"):
            return run_bridge_sql(query, params)
        raise RuntimeError(f"Neon SQL HTTP {e.code}: {err_msg}")


def fmt_vnd(val):
    if val is None:
        return "0 đ"
    return f"{int(round(float(val))):,}".replace(",", ".") + " đ"


def generate_vault_snapshot():
    """Fetch 100% dynamic views & relationships from Neon and write dashboards/_data/neon_snapshot.json."""
    os.makedirs(os.path.dirname(SNAPSHOT_PATH), exist_ok=True)
    balances = run_sql("""
        WITH child_pockets AS (
            SELECT parent_id, array_agg(name ORDER BY name) AS pocket_names
            FROM public.accounts
            WHERE is_active = true AND parent_id IS NOT NULL AND type IN ('bank', 'savings')
            GROUP BY parent_id
        ),
        payment_links AS (
            SELECT DISTINCT r.account_id AS card_id, r.related_account_id AS bank_id
            FROM public.account_relationships r
            WHERE r.relation_type = 'payment_bank'
            UNION
            SELECT DISTINCT bi.target_account_id AS card_id, bi.cleared_account_id AS bank_id
            FROM public.batch_items bi
            WHERE bi.cleared_account_id IS NOT NULL
        ),
        payment_bank_by_card AS (
            SELECT card_id, bank_id AS payment_bank_id
            FROM (
                SELECT card_id, bank_id,
                       ROW_NUMBER() OVER (PARTITION BY card_id ORDER BY CAST(bank_id AS TEXT)) AS rn
                FROM payment_links
            ) ranked
            WHERE rn = 1
        ),
        payment_banks AS (
            SELECT pb.card_id, b.id AS payment_bank_id, b.name AS payment_bank_name, b.image_url AS payment_bank_image_url
            FROM payment_bank_by_card pb
            JOIN public.accounts b ON b.id = pb.payment_bank_id
        ),
        cleared_cards AS (
            SELECT pl.bank_id, array_agg(DISTINCT a.name ORDER BY a.name) AS card_names
            FROM payment_links pl
            JOIN public.accounts a ON a.id = pl.card_id
            GROUP BY pl.bank_id
        ),
        batch_sources AS (
            SELECT DISTINCT source_account_id FROM public.batches WHERE source_account_id IS NOT NULL
        )
        SELECT
            v.account_id, v.account_name, v.type, v.is_active, v.family_root_name, v.is_family,
            v.account_number, v.billing_day, v.payment_due_day, v.cashback_type,
            v.own_credit_limit, v.effective_credit_limit, v.own_balance, v.available_balance,
            (v.effective_credit_limit - v.available_balance) AS utilized_debt,
            a.image_url, a.receiver_name, a.parent_id, p.name AS parent_account_name,
            pb.payment_bank_id, pb.payment_bank_name, pb.payment_bank_image_url,
            (a.parent_id IS NOT NULL AND v.type IN ('bank', 'savings')) AS is_yield_pocket,
            COALESCE(cp.pocket_names, ARRAY[]::text[]) AS child_yield_pockets,
            COALESCE(cc.card_names, ARRAY[]::text[]) AS linked_cards,
            CASE
                WHEN a.parent_id IS NOT NULL AND v.type IN ('bank', 'savings') THEN 'YIELD_POCKET'
                WHEN bs.source_account_id IS NOT NULL THEN 'SOURCE_BATCH_BANK'
                WHEN cc.bank_id IS NOT NULL THEN 'LINKED_BANK_WAIT_DEBIT'
                WHEN v.type = 'credit_card' THEN 'CREDIT_CARD'
                ELSE 'STANDARD_BANK'
            END AS batch_routing_mode
        FROM public.v_account_available_balance v
        JOIN public.accounts a ON a.id = v.account_id
        LEFT JOIN public.accounts p ON p.id = a.parent_id
        LEFT JOIN payment_banks pb ON pb.card_id = v.account_id
        LEFT JOIN child_pockets cp ON cp.parent_id = v.account_id
        LEFT JOIN cleared_cards cc ON cc.bank_id = v.account_id
        LEFT JOIN batch_sources bs ON bs.source_account_id = v.account_id
        WHERE v.is_active = true
        ORDER BY v.type, v.account_name
    """).get("rows", [])

    for b in balances:
        slug = slugify(b["account_name"])
        if b.get("is_yield_pocket"):
            b["wiki_path"] = f"accounts/yield-pockets/{slug}"
        elif b.get("type") == "credit_card":
            b["wiki_path"] = f"accounts/cards/{slug}"
        else:
            b["wiki_path"] = f"accounts/banks/{slug}"

    people = run_sql("""
        SELECT
            p.id AS person_id, p.name AS person_name, p.label AS person_label,
            p.image_url, p.sheet_url, p.is_favorite, p.repay_account_id,
            a.name AS repay_account_name, a.account_number AS repay_account_number
        FROM public.people p
        LEFT JOIN public.accounts a ON a.id = p.repay_account_id
        WHERE p.is_active = true
        ORDER BY p.is_favorite DESC NULLS LAST, p.name ASC
    """).get("rows", [])

    for p in people:
        p["wiki_path"] = f"people/{slugify(p['person_name'])}"

    recent_txns = run_sql("""
        WITH cb_entry AS (
            SELECT transaction_id, SUM(amount) AS total_back
            FROM public.cashback_entries
            GROUP BY transaction_id
        ),
        cb_rule_best AS (
            SELECT
                account_id,
                category_id,
                MAX(rate) AS rate,
                MIN(CASE WHEN is_excluded THEN 1 ELSE 0 END) AS is_excluded
            FROM public.cashback_rules
            WHERE category_id IS NOT NULL
            GROUP BY account_id, category_id
        ),
        enriched_cb AS (
            SELECT
                t.id,
                to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') AS ngay,
                t.type, t.subtype, t.account_id, t.account_name, t.person_id, t.person_name,
                t.category_name, t.shop_name,
                t.amount, t.final_price, t.computed_sum_back, t.notes,
                tx.cashback_share_percent, tx.cashback_share_fixed, tx.status,
                tx.recon, tx.from_account_id, fa.name AS target_account_name,
                tx.recon_status, tx.reconciled_at, tx.reconciled_by, tx.recon_checkpoint_id,
                COALESCE(tx.not_calculate_balance, false) AS not_calculate_balance,
                COALESCE(tx.is_sync_sheet, true) AS is_sync_sheet,
                s.image_url AS shop_image_url,
                c.image_url AS category_image_url,
                CASE
                    WHEN COALESCE(ce.total_back, 0) > 0 THEN ce.total_back
                    WHEN t.type = 'expense' AND a.type = 'credit_card' AND COALESCE(cr.is_excluded, false) = false
                        THEN ROUND(ABS(t.amount) * COALESCE(cr.rate, 0))
                    ELSE 0
                END AS total_back,
                t.persisted_cycle_tag, t.effective_debt_cycle AS debt_cycle_tag,
                a.image_url AS account_image_url
            FROM public.v_transactions_enriched t
            JOIN public.transactions tx ON tx.id = t.id
            LEFT JOIN cb_entry ce ON ce.transaction_id = t.id
            LEFT JOIN public.accounts a ON a.id = t.account_id
            LEFT JOIN public.accounts fa ON fa.id = tx.from_account_id
            LEFT JOIN public.shops s ON s.id = tx.shop_id
            LEFT JOIN public.categories c ON c.id = tx.category_id
            LEFT JOIN cb_rule_best cr ON cr.account_id = t.account_id AND cr.category_id = tx.category_id
            WHERE t.status = 'posted'
            ORDER BY t.occurred_at DESC
            LIMIT 1200
        )
        SELECT
            *,
            (total_back - COALESCE(computed_sum_back, 0)) AS profit
        FROM enriched_cb
    """).get("rows", [])

    cashback = run_sql("""
        SELECT
            c.account_id, c.account_name, c.billing_day, c.cashback_type, c.cycle_tag,
            c.spent_amount, c.min_spend_required, c.is_min_spend_met, c.min_spend_needed,
            c.est_cashback, c.max_cashback_cap, c.remaining_cb_cap, c.shared_cashback,
            c.net_vol_profit, c.real_awarded, a.image_url
        FROM public.v_card_cycle_cashback c
        LEFT JOIN public.accounts a ON a.id = c.account_id
        WHERE c.cycle_tag IS NOT NULL
        ORDER BY c.cycle_tag DESC, c.spent_amount DESC
        LIMIT 200
    """).get("rows", [])

    debts = run_sql("""
        SELECT
            d.person_id, d.person_name, d.person_label, d.debt_cycle_tag,
            d.total_original, d.total_cashback, d.total_final_price, d.total_repaid,
            d.net_debt, d.txn_count, d.sheet_url, p.image_url
        FROM public.v_person_cycle_debt d
        LEFT JOIN public.people p ON p.id = d.person_id
        ORDER BY d.debt_cycle_tag DESC, d.net_debt DESC
    """).get("rows", [])

    batches = run_sql("""
        SELECT
            bi.id AS batch_item_id,
            b.id AS batch_id,
            b.name AS batch_name,
            b.month_year,
            bi.phase_name,
            src.name AS source_bank_type,
            src.name AS source_account_name,
            bi.receiver_name,
            bi.bank_code,
            bi.bank_number,
            bi.amount,
            bi.status AS item_status,
            tgt.name AS target_card_name,
            clr.name AS cleared_linked_bank_name,
            CASE WHEN bi.cleared_account_id IS NOT NULL
                THEN 'LINKED_BANK_WAIT_DEBIT'
                ELSE 'DIRECT_CARD_PAY'
            END AS transfer_mode,
            bi.note,
            bi.created_at
        FROM public.batch_items bi
        JOIN public.batches b ON b.id = bi.batch_id
        LEFT JOIN public.accounts src ON src.id = b.source_account_id
        LEFT JOIN public.accounts tgt ON tgt.id = bi.target_account_id
        LEFT JOIN public.accounts clr ON clr.id = bi.cleared_account_id
        WHERE bi.amount > 0
          AND LOWER(COALESCE(bi.status, 'pending')) IN ('pending', 'draft', 'ready')
        ORDER BY bi.created_at DESC
        LIMIT 150
    """).get("rows", [])

    autopay_cycles = run_sql("""
        SELECT c.id AS cycle_id, c.cycle_month, c.cluster_key, c.cluster_name,
               c.source_bank_id, bank.name AS source_account_name,
               c.payment_due_day, c.due_date, c.status, c.total_amount,
               c.funded_confirmed_at, c.completed_at, c.last_notified_stage,
               c.notes, c.created_at, c.updated_at,
               i.id AS item_id, i.card_account_id, card.name AS card_account_name,
               i.statement_amount, i.status AS item_status,
               i.bank_out_txn_id, i.card_in_txn_id
        FROM public.card_autopay_cycles c
        LEFT JOIN public.card_autopay_items i ON i.cycle_id = c.id
        LEFT JOIN public.accounts bank ON bank.id = c.source_bank_id
        LEFT JOIN public.accounts card ON card.id = i.card_account_id
        ORDER BY c.due_date ASC, c.cycle_month ASC, i.created_at ASC
    """).get("rows", [])

    services = run_sql("""
        SELECT
            s.id, s.name, s.code, s.price_per_cycle, s.total_slots, s.is_active,
            s.account_id, a.name AS account_name
        FROM public.services s
        LEFT JOIN public.accounts a ON a.id = s.account_id
        ORDER BY s.is_active DESC, s.name ASC
    """).get("rows", [])

    subscriptions = run_sql("""
        SELECT
            sub.id, sub.service_id, srv.name AS service_name, srv.code AS service_code,
            srv.price_per_cycle AS service_price, srv.total_slots,
            sub.slot_number, sub.person_id, p.name AS person_name, p.label AS person_label,
            sub.account_id, a.name AS account_name,
            sub.is_active, sub.is_synced,
            substr(CAST(sub.next_due AS TEXT), 1, 10) AS next_due,
            substr(CAST(sub.prepaid_until AS TEXT), 1, 10) AS prepaid_until,
            substr(CAST(sub.last_synced_at AS TEXT), 1, 16) AS last_synced_at
        FROM public.subscriptions sub
        LEFT JOIN public.services srv ON srv.id = sub.service_id
        LEFT JOIN public.people p ON p.id = sub.person_id
        LEFT JOIN public.accounts a ON a.id = sub.account_id
        ORDER BY srv.name ASC, sub.slot_number ASC
    """).get("rows", [])

    cashback_rules = run_sql("""
        SELECT
            cr.account_id, a.name AS account_name, cr.category_id,
            COALESCE(c.name, 'Lĩnh vực khác') AS category_name,
            cr.rate, cr.fixed_amount, cr.max_budget, cr.min_cycle_spend,
            cr.merchant_match, cr.sub_caps
        FROM public.cashback_rules cr
        JOIN public.accounts a ON a.id = cr.account_id
        LEFT JOIN public.categories c ON c.id = cr.category_id
        WHERE COALESCE(cr.is_excluded, false) = false
        ORDER BY a.name ASC, cr.rate DESC
    """).get("rows", [])

    reconciliation_rows = run_sql("""
        SELECT id, account_id, cluster_key, checkpoint_at, anchor_txn_id,
               verified_available_balance, verified_utilized_debt, verified_own_balance,
               reconciled_by, is_locked, notes
        FROM public.reconciliation_checkpoints
        ORDER BY checkpoint_at DESC
    """).get("rows", [])
    latest_reconciliation = {}
    for checkpoint in reconciliation_rows:
        cluster_key = checkpoint.get("cluster_key") or checkpoint.get("account_id")
        if cluster_key and cluster_key not in latest_reconciliation:
            latest_reconciliation[cluster_key] = checkpoint
    for balance in balances:
        root_id = balance.get("parent_id") or balance.get("account_id")
        cluster_key = (
            f"credit-card:{root_id}"
            if balance.get("type") == "credit_card"
            else f"account:{balance.get('account_id')}"
        )
        balance["last_reconciliation"] = latest_reconciliation.get(cluster_key)

    volunteer = {
        "total_principal_installment": None,
        "total_shared_cashback": None,
        "total_real_cashback": None,
        "total_volunteer_cashback_cost": None,
        "savings_interest_offset": None,
        "net_volunteer_balance": None,
        "detail": [],
        "data_completeness": "partial",
        "limitations": [
            "Snapshot data does not establish transaction-level real cashback or allocated savings interest."
        ],
    }

    snapshot = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "balances": balances,
        "people": people,
        "recent_txns": recent_txns,
        "cashback": cashback,
        "cashback_rules": cashback_rules,
        "debts": debts,
        "batches": batches,
        "autopay_cycles": autopay_cycles,
        "services": services,
        "subscriptions": subscriptions,
        "volunteer": volunteer,
    }
    with open(SNAPSHOT_PATH, "w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False, indent=2)
    return snapshot


def sync_person_sheet(person_query, cycle_tag=None):
    """Push FULL_SYNC using the person's live cycle/year sheet mode."""
    p_rows = run_sql("""
        SELECT
            p.id, p.name, p.label,
            COALESCE(p.sheet_mode, 'cycle') AS sheet_mode,
            COALESCE(NULLIF(dc.sheet_url, ''), CASE WHEN p.sheet_url LIKE 'https://script.google.com/%' THEN p.sheet_url ELSE NULL END) AS gas_url,
            COALESCE(
                NULLIF(dc.spreadsheet_url, ''),
                CASE
                    WHEN LOWER(COALESCE(p.sheet_mode, '')) = 'year'
                    THEN COALESCE(NULLIF(p.sheet_year_url, ''), p.sheet_url)
                    ELSE p.sheet_url
                END
            ) AS spreadsheet_url,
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

    raw_cycle_tag = str(cycle_tag).strip()
    sheet_mode = "year" if str(person.get("sheet_mode") or "cycle").strip().lower() == "year" else "cycle"
    shared_people = [person]
    if person.get("spreadsheet_url"):
        shared_people = run_sql("""
            SELECT
                p.id, p.name, p.label,
                COALESCE(p.sheet_mode, 'cycle') AS sheet_mode
            FROM public.people p
            LEFT JOIN public.deploy_configs dc
              ON dc.person_id = p.id AND dc.type = 'people_sync'
            WHERE COALESCE(
                    NULLIF(dc.spreadsheet_url, ''),
                    CASE
                        WHEN LOWER(COALESCE(p.sheet_mode, '')) = 'year'
                        THEN COALESCE(NULLIF(p.sheet_year_url, ''), p.sheet_url)
                        ELSE p.sheet_url
                    END
                  ) = $1
              AND LOWER(COALESCE(p.sheet_mode, 'cycle')) = $2
              AND COALESCE(
                    NULLIF(dc.sheet_url, ''),
                    CASE WHEN p.sheet_url LIKE 'https://script.google.com/%' THEN p.sheet_url ELSE NULL END
                  ) = $3
            ORDER BY p.name
        """, [person["spreadsheet_url"], sheet_mode, sheet_url]).get("rows", []) or [person]
    person_ids = [row["id"] for row in shared_people]
    person_names = {row["id"]: row.get("label") or row["name"] for row in shared_people}
    person_placeholders = ", ".join(f"${index + 1}::uuid" for index in range(len(person_ids)))
    subscription_rows = run_sql(f"""
        SELECT sub.person_id, srv.name AS service_name, sub.slot_number, srv.total_slots
        FROM public.subscriptions sub
        JOIN public.services srv ON srv.id = sub.service_id
        WHERE sub.person_id IN ({person_placeholders})
          AND sub.is_active = true
          AND srv.is_active = true
    """, person_ids).get("rows", [])
    subscription_slots = {
        (str(row["person_id"]), str(row["service_name"]).lower()): (
            str(row["service_name"]),
            int(row["slot_number"] or 1),
            int(row["total_slots"] or 1),
        )
        for row in subscription_rows
    }
    year_match = re.fullmatch(r"(\d{4})(?:-\d{2})?", raw_cycle_tag) if sheet_mode == "year" else None
    target_year = year_match.group(1) if year_match else None
    target_tab = target_year or raw_cycle_tag
    if target_year:
        cycle_predicate = f"""
            AND (
                COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) = ${len(person_ids) + 1}
                OR COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) LIKE ${len(person_ids) + 2}
            )
        """
        cycle_params = [*person_ids, target_year, f"{target_year}-%"]
    else:
        cycle_predicate = f"""
            AND COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) = ${len(person_ids) + 1}
        """
        cycle_params = [*person_ids, raw_cycle_tag]

    txns = run_sql(f"""
        SELECT
            t.id,
            t.type,
            t.subtype,
            to_char(t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI:SS') AS occurred_at,
            t.notes,
            ROUND(COALESCE(t.amount, 0))::bigint AS amount,
            t.person_id,
            COALESCE(t.cashback_share_percent, 0) AS cashback_share_percent,
            ROUND(COALESCE(t.cashback_share_fixed, 0))::bigint AS cashback_share_fixed,
            COALESCE(
                NULLIF(t.shop_source, ''),
                NULLIF(s.name, ''),
                CASE
                    WHEN LOWER(COALESCE(t.notes, '')) LIKE '%google one%' THEN 'Google One'
                    WHEN LOWER(COALESCE(t.notes, '')) LIKE '%youtube%' THEN 'YouTube'
                    WHEN LOWER(COALESCE(t.notes, '')) LIKE '%icloud%' THEN 'iCloud'
                    ELSE NULL
                END,
                a.name,
                ''
            ) AS shop_source,
            COALESCE(t.recon, '') AS recon,
            COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) AS cycle_tag
        FROM public.transactions t
        LEFT JOIN public.accounts a ON a.id = t.account_id
        LEFT JOIN public.shops s ON s.id = t.shop_id
        WHERE t.person_id IN ({person_placeholders})
          AND t.status = 'posted'
          AND COALESCE(t.is_sync_sheet, true) = true
          {cycle_predicate}
        ORDER BY t.occurred_at ASC, t.created_at ASC
    """, cycle_params).get("rows", [])

    records = []
    for r in txns:
        pct = float(r.get("cashback_share_percent") or 0)
        fix = int(r.get("cashback_share_fixed") or 0)
        notes = r.get("notes") or ""
        if len(shared_people) > 1:
            owner = str(r.get("person_id"))
            label = person_names.get(owner, "Unknown")
            matched_slot = None
            for (person_id, service_key), slot in subscription_slots.items():
                if person_id == owner and service_key in notes.lower():
                    matched_slot = slot
                    break
            if matched_slot:
                service_name, slot_number, total_slots = matched_slot
                notes = f"{label} [{service_name} slot {slot_number}/{total_slots}]: {notes}"
            else:
                notes = f"{label}: {notes}"
        records.append({
            "id": r["id"],
            "type": r["type"],
            "subtype": r.get("subtype"),
            "occurred_at": r["occurred_at"],
            "notes": notes,
            "amount": int(r.get("amount") or 0),
            "cashback_share_percent": pct if pct > 0 else "",
            "cashback_share_fixed": fix if fix > 0 else "",
            "shop_source": r.get("shop_source") or "",
            "recon": r.get("recon") or "",
            "cycle_tag": r.get("cycle_tag") or target_tab,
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
            "cycle_tag": target_tab,
            "target_sheet_tab": target_tab,
            "target_tab": target_tab,
            "requested_cycle_tag": raw_cycle_tag,
            "sheet_mode": sheet_mode,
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
        # FULL_SYNC formatting loop on GAS can exceed 60s on large cycles
        with opener.open(req, timeout=180) as resp:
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
            "sheet_people": [row["name"] for row in shared_people],
            "cycle_tag": cycle_tag,
            "http_code": e.code,
            "error": err_body[:400],
        }

    return {
        "status": "ok",
        "person": person["name"],
        "sheet_people": [row["name"] for row in shared_people],
        "sheet_mode": sheet_mode,
        "cycle_tag": raw_cycle_tag,
        "target_tab": target_tab,
        "synced_count": len(records),
        "synced_transaction_ids": [record["id"] for record in records],
        "spreadsheet_url": person.get("spreadsheet_url"),
        "gas_response": gas_resp,
    }


def build_chat_balance_card(txn_result, person_name=None, sheet_sync_result=None, use_direct=False):
    """Build a ready-to-paste Markdown Balance Receipt Card for chat responses after submitting a transaction."""
    req_acct = txn_result.get("requested_account")
    exec_acct = txn_result.get("executed_account")
    names = list({n for n in [req_acct, exec_acct] if n})
    acct_rows = []
    if names:
        acct_rows = run_sql("""
            SELECT v.account_name, v.type, v.account_number, v.own_balance, v.available_balance,
                   v.effective_credit_limit, a.image_url
            FROM public.v_account_available_balance v
            JOIN public.accounts a ON a.id = v.account_id
            WHERE v.account_name IN (SELECT unnest(?))
            ORDER BY v.account_name
        """, [names], direct=use_direct).get("rows", [])

    debt_row = None
    cycle_tag = txn_result.get("debt_cycle_tag") or txn_result.get("persisted_cycle_tag")
    if person_name:
        d_rows = run_sql("""
            SELECT person_name, debt_cycle_tag, total_final_price, total_repaid, net_debt, txn_count
            FROM public.v_person_cycle_debt
            WHERE LOWER(person_name) = LOWER(TRIM(?))
              AND debt_cycle_tag = $2
            LIMIT 1
        """, [person_name, cycle_tag], direct=use_direct).get("rows", [])
        if d_rows:
            debt_row = d_rows[0]

    lines = [
        "### 💳 Biên Lai Giao Dịch & Số Dư Tức Thời (Live Balance Card)",
        f"- **Giao dịch:** `{txn_result.get('notes') or '—'}` • **Số tiền:** **`{fmt_vnd(txn_result.get('amount'))}`** (`{txn_result.get('type')}` / `{txn_result.get('subtype') or 'standard'}`)",
    ]
    if txn_result.get("yield_pocket_routed"):
        lines.append(f"- **Luồng Hũ Sinh Lời (2-Hop):** 🌱 `{req_acct}` ➔ 🏦 `{exec_acct}` ➔ 👤 `{person_name or 'Đích'}`")
    lines.append("")
    lines.append("| Tài khoản / Thẻ | Loại | Số TK | Số dư riêng (`Own`) | Khả dụng hợp nhất (`Available`) |")
    lines.append("| :--- | :--- | :--- | ---: | ---: |")
    for a in acct_rows:
        lines.append(
            f"| **{a['account_name']}** | `{a['type']}` | `{a.get('account_number') or '—'}` | **{fmt_vnd(a.get('own_balance'))}** | **{fmt_vnd(a.get('available_balance'))}** |"
        )
    if debt_row:
        lines.append("")
        lines.append(
            f"- 🤝 **Công nợ `{debt_row['person_name']}` (Kỳ `{debt_row['debt_cycle_tag']}`):** Tổng phải thu `{fmt_vnd(debt_row['total_final_price'])}` • Đã trả `{fmt_vnd(debt_row['total_repaid'])}` • **Còn nợ ròng: `{fmt_vnd(debt_row['net_debt'])}`** ({debt_row['txn_count']} GD)"
        )
    if sheet_sync_result and sheet_sync_result.get("status") == "ok":
        lines.append(f"- 📊 **Google Sheet Sync:** ✅ Đã đồng bộ `{sheet_sync_result.get('synced_count')}` dòng lên Sheet kỳ `{cycle_tag}`.")
    return "\n".join(lines)


def call_finance_write(operation, arguments, confirm=False):
    base = load_env_var("MCP_ENDPOINT") or load_env_var(
        "BRIDGE_BASE_URL", load_env_var("BRIDGE_URL", "https://finance-manage-ag-bridge.namnt05.workers.dev")
    )
    token = load_env_var("BRIDGE_API_TOKEN", "")
    if not token:
        raise RuntimeError("BRIDGE_API_TOKEN is required for batch-sheet writes")
    path = urlparse(base).path.rstrip("/")
    endpoint = base if path.endswith("/mcp/os") else f"{base.rstrip('/')}{'/os' if path.endswith('/mcp') else '/mcp/os'}"
    body = json.dumps({
        "jsonrpc": "2.0",
        "id": "neon-cli-batch-sheet",
        "method": "tools/call",
        "params": {
            "name": "finance_write",
            "arguments": {"operation": operation, "arguments": arguments, "confirm": bool(confirm)},
        },
    }).encode("utf-8")
    request = urllib.request.Request(endpoint, data=body, headers={
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream, */*",
        "X-Bridge-Token": token,
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Origin": f"{urlparse(endpoint).scheme}://{urlparse(endpoint).netloc}",
    }, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"Finance MCP returned HTTP {error.code}") from None
    except Exception as error:
        raise RuntimeError(f"Finance MCP request failed: {error.__class__.__name__}") from None
    if payload.get("error"):
        raise RuntimeError(payload["error"].get("message", "Finance MCP returned an error"))
    content = payload.get("result", {}).get("content", [])
    text = next((item.get("text") for item in content if isinstance(item, dict) and item.get("text")), None)
    if not text:
        raise RuntimeError("Finance MCP returned no tool result")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {"text": text}


def cmd_batch_sheet(args):
    try:
        arguments = json.loads(args.arguments_json)
    except json.JSONDecodeError as error:
        raise SystemExit(f"Invalid --arguments-json: {error.msg}") from None
    if not isinstance(arguments, dict):
        raise SystemExit("--arguments-json must be a JSON object")
    if args.review_token:
        arguments["review_token"] = args.review_token
    result = call_finance_write(args.operation, arguments, args.confirm)
    print(json.dumps(result, ensure_ascii=False, indent=2))


def cmd_sql(args):
    q = args.query_opt or args.query
    if not q:
        raise SystemExit("Usage: neon_cli.py sql <SQL_QUERY> (or --query <SQL_QUERY>)")
    params = json.loads(args.params) if args.params else []
    res = run_sql(q, params, direct=getattr(args, "direct", False))
    print(json.dumps(res.get("rows", []), ensure_ascii=False, indent=2))


def cmd_context(_args):
    accounts = run_sql("""
        SELECT v.account_name, v.type, v.account_number, v.billing_day,
               v.own_balance, v.available_balance, pa.name AS parent_account_name
        FROM public.v_account_available_balance v
        JOIN public.accounts a ON a.id = v.account_id
        LEFT JOIN public.accounts pa ON pa.id = a.parent_id
        WHERE v.is_active = true
        ORDER BY v.type, v.account_name
    """).get("rows", [])
    people = run_sql("SELECT name, label FROM public.people ORDER BY name").get("rows", [])
    categories = run_sql("SELECT id, name, code FROM public.categories ORDER BY name").get("rows", [])
    shops = run_sql("SELECT id, name FROM public.shops ORDER BY name").get("rows", [])
    print(json.dumps({
        "accounts": accounts,
        "people": people,
        "categories": categories,
        "shops": shops,
        "conventions": {
            "internal_transfer": "Use type='transfer' (or expense/income legs), category='Internal Transfer', notes='Chuyển <Src> -> <Dst>'",
            "yield_withdraw": "Submit expense on Yield Pocket (e.g. 'Vpbank Premier') -> RPC auto-creates 2 legs ('Rút ... -> ...' & 'Từ ... chuyển sang')",
            "card_repay": "Transfer from Bank (expense) + Income on Credit Card, category='Internal Transfer'",
            "category_required": "Every transaction MUST have a valid category_id (never NULL)"
        }
    }, ensure_ascii=False, indent=2))


def cmd_balances(args):
    q = """
    SELECT
        v.account_id, v.account_name, v.type, v.is_active, v.family_root_name, v.is_family,
        v.account_number, v.billing_day, v.payment_due_day, v.own_credit_limit,
        v.effective_credit_limit, v.own_balance, v.available_balance, a.image_url
    FROM public.v_account_available_balance v
    JOIN public.accounts a ON a.id = v.account_id
    WHERE v.is_active = true
    """
    params = []
    if args.type:
        q += " AND v.type = $1"
        params.append(args.type)
    q += " ORDER BY v.type, v.account_name"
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
    q = """
        SELECT
            bi.id AS batch_item_id,
            b.id AS batch_id,
            b.name AS batch_name,
            b.month_year,
            bi.phase_name,
            src.name AS source_bank_type,
            src.name AS source_account_name,
            bi.receiver_name,
            bi.bank_code,
            bi.bank_number,
            bi.amount,
            bi.status AS item_status,
            tgt.name AS target_card_name,
            clr.name AS cleared_linked_bank_name,
            CASE WHEN bi.cleared_account_id IS NOT NULL
                THEN 'LINKED_BANK_WAIT_DEBIT'
                ELSE 'DIRECT_CARD_PAY'
            END AS transfer_mode,
            bi.note,
            bi.created_at
        FROM public.batch_items bi
        JOIN public.batches b ON b.id = bi.batch_id
        LEFT JOIN public.accounts src ON src.id = b.source_account_id
        LEFT JOIN public.accounts tgt ON tgt.id = bi.target_account_id
        LEFT JOIN public.accounts clr ON clr.id = bi.cleared_account_id
        ORDER BY bi.created_at DESC
    """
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
            "people": len(snap["people"]),
            "recent_txns": len(snap["recent_txns"]),
            "cashback": len(snap["cashback"]),
            "debts": len(snap["debts"]),
            "batches": len(snap["batches"]),
        },
    }, ensure_ascii=False, indent=2))


def cmd_sync_sheet(args):
    res = sync_person_sheet(args.person, args.cycle)
    print(json.dumps(res, ensure_ascii=False, indent=2))


def cmd_update_person_sheet_mode(args):
    write_args = {
        "person_name": args.person,
        "changes": {
            "sheet_mode": args.mode,
            **({"sheet_year_url": args.year_url} if getattr(args, "year_url", None) else {}),
        },
        "reason": args.reason,
    }
    preview = call_bridge_mcp_write("update_finance_person", write_args, confirm=False)
    if not args.execute:
        print(json.dumps({"mode": "preview", "preview": preview}, ensure_ascii=False, indent=2))
        return
    confirmed = call_bridge_mcp_write("update_finance_person", write_args, confirm=True)
    print(json.dumps({
        "mode": "executed",
        "preview": preview,
        "result": confirmed,
    }, ensure_ascii=False, indent=2))


def cmd_rollover_debt(args):
    res = run_sql("""
        SELECT public.rollover_person_debt(
            $1::text, $2::text, $3::text, $4::numeric, $5::boolean, now()
        ) AS result
    """, [args.person, args.from_cycle, args.to_cycle, args.amount, bool(args.increase)])
    rows = res.get("rows", [])
    roll_res = rows[0].get("result", {}) if rows else {}

    sync_src = None
    sync_tgt = None
    if not args.no_sync_sheet:
        try:
            sync_src = sync_person_sheet(args.person, args.from_cycle)
            sync_tgt = sync_person_sheet(args.person, args.to_cycle)
        except Exception as e:
            sync_src = {"status": "error", "error": str(e)}

    try:
        generate_vault_snapshot()
    except Exception:
        pass

    print(json.dumps({
        "rollover": roll_res,
        "sheet_sync_source": sync_src,
        "sheet_sync_target": sync_tgt,
    }, ensure_ascii=False, indent=2))


def cmd_repay_debt(args):
    # Resolve person + repay_account + net_debt for cycle
    p_rows = run_sql("""
        SELECT p.id, p.name, a.name AS repay_account_name
        FROM public.people p
        LEFT JOIN public.accounts a ON a.id = p.repay_account_id
        WHERE p.is_active = true AND (lower(p.name) = lower($1) OR lower(p.label) = lower($1))
        LIMIT 1
    """, [args.person]).get("rows", [])
    if not p_rows:
        raise RuntimeError(f"Person '{args.person}' not found")
    p_info = p_rows[0]
    person_name = p_info["name"]
    target_bank = args.account or p_info.get("repay_account_name") or "VPBank"

    d_rows = run_sql("""
        SELECT net_debt
        FROM public.v_person_cycle_debt
        WHERE person_id = $1::uuid AND debt_cycle_tag = $2
        LIMIT 1
    """, [p_info["id"], args.cycle]).get("rows", [])
    net_debt = float(d_rows[0]["net_debt"]) if d_rows else 0.0
    repay_amt = float(args.amount) if args.amount is not None else net_debt
    if repay_amt <= 0:
        raise RuntimeError(f"Nothing to repay for {person_name} cycle {args.cycle} (net_debt={net_debt})")

    occurred = args.occurred_at or datetime.now(timezone.utc).isoformat()
    note_text = args.note or f"Repay {args.cycle}"
    bridge_res = submit_via_bridge({
        "amount": repay_amt,
        "type": "income",
        "account_name": target_bank,
        "person_name": person_name,
        "notes": note_text,
        "occurred_at": occurred,
        "subtype": "repayment",
        "shop_source": target_bank,
        "cashback_share_percent": 0,
        "cashback_share_fixed": 0,
        "persisted_cycle_tag": args.cycle,
        "debt_cycle_tag": args.cycle,
        "category_name": "Debt Repayment",
        "skip_sheet_sync": bool(args.no_sync_sheet),
        "confirm": True,
    })
    txn_result = bridge_res.get("transaction", bridge_res) if isinstance(bridge_res, dict) else {}
    sheet_sync_result = bridge_res.get("sheet_sync") if isinstance(bridge_res, dict) else None

    try:
        generate_vault_snapshot()
    except Exception:
        pass

    chat_card = build_chat_balance_card(txn_result, person_name, sheet_sync_result)
    print(json.dumps({
        "repay_summary": {
            "person": person_name,
            "cycle": args.cycle,
            "amount": repay_amt,
            "target_bank": target_bank,
            "shop": target_bank,
            "note": note_text,
        },
        "transaction": txn_result,
        "updated_account": bridge_res.get("updated_account") if isinstance(bridge_res, dict) else None,
        "sheet_sync": sheet_sync_result,
        "chat_balance_card_markdown": chat_card,
    }, ensure_ascii=False, indent=2))


def cmd_run_services_cron(args):
    target_date = args.date or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    cycle_tag = target_date[:7]
    due_slots = run_sql("""
        SELECT
            sub.id AS sub_id, sub.slot_number, sub.next_due, sub.prepaid_until,
            srv.id AS service_id, srv.name AS service_name, srv.price_per_cycle, srv.total_slots,
            p.id AS person_id, p.name AS person_name, p.label AS person_label,
            COALESCE(a_srv.name, a_sub.name, 'SERVICE_PENDING') AS account_name
        FROM public.subscriptions sub
        JOIN public.services srv ON srv.id = sub.service_id
        LEFT JOIN public.people p ON p.id = sub.person_id
        LEFT JOIN public.accounts a_sub ON a_sub.id = sub.account_id
        LEFT JOIN public.accounts a_srv ON a_srv.id = srv.account_id
        WHERE sub.is_active = true AND srv.is_active = true
          AND (sub.prepaid_until IS NULL OR substr(CAST(sub.prepaid_until AS TEXT), 1, 10) <= $1)
          AND (
              substr(CAST(sub.next_due AS TEXT), 1, 10) <= $1
              OR (
                  substr(CAST(sub.next_due AS TEXT), 1, 10) = date($1, '+1 month')
                  AND NOT EXISTS (
                      SELECT 1
                      FROM public.transactions t
                      WHERE t.person_id = sub.person_id
                        AND t.status = 'posted'
                        AND t.subtype = 'lent'
                        AND COALESCE(t.debt_cycle_tag, t.persisted_cycle_tag) = $2
                        AND t.notes = srv.name || ' ' || $2 || ' (Slot ' ||
                                      sub.slot_number || '/' || srv.total_slots || ')'
                  )
              )
          )
        ORDER BY srv.name, sub.slot_number
    """, [target_date, cycle_tag]).get("rows", [])

    plan = []
    for row in due_slots:
        per_slot = round(float(row["price_per_cycle"] or 0) / max(1, int(row["total_slots"] or 1)))
        plan.append({
            "sub_id": row["sub_id"],
            "service": row["service_name"],
            "slot": f"{row['slot_number']}/{row['total_slots']}",
            "person": row["person_name"],
            "account": row["account_name"],
            "amount": per_slot,
            "cycle": cycle_tag,
            "note": f"{row['service_name']} {cycle_tag} (Slot {row['slot_number']}/{row['total_slots']})",
        })

    if not args.execute:
        print(json.dumps({
            "mode": "dry_run",
            "as_of_date": target_date,
            "due_count": len(plan),
            "items": plan,
            "hint": "Re-run with --execute to create transactions and advance next_due by 1 month.",
        }, ensure_ascii=False, indent=2))
        return

    created = []
    affected_people = set()
    for item in plan:
        bridge_res = submit_via_bridge({
            "amount": item["amount"],
            "type": "expense",
            "account_name": item["account"],
            "person_name": item["person"],
            "notes": item["note"],
            "occurred_at": f"{target_date}T07:15:00+07:00",
            "subtype": "lent",
            "shop_source": item["service"],
            "cashback_share_percent": 0,
            "cashback_share_fixed": 0,
            "persisted_cycle_tag": cycle_tag,
            "debt_cycle_tag": cycle_tag,
            "category_name": "Bills & Utilities",
            "is_sync_sheet": True,
            "idempotency_key": f"services-cron:{cycle_tag}:{item['sub_id']}",
            "skip_sheet_sync": True,
            "confirm": True,
        })
        txn_res = bridge_res.get("transaction", bridge_res) if isinstance(bridge_res, dict) else {}
        run_sql("""
            UPDATE public.subscriptions
            SET next_due = date(substr(CAST(next_due AS TEXT), 1, 10), '+1 month'),
                last_synced_at = CURRENT_TIMESTAMP,
                is_synced = 1
            WHERE id = $1
              AND substr(CAST(next_due AS TEXT), 1, 10) <= $2
        """, [item["sub_id"], target_date])
        created.append({"item": item, "result": txn_res})
        if item["person"]:
            affected_people.add(item["person"])

    sheet_syncs = {}
    if not args.no_sync_sheet:
        for pname in sorted(affected_people):
            try:
                sheet_syncs[pname] = sync_person_sheet(pname, cycle_tag)
            except Exception as e:
                sheet_syncs[pname] = {"status": "error", "error": str(e)}

    try:
        generate_vault_snapshot()
    except Exception:
        pass

    # Send Telegram Cron Report (PASS/FAIL + member split + Google Sheet sync status)
    tg_notify = None
    try:
        bridge_tok = load_env_var("BRIDGE_API_TOKEN", "")
        bridge_base = load_env_var("BRIDGE_URL", "https://finance-manage-ag-bridge.namnt05.workers.dev").rstrip("/")
        if bridge_tok:
            has_err = any(
                (v.get("status") == "error") for v in sheet_syncs.values() if isinstance(v, dict)
            )
            status_tag = "⚠️ PARTIAL" if has_err else "✅ PASS"
            lines = [
                f"🔁 *[Cron Ngày 01 — Chia Dịch Vụ {cycle_tag}] {status_tag}*",
                f"• Số giao dịch `lent` đã tạo: *{len(created)}*",
            ]
            for c in created[:12]:
                it = c.get("item") or {}
                lines.append(f"  • {it.get('person') or '-'}: *{int(round(float(it.get('amount') or 0))):,} ₫* ({it.get('service') or it.get('note') or '-'})")
            if sheet_syncs:
                lines.append("──────────────")
                lines.append("📄 *Kết quả Sync Google Sheet:*")
                for pname, sres in sheet_syncs.items():
                    ok = isinstance(sres, dict) and (sres.get("status") in ("ok", "synced") or sres.get("ok") is True)
                    skipped = isinstance(sres, dict) and sres.get("status") == "skipped"
                    icon = "✅ OK" if ok else ("⚪ Không có Sheet" if skipped else f"⚠️ Lỗi ({sres.get('error', sres)})")
                    lines.append(f"  • *{pname}*: {icon}")
            req = urllib.request.Request(
                f"{bridge_base}/api/notify-telegram",
                data=json.dumps({"text": "\n".join(lines)}, ensure_ascii=False).encode("utf-8"),
                headers={"Content-Type": "application/json", "X-Bridge-Token": bridge_tok, "User-Agent": "finance-cli"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                tg_notify = json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        tg_notify = {"status": "error", "error": str(e)}

    print(json.dumps({
        "mode": "executed",
        "as_of_date": target_date,
        "created_count": len(created),
        "inserted_count": sum(
            1 for entry in created if (entry.get("result") or {}).get("inserted") is True
        ),
        "duplicate_skipped_count": sum(
            1 for entry in created if (entry.get("result") or {}).get("duplicate_skipped") is True
        ),
        "created": created,
        "sheet_syncs": sheet_syncs,
        "telegram_notify": tg_notify,
    }, ensure_ascii=False, indent=2))


def cmd_confirm_refund(args):
    rows = run_sql("""
        SELECT tx.id, tx.amount, tx.notes, tx.from_account_id, fa.name AS target_account_name, p.name AS person_name
        FROM public.transactions tx
        LEFT JOIN public.accounts fa ON fa.id = tx.from_account_id
        LEFT JOIN public.people p ON p.id = tx.person_id
        WHERE tx.id = $1::uuid
        LIMIT 1
    """, [args.txn_id]).get("rows", [])
    if not rows:
        raise RuntimeError(f"Transaction {args.txn_id} not found")
    tx = rows[0]
    target_acc_id = tx.get("from_account_id")
    target_acc_name = args.account or tx.get("target_account_name")
    if args.account:
        acc_rows = run_sql("SELECT id, name FROM public.accounts WHERE lower(name) = lower($1) LIMIT 1", [args.account]).get("rows", [])
        if not acc_rows:
            raise RuntimeError(f"Target account '{args.account}' not found")
        target_acc_id = acc_rows[0]["id"]
        target_acc_name = acc_rows[0]["name"]
    if not target_acc_id:
        raise RuntimeError("No target account (from_account_id) set on this waiting_refund transaction. Pass --account.")

    run_sql("""
        UPDATE public.transactions
        SET account_id = $2::uuid,
            from_account_id = NULL,
            not_calculate_balance = false,
            recon = 'refunded'
        WHERE id = $1::uuid
    """, [args.txn_id, target_acc_id])
    run_sql("""
        INSERT INTO public.transaction_events (txn_id, event_type, actor_note)
        VALUES ($1::uuid, 'refunded', $2)
    """, [args.txn_id, f"Confirmed refund arrived at {target_acc_name}"])

    try:
        generate_vault_snapshot()
    except Exception:
        pass

    bal = run_sql("SELECT account_name, type, account_number, own_balance, available_balance FROM public.v_account_available_balance WHERE account_id = $1::uuid", [target_acc_id]).get("rows", [])
    print(json.dumps({
        "status": "refunded",
        "txn_id": args.txn_id,
        "target_account": target_acc_name,
        "amount": float(tx.get("amount") or 0),
        "updated_balance": bal[0] if bal else None,
    }, ensure_ascii=False, indent=2))


def cmd_submit_txn(args):
    occurred = args.occurred_at or datetime.now(timezone.utc).isoformat()
    use_direct = getattr(args, "direct", False)
    
    payload = {
        "amount": args.amount,
        "type": args.type,
        "account_name": args.account,
        "person_name": args.person,
        "notes": args.note,
        "occurred_at": occurred,
        "subtype": args.subtype,
        "shop_source": args.shop,
        "cashback_share_percent": args.cashback_share_percent,
        "cashback_share_fixed": args.cashback_share_fixed,
        "persisted_cycle_tag": args.persisted_cycle_tag,
        "debt_cycle_tag": args.debt_cycle_tag,
        "category_name": getattr(args, "category", None),
        "target_account_name": getattr(args, "target_account", None),
        "idempotency_key": getattr(args, "idempotency_key", None),
        "allow_duplicate": True if getattr(args, "allow_duplicate", False) else None,
        "skip_sheet_sync": bool(args.no_sync_sheet),
        "confirm": not bool(getattr(args, "dry_run", False)),
    }
    bridge_res = submit_via_bridge(payload)
    if getattr(args, "dry_run", False):
        print(json.dumps({"mode": "dry_run", "preview": bridge_res}, ensure_ascii=False, indent=2))
        return

    txn_result = bridge_res.get("transaction", bridge_res) if isinstance(bridge_res, dict) else {}
    sheet_sync_result = bridge_res.get("sheet_sync") if isinstance(bridge_res, dict) else None

    try:
        generate_vault_snapshot()
    except Exception as e:
        sys.stderr.write(f"[warn] Snapshot refresh skipped: {e}\n")

    # Skip chat card in direct mode: Turso libsql doesn't handle PostgreSQL ANY($1::text[])
    if not use_direct:
        chat_card = build_chat_balance_card(txn_result, args.person, sheet_sync_result, use_direct=use_direct)
    else:
        chat_card = f"*✅ Direct mode: transaction submitted*"

    print(json.dumps({
        "transaction": txn_result,
        "updated_account": bridge_res.get("updated_account") if isinstance(bridge_res, dict) else None,
        "updated_target_account": bridge_res.get("updated_target_account") if isinstance(bridge_res, dict) else None,
        "sheet_sync": sheet_sync_result,
        "chat_balance_card_markdown": chat_card,
    }, ensure_ascii=False, indent=2))


def cmd_update_txn(args):
    found = run_sql("""
        SELECT t.id, t.type, t.subtype, t.occurred_at, t.notes, t.amount, t.final_price, t.shop_source,
               t.from_account_id, fa.name AS target_account_name,
               COALESCE(t.is_sync_sheet, true) AS is_sync_sheet,
               t.debt_cycle_tag, t.persisted_cycle_tag,
               a.name AS account_name, p.name AS person_name
        FROM public.transactions t
        LEFT JOIN public.accounts a ON a.id = t.account_id
        LEFT JOIN public.accounts fa ON fa.id = t.from_account_id
        LEFT JOIN public.people p ON p.id = t.person_id
        WHERE t.id = $1::uuid
        LIMIT 1
    """, [args.txn_id]).get("rows", [])
    if not found:
        sys.exit(f"Transaction not found: {args.txn_id}")
    before = found[0]

    sets, params = [], []
    def p(val):
        params.append(val)
        return f"${len(params)}"

    if args.type is not None:
        sets.append(f"type = {p(args.type)}")
    if args.subtype is not None:
        st_val = None if args.subtype.strip().lower() in ("", "null", "none") else args.subtype.strip().lower()
        sets.append(f"subtype = {p(st_val)}")
    if args.occurred_at is not None:
        sets.append(f"occurred_at = {p(args.occurred_at)}::timestamptz")
    target_name_resolved = before.get("target_account_name")
    if args.target_account is not None:
        if args.target_account.strip().lower() in ("", "null", "none"):
            sets.append(f"from_account_id = {p(None)}::uuid")
            target_name_resolved = None
        else:
            ar = run_sql("SELECT id, name FROM public.accounts WHERE LOWER(name) = LOWER(TRIM($1)) LIMIT 1", [args.target_account]).get("rows", [])
            if not ar:
                sys.exit(f"Target account not found: {args.target_account}")
            sets.append(f"from_account_id = {p(ar[0]['id'])}::uuid")
            target_name_resolved = ar[0]["name"]
    if args.note is not None:
        sets.append(f"notes = {p(args.note)}")
    if args.shop is not None:
        sets.append(f"shop_source = {p(args.shop)}")
    if args.amount is not None:
        ref = p(float(args.amount))
        sets.append(f"amount = {ref}, final_price = {ref}")
    if args.is_sync_sheet is not None:
        sets.append(f"is_sync_sheet = {p(args.is_sync_sheet == 'true')}")
    if args.category is not None:
        cr = run_sql("SELECT id FROM public.categories WHERE LOWER(name) = LOWER(TRIM($1)) OR LOWER(COALESCE(code,'')) = LOWER(TRIM($1)) LIMIT 1", [args.category]).get("rows", [])
        if not cr:
            sys.exit(f"Category not found: {args.category}")
        sets.append(f"category_id = {p(cr[0]['id'])}::uuid")

    if not sets:
        print(json.dumps({"status": "no_changes", "before": before}, ensure_ascii=False, indent=2))
        return

    id_ref = p(args.txn_id)
    after_rows = run_sql(f"""
        UPDATE public.transactions SET {', '.join(sets)} WHERE id = {id_ref}::uuid
        RETURNING id, type, subtype, occurred_at, notes, amount, final_price, shop_source, from_account_id, is_sync_sheet, category_id, persisted_cycle_tag, debt_cycle_tag
    """, params).get("rows", [])

    sheet_sync = None
    if before.get("person_name") and (before.get("is_sync_sheet") or args.is_sync_sheet is not None) and not args.no_sync_sheet:
        cyc = before.get("debt_cycle_tag") or before.get("persisted_cycle_tag")
        try:
            sheet_sync = sync_person_sheet(before["person_name"], cyc)
        except Exception as e:
            sheet_sync = {"status": "error", "error": str(e)}

    if not args.no_snapshot:
        try:
            generate_vault_snapshot()
        except Exception:
            pass

    bal = run_sql("SELECT account_name, own_balance, available_balance, (COALESCE(effective_credit_limit,0) - COALESCE(available_balance,0)) AS utilized_debt FROM public.v_account_available_balance WHERE LOWER(account_name) = LOWER($1)", [before["account_name"]]).get("rows", [])
    tbal = run_sql("SELECT account_name, own_balance, available_balance, (COALESCE(effective_credit_limit,0) - COALESCE(available_balance,0)) AS utilized_debt FROM public.v_account_available_balance WHERE LOWER(account_name) = LOWER($1)", [target_name_resolved]).get("rows", []) if target_name_resolved else []
    print(json.dumps({
        "status": "updated",
        "before": before,
        "after": {**after_rows[0], "target_account_name": target_name_resolved} if after_rows else None,
        "sheet_sync": sheet_sync,
        "updated_account": bal[0] if bal else None,
        "updated_target_account": tbal[0] if tbal else None,
    }, ensure_ascii=False, indent=2))


def cmd_submit_batch(args):
    raw_items = open(args.file, "r", encoding="utf-8").read() if args.file else args.json
    items = json.loads(raw_items)
    if not isinstance(items, list) or not items:
        raise SystemExit("submit-batch expects a non-empty JSON array")

    transactions = []
    normalized_items = []
    sync_targets = set()
    for it in items:
        occurred = it.get("occurred_at") or datetime.now(timezone.utc).isoformat()
        normalized = {
            "amount": it["amount"],
            "type": it["type"],
            "account_name": it.get("account") or it.get("account_name"),
            "person_name": it.get("person") or it.get("person_name"),
            "notes": it.get("note") or it.get("notes"),
            "occurred_at": occurred,
            "subtype": it.get("subtype"),
            "shop_source": it.get("shop") or it.get("shop_source"),
            "cashback_share_percent": it.get("cashback_share_percent", 0),
            "cashback_share_fixed": it.get("cashback_share_fixed", 0),
            "category_name": it.get("category") or it.get("category_name"),
            "target_account_name": it.get("target_account") or it.get("target_account_name"),
            "is_sync_sheet": it.get("is_sync_sheet"),
            "idempotency_key": it.get("idempotency_key"),
            "allow_duplicate": True if it.get("allow_duplicate") else None,
        }
        transactions.append({key: value for key, value in normalized.items() if value is not None})
        normalized_items.append(it)

    batch_payload = {
        "transactions": transactions,
        "sync_sheet": False,
        "idempotency_key": args.idempotency_key or "cli-batch:" + hashlib.sha256(
            json.dumps(transactions, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest(),
    }
    preview = call_bridge_mcp_write(
        "submit_finance_transactions_batch",
        batch_payload,
        confirm=False,
    )
    if args.dry_run:
        print(json.dumps({"mode": "dry_run", "preview": preview}, ensure_ascii=False, indent=2))
        return

    committed = call_bridge_mcp_write(
        "submit_finance_transactions_batch",
        batch_payload,
        confirm=True,
    )
    committed_receipt = committed.get("result", committed) if isinstance(committed, dict) else {}
    results = committed_receipt.get("results") or []
    if len(results) != len(items):
        raise RuntimeError(
            f"Batch returned {len(results)} receipts for {len(items)} transactions; "
            f"response={json.dumps(committed, ensure_ascii=False)}"
        )

    for index, result in enumerate(results):
        txn_res = result.get("transaction", result) if isinstance(result, dict) else {}
        if not isinstance(txn_res.get("id"), str):
            raise RuntimeError(f"Batch item {index} has no UUID receipt; refusing to sync.")
        it = normalized_items[index]
        p_name = it.get("person") or it.get("person_name")
        is_sync = it.get("is_sync_sheet")
        if p_name and not args.no_sync_sheet and is_sync is not False:
            cyc = txn_res.get("debt_cycle_tag") or txn_res.get("persisted_cycle_tag")
            if cyc:
                sync_targets.add((p_name, cyc))

    sheet_syncs = []
    for p_name, cyc in sorted(sync_targets):
        try:
            sheet_syncs.append({"person": p_name, "cycle": cyc, "result": sync_person_sheet(p_name, cyc)})
        except Exception as e:
            sheet_syncs.append({"person": p_name, "cycle": cyc, "error": str(e)})

    if not args.no_snapshot:
        try:
            generate_vault_snapshot()
        except Exception as e:
            sys.stderr.write(f"[warn] Snapshot refresh skipped: {e}\n")

    print(json.dumps({
        "mode": "executed",
        "count": len(results),
        "inserted_count": committed_receipt.get("inserted_count"),
        "duplicate_skipped_count": committed_receipt.get("duplicate_skipped_count"),
        "preview": preview,
        "results": results,
        "updated_accounts": committed_receipt.get("updated_accounts"),
        "updated_debts": committed_receipt.get("updated_debts"),
        "sheet_syncs": sheet_syncs,
        "errors": [],
    }, ensure_ascii=False, indent=2))


def cmd_delete_txn(args):
    res = call_bridge_mcp_write(
        "delete_finance_transaction",
        {
            "txn_id": args.txn_id,
            "reason": args.reason,
            "override_lock": True if args.override_lock else None,
        },
        confirm=not bool(args.dry_run),
    )
    if not args.dry_run and not args.no_snapshot:
        try:
            generate_vault_snapshot()
        except Exception as e:
            sys.stderr.write(f"[warn] Snapshot refresh skipped: {e}\n")
    print(json.dumps(res, ensure_ascii=False, indent=2))


def cmd_memory_set(args):
    now = datetime.now(timezone.utc).isoformat()
    mem_id = str(uuid.uuid4())
    direct = bool(getattr(args, "direct", False))
    run_sql(
        """
        INSERT INTO agent_memories (id, scope, key, content, confidence, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (scope, key) DO UPDATE SET
          content = excluded.content,
          confidence = excluded.confidence,
          updated_at = excluded.updated_at
        """,
        [mem_id, args.scope, args.key, args.content, float(args.confidence), now],
        direct=direct,
    )
    rows = run_sql(
        """
        SELECT id, scope, key, content, confidence, updated_at
        FROM agent_memories
        WHERE scope = $1 AND key = $2
        LIMIT 1
        """,
        [args.scope, args.key],
        direct=direct,
    ).get("rows", [])
    memory = rows[0] if rows else {
        "id": mem_id,
        "scope": args.scope,
        "key": args.key,
        "content": args.content,
        "confidence": float(args.confidence),
        "updated_at": now,
    }
    print(json.dumps({"status": "ok", "memory": memory}, ensure_ascii=False, indent=2))


def cmd_memory_get(args):
    direct = bool(getattr(args, "direct", False))
    where = []
    params = []
    if args.scope:
        params.append(args.scope)
        where.append(f"scope = ${len(params)}")
    if args.key:
        params.append(args.key)
        where.append(f"key = ${len(params)}")
    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    rows = run_sql(
        f"""
        SELECT id, scope, key, content, confidence, updated_at
        FROM agent_memories
        {where_sql}
        ORDER BY scope ASC, updated_at DESC, key ASC
        """,
        params,
        direct=direct,
    ).get("rows", [])
    print(json.dumps({"count": len(rows), "memories": rows}, ensure_ascii=False, indent=2))


def cmd_memory_delete(args):
    direct = bool(getattr(args, "direct", False))
    run_sql(
        "DELETE FROM agent_memories WHERE scope = $1 AND key = $2",
        [args.scope, args.key],
        direct=direct,
    )
    print(json.dumps({
        "status": "deleted",
        "scope": args.scope,
        "key": args.key,
    }, ensure_ascii=False, indent=2))


def cmd_memory_episode(args):
    direct = bool(getattr(args, "direct", False))
    now = datetime.now(timezone.utc).isoformat()
    episode_id = str(uuid.uuid4())
    raw_entities = args.entities if args.entities is not None else "[]"
    try:
        parsed_entities = json.loads(raw_entities)
    except json.JSONDecodeError as e:
        raise SystemExit(f"Invalid --entities JSON: {e}")
    entities_json = json.dumps(parsed_entities, ensure_ascii=False)
    run_sql(
        """
        INSERT INTO agent_episodes (id, channel, summary, entities_json, created_at)
        VALUES ($1, $2, $3, $4, $5)
        """,
        [episode_id, args.channel, args.summary, entities_json, now],
        direct=direct,
    )
    print(json.dumps({
        "status": "ok",
        "episode": {
            "id": episode_id,
            "channel": args.channel,
            "summary": args.summary,
            "entities_json": entities_json,
            "created_at": now,
        },
    }, ensure_ascii=False, indent=2))


def cmd_memory_episodes(args):
    direct = bool(getattr(args, "direct", False))
    limit = max(1, min(int(args.limit), 200))
    if args.channel:
        rows = run_sql(
            """
            SELECT id, channel, summary, entities_json, created_at
            FROM agent_episodes
            WHERE channel = $1
            ORDER BY created_at DESC
            LIMIT $2
            """,
            [args.channel, limit],
            direct=direct,
        ).get("rows", [])
    else:
        rows = run_sql(
            """
            SELECT id, channel, summary, entities_json, created_at
            FROM agent_episodes
            ORDER BY created_at DESC
            LIMIT $1
            """,
            [limit],
            direct=direct,
        ).get("rows", [])
    print(json.dumps({"count": len(rows), "episodes": rows}, ensure_ascii=False, indent=2))


def main():
    parser = argparse.ArgumentParser(description="Zero-Dependency Finance CLI (Turso/Bridge primary)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_sql = sub.add_parser("sql", help="Run parameterized SQL query")
    p_sql.add_argument("query", nargs="?", default=None, help="SQL query string")
    p_sql.add_argument("--query", dest="query_opt", default=None, help="SQL query string (flag alias)")
    p_sql.add_argument("--params", help="JSON array of parameters", default=None)
    p_sql.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql")
    p_sql.set_defaults(func=cmd_sql)

    p_batch_sheet = sub.add_parser("batch-sheet", help="Preview/confirm an Auto-Pay batch upsert or exact Sheet row prune via finance_write")
    p_batch_sheet.add_argument("--operation", choices=["upsert_card_autopay_batch", "prune_batch_sheet_rows"], required=True)
    p_batch_sheet.add_argument("--arguments-json", required=True, help="JSON object arguments for the selected batch operation")
    p_batch_sheet.add_argument("--confirm", action="store_true", help="Execute only after reviewing the preview")
    p_batch_sheet.add_argument("--review-token", default=None, help="Unexpired review token from the preview")
    p_batch_sheet.set_defaults(func=cmd_batch_sheet)

    p_ctx = sub.add_parser("context", help="One-shot preflight context: active accounts, people, categories, shops & conventions")
    p_ctx.set_defaults(func=cmd_context)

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

    p_sheet_mode = sub.add_parser("update-person-sheet-mode", help="Preview/confirm a person's live Google Sheet mode")
    p_sheet_mode.add_argument("--person", required=True, help="Person name or label")
    p_sheet_mode.add_argument("--mode", choices=["cycle", "year"], required=True)
    p_sheet_mode.add_argument("--year-url", default=None, help="Spreadsheet URL for year-mode shared sheets")
    p_sheet_mode.add_argument("--reason", required=True, help="Audit reason for the configuration update")
    p_sheet_mode.add_argument("--execute", action="store_true", help="Confirm the previewed update")
    p_sheet_mode.set_defaults(func=cmd_update_person_sheet_mode)

    p_roll = sub.add_parser("rollover-debt", help="Roll over person debt from source cycle to target cycle via SERVICE_PENDING")
    p_roll.add_argument("--person", required=True, help="Person name or label")
    p_roll.add_argument("--from-cycle", required=True, help="Source cycle YYYY-MM (e.g. 2026-10)")
    p_roll.add_argument("--to-cycle", required=True, help="Target cycle YYYY-MM (e.g. 2026-11)")
    p_roll.add_argument("--amount", type=float, default=None, help="Optional custom rollover amount (defaults to full net_debt)")
    p_roll.add_argument("--increase", action="store_true", help="Increase debt mode instead of rollover remaining debt")
    p_roll.add_argument("--no-sync-sheet", action="store_true", help="Skip Google Sheet sync")
    p_roll.set_defaults(func=cmd_rollover_debt)

    p_repay = sub.add_parser("repay-debt", help="Repay full/partial person debt for a cycle into their linked bank")
    p_repay.add_argument("--person", required=True, help="Person name or label (e.g. 'Lâm')")
    p_repay.add_argument("--cycle", required=True, help="Debt cycle YYYY-MM (e.g. 2026-11)")
    p_repay.add_argument("--amount", type=float, default=None, help="Optional custom amount (defaults to full net_debt)")
    p_repay.add_argument("--account", default=None, help="Optional target bank override (defaults to person's repay_account)")
    p_repay.add_argument("--note", default=None, help="Optional note (defaults to 'Repay <cycle>')")
    p_repay.add_argument("--occurred-at", default=None)
    p_repay.add_argument("--no-sync-sheet", action="store_true")
    p_repay.set_defaults(func=cmd_repay_debt)

    p_srv = sub.add_parser("run-services-cron", help="Check/execute monthly shared services (Google One, YouTube, iCloud) due slots")
    p_srv.add_argument("--date", default=None, help="As-of date YYYY-MM-DD (defaults to today UTC)")
    p_srv.add_argument("--execute", action="store_true", help="Actually create transactions & advance next_due (default is dry-run)")
    p_srv.add_argument("--no-sync-sheet", action="store_true")
    p_srv.set_defaults(func=cmd_run_services_cron)

    p_conf = sub.add_parser("confirm-refund", help="Confirm a waiting_refund transaction parked in SERVICE_PENDING has arrived at target account")
    p_conf.add_argument("--txn-id", required=True, help="Transaction UUID")
    p_conf.add_argument("--account", default=None, help="Optional target account override")
    p_conf.set_defaults(func=cmd_confirm_refund)

    p_sub = sub.add_parser("submit-txn", help="Submit a transaction via Cloudflare Worker Bridge (Turso) + auto-sync Sheet + refresh Snapshot")
    p_sub.add_argument("--amount", type=float, required=True, help="Positive amount in VND")
    p_sub.add_argument("--type", choices=["expense", "income", "transfer"], required=True)
    p_sub.add_argument("--account", required=True, help="Account or Card name (or Yield Pocket like 'Vpbank Premier')")
    p_sub.add_argument("--person", default=None, help="Person name (optional)")
    p_sub.add_argument("--note", default=None, help="Transaction note")
    p_sub.add_argument("--occurred-at", default=None, help="ISO timestamp (defaults to now)")
    p_sub.add_argument("--subtype", default=None, help="e.g. repayment, lent")
    p_sub.add_argument("--shop", default=None, help="Shop or bank source")
    p_sub.add_argument("--category", default=None, help="Category name (e.g. Food & Dining, Other)")
    p_sub.add_argument("--target-account", default=None, help="Target account name for transfers / card payments")
    p_sub.add_argument("--cashback-share-percent", type=float, default=0)
    p_sub.add_argument("--cashback-share-fixed", type=float, default=0)
    p_sub.add_argument("--persisted-cycle-tag", default=None)
    p_sub.add_argument("--debt-cycle-tag", default=None)
    p_sub.add_argument("--idempotency-key", default=None, help="Optional stable idempotency key for safe retries")
    p_sub.add_argument("--dry-run", action="store_true", help="Preview only (confirm=false), do not write to DB")
    p_sub.add_argument("--allow-duplicate", action="store_true", help="Explicitly allow duplicate transaction inside 10-min window")
    p_sub.add_argument("--no-sync-sheet", action="store_true", help="Skip Google Sheet sync")
    p_sub.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql (use when bridge returns 500)")
    p_sub.set_defaults(func=cmd_submit_txn)

    p_upd = sub.add_parser("update-txn", help="Update an existing transaction (type, subtype, target_account, occurred_at, amount, notes, category, is_sync_sheet)")
    p_upd.add_argument("--txn-id", required=True, help="Transaction UUID")
    p_upd.add_argument("--type", choices=["expense", "income", "transfer"], default=None)
    p_upd.add_argument("--subtype", default=None, help="e.g. lent, repayment, or 'null' to clear")
    p_upd.add_argument("--target-account", default=None, help="Target/linked account name (from_account_id) or 'null' to clear")
    p_upd.add_argument("--occurred-at", default=None, help="ISO timestamp")
    p_upd.add_argument("--amount", type=float, default=None)
    p_upd.add_argument("--note", default=None)
    p_upd.add_argument("--shop", default=None)
    p_upd.add_argument("--category", default=None)
    p_upd.add_argument("--is-sync-sheet", choices=["true", "false"], default=None)
    p_upd.add_argument("--no-sync-sheet", action="store_true", help="Skip Google Sheet sync")
    p_upd.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql")
    p_upd.add_argument("--no-snapshot", action="store_true")
    p_upd.set_defaults(func=cmd_update_txn)

    p_del = sub.add_parser("delete-txn", help="Delete an existing transaction by UUID via Worker Bridge (/mcp/write)")
    p_del.add_argument("--txn-id", required=True, help="Transaction UUID")
    p_del.add_argument("--reason", default=None, help="Optional deletion reason")
    p_del.add_argument("--dry-run", action="store_true", help="Preview only (confirm=false)")
    p_del.add_argument("--override-lock", action="store_true", help="Override reconciliation lock after review")
    p_del.add_argument("--no-sync-sheet", action="store_true", help="Skip Google Sheet sync")
    p_del.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql")
    p_del.add_argument("--no-snapshot", action="store_true", help="Skip Obsidian snapshot refresh")
    p_del.set_defaults(func=cmd_delete_txn)

    p_batch_sub = sub.add_parser("submit-batch", help="Submit multiple transactions in one fast call (JSON array via --json or --file)")
    p_batch_sub.add_argument("--json", default=None, help="JSON array of transaction objects")
    p_batch_sub.add_argument("--file", default=None, help="Path to JSON file containing transaction array")
    p_batch_sub.add_argument("--idempotency-key", default=None, help="Stable request key for safe batch retries")
    p_batch_sub.add_argument("--dry-run", action="store_true", help="Preview the atomic batch without writing")
    p_batch_sub.add_argument("--no-sync-sheet", action="store_true", help="Skip Google Sheet sync")
    p_batch_sub.add_argument("--no-snapshot", action="store_true", help="Skip Obsidian snapshot refresh")
    p_batch_sub.set_defaults(func=cmd_submit_batch)

    p_mem = sub.add_parser("memory", help="Read/write shared Turso agent memories & episode summaries")
    mem_sub = p_mem.add_subparsers(dest="memory_cmd", required=True)

    p_mem_set = mem_sub.add_parser("set", help="Upsert a shared memory entry by (scope, key)")
    p_mem_set.add_argument("--scope", default="global", help="Memory scope (default: global)")
    p_mem_set.add_argument("--key", required=True, help="Unique key within scope")
    p_mem_set.add_argument("--content", required=True, help="Memory content text")
    p_mem_set.add_argument("--confidence", type=float, default=1.0, help="Confidence score 0.0-1.0 (default: 1.0)")
    p_mem_set.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql")
    p_mem_set.set_defaults(func=cmd_memory_set)

    p_mem_get = mem_sub.add_parser("get", help="Query shared memories optionally filtered by scope/key")
    p_mem_get.add_argument("--scope", default=None, help="Filter by memory scope")
    p_mem_get.add_argument("--key", default=None, help="Filter by memory key")
    p_mem_get.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql")
    p_mem_get.set_defaults(func=cmd_memory_get)

    p_mem_del = mem_sub.add_parser("delete", help="Delete a shared memory entry by (scope, key)")
    p_mem_del.add_argument("--scope", default="global", help="Memory scope (default: global)")
    p_mem_del.add_argument("--key", required=True, help="Memory key to delete")
    p_mem_del.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql")
    p_mem_del.set_defaults(func=cmd_memory_delete)

    p_mem_ep = mem_sub.add_parser("episode", help="Record a short session/decision episode summary")
    p_mem_ep.add_argument("--channel", required=True, help="Source channel (e.g. local, discord, telegram)")
    p_mem_ep.add_argument("--summary", required=True, help="Concise episode summary")
    p_mem_ep.add_argument("--entities", default="[]", help="Optional JSON array/object of related entities")
    p_mem_ep.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql")
    p_mem_ep.set_defaults(func=cmd_memory_episode)

    p_mem_eps = mem_sub.add_parser("episodes", help="List recent session/decision episodes")
    p_mem_eps.add_argument("--channel", default=None, help="Optional filter by channel")
    p_mem_eps.add_argument("--limit", type=int, default=10, help="Max episodes to return (default: 10)")
    p_mem_eps.add_argument("--direct", action="store_true", help="Bypass Worker Bridge, query Turso directly via libsql")
    p_mem_eps.set_defaults(func=cmd_memory_episodes)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
