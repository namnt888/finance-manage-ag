#!/usr/bin/env python3
"""Review and normalize strongly identified legacy yield transfers in a local SQLite database."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from datetime import datetime, timezone
from uuid import uuid4


MARKER = re.compile(r"\[txn:([0-9a-fA-F-]{36})\]$")
SUFFIXES = (":yield-out", ":yield-in")


def row_digest(row):
    return hashlib.sha256(json.dumps(row, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def file_digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def balances(db):
    rows = db.execute(
        "SELECT account_id, own_balance, available_balance FROM v_account_available_balance ORDER BY account_id"
    ).fetchall()
    return {row["account_id"]: {"own": row["own_balance"], "family": row["available_balance"]} for row in rows}


def markerless_pairs(db, rows):
    candidates = []
    unmarked = [row for row in rows if row["idempotency_key"] is None and not MARKER.search(row["notes"] or "")]
    for debit in unmarked:
        if debit["type"] != "expense" or debit["account_type"] not in ("bank", "savings") or not debit["parent_id"]:
            continue
        credits = [row for row in unmarked if row["type"] == "income" and row["account_id"] == debit["parent_id"]
                   and row["account_type"] == "bank" and row["amount"] == debit["amount"]
                   and row["occurred_at"] == debit["occurred_at"]]
        roots = db.execute(
            """SELECT * FROM transactions WHERE type='expense' AND account_id=? AND amount=?
               AND (occurred_at=? OR ABS((julianday(occurred_at)-julianday(?))*86400-1)<0.001)""",
            (debit["parent_id"], debit["amount"], debit["occurred_at"], debit["occurred_at"]),
        ).fetchall()
        for credit in credits:
            for root in roots:
                memo = f' ({root["notes"]})' if root["notes"] is not None else ""
                if (debit["notes"] == f'Rút {debit["account_name"]} -> {credit["account_name"]}{memo}'
                        and credit["notes"] == f'Từ {debit["account_name"]} chuyển sang{memo}'):
                    candidates.append((debit["id"], credit["id"], root["id"]))
    counts = {}
    for candidate in candidates:
        for identifier in candidate:
            counts[identifier] = counts.get(identifier, 0) + 1
    return {identifier: root for debit, credit, root in candidates
            if all(counts[identifier] == 1 for identifier in (debit, credit, root))
            for identifier in (debit, credit)}


def account_references(db, accounts):
    owners = {}
    for account in accounts:
        owners.setdefault(account["name"].casefold(), set()).add(account["id"])
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_aliases'").fetchone():
        for alias in db.execute("SELECT alias,target_name FROM agent_aliases WHERE target_type='account'"):
            targets = [row["id"] for row in accounts if row["name"].casefold() == alias["target_name"].casefold()]
            if alias["alias"] and targets:
                owners.setdefault(alias["alias"].casefold(), set()).update(targets)
    return owners


def candidate_inventory(db):
    rows = [dict(row) for row in db.execute(
        """SELECT t.*, a.parent_id, a.name AS account_name, a.type AS account_type, c.name AS category_name
           FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
           LEFT JOIN categories c ON c.id=t.category_id
           WHERE t.idempotency_key LIKE '%:yield-out' OR t.idempotency_key LIKE '%:yield-in'
              OR (t.from_account_id IS NULL AND t.status='posted' AND (
                    t.notes LIKE 'Rút % -> %' OR t.notes LIKE 'Từ % chuyển sang%' OR t.notes LIKE 'Transfer from %'
                    OR (a.parent_id IS NOT NULL AND a.type IN ('bank','savings')
                        AND LOWER(c.name) = 'internal transfer')
                  ))"""
    )]
    accounts = [dict(row) for row in db.execute("SELECT id,name,type,parent_id FROM accounts")]
    references = account_references(db, accounts)
    pocket_ids = {row["id"] for row in accounts if row["parent_id"] and row["type"] in ("bank", "savings")}
    parent_ids = {row["parent_id"] for row in accounts if row["id"] in pocket_ids}
    included, excluded = [], []
    for row in rows:
        notes = row["notes"] or ""
        sources = [account for account in accounts
                   if any(account["id"] in ids and (notes.casefold().startswith(f'từ {name} chuyển sang')
                                                   or notes.casefold() == f'transfer from {name}')
                          for name, ids in references.items())]
        explicit = (row["idempotency_key"] or "").endswith(SUFFIXES) or MARKER.search(notes)
        unrelated = row["account_id"] not in pocket_ids and (
            (len(sources) == 1 and sources[0]["id"] not in pocket_ids)
            or (not sources and row["account_id"] not in parent_ids
                and not any(name in notes.casefold() for name, ids in references.items() if ids & pocket_ids))
        )
        if not explicit and unrelated:
            excluded.append({"id": row["id"], "reason": "outside_yield_scope", "account_id": row["account_id"]})
        else:
            included.append(row)
    return included, excluded


def standalone_pairs(db, rows, reserved):
    accounts = [dict(row) for row in db.execute("SELECT id,name FROM accounts")]
    owners = account_references(db, accounts)
    references = {account["id"]: {name for name, ids in owners.items() if ids == {account["id"]}} for account in accounts}
    debits = [dict(row) for row in db.execute(
        """SELECT t.*, a.parent_id, a.name AS account_name, a.type AS account_type, c.name AS category_name
           FROM transactions t JOIN accounts a ON a.id=t.account_id
           LEFT JOIN categories c ON c.id=t.category_id
           WHERE t.type='expense' AND t.from_account_id IS NULL AND t.idempotency_key IS NULL"""
    )]
    candidates = []
    for credit in rows:
        if credit["type"] != "income" or credit["id"] in reserved:
            continue
        for debit in debits:
            if debit["id"] in reserved or debit["account_id"] == credit["account_id"]:
                continue
            if any(row["account_type"] not in ("bank", "savings") or row["idempotency_key"] is not None
                   or row["from_account_id"] is not None for row in (debit, credit)):
                continue
            if not any(row["parent_id"] for row in (debit, credit)):
                continue
            outgoing_notes = {note for source in references[debit["account_id"]]
                              for target in references[credit["account_id"]]
                              for note in (f'chuyển {source} -> {target}', f'chuyển sang {target}',
                                           f'rút {source} -> {target}', f'transfer to {target}')}
            incoming_notes = {note for source in references[debit["account_id"]]
                              for note in (f'từ {source} chuyển sang', f'transfer from {source}')}
            if (debit["amount"] == credit["amount"] and debit["amount"] is not None and debit["amount"] > 0
                    and debit["occurred_at"] == credit["occurred_at"]
                    and (debit["notes"] or "").casefold() in outgoing_notes
                    and (credit["notes"] or "").casefold() in incoming_notes
                    and all(row["status"] == "posted" and not row["not_calculate_balance"]
                            and (row["category_name"] or "").lower() == "internal transfer" for row in (debit, credit))):
                candidates.append((debit, credit))
    counts = {}
    for pair in candidates:
        for row in pair:
            counts[row["id"]] = counts.get(row["id"], 0) + 1
    return [pair for pair in candidates if all(counts[row["id"]] == 1 for row in pair)]


def load_plan(db):
    rows, _ = candidate_inventory(db)
    matched_legacy = markerless_pairs(db, rows)
    pairs = standalone_pairs(db, rows, set(matched_legacy))
    paired_ids = {row["id"] for pair in pairs for row in pair}
    grouped = {}
    for row in rows:
        if row["id"] in paired_ids:
            continue
        key = row["idempotency_key"] or ""
        match = MARKER.search(row["notes"] or "")
        if row["id"] in matched_legacy:
            grouped.setdefault(matched_legacy[row["id"]], []).append(row)
        elif not (key.endswith(SUFFIXES) or match):
            grouped.setdefault("unmarked:" + row["id"], []).append(row)
        else:
            group = match.group(1).lower() if match else "unmarked:" + row["id"]
            grouped.setdefault(group, []).append(row)
    output = []
    for root_id, legs in sorted(grouped.items()):
        if root_id.startswith("unmarked:") and len(legs) == 1 and legs[0]["id"] in grouped:
            continue
        root = db.execute("SELECT * FROM transactions WHERE id=?", (root_id,)).fetchone()
        root = dict(root) if root else None
        out = [r for r in legs if (r["idempotency_key"] or "").endswith(":yield-out")
               or (r["idempotency_key"] is None and r["type"] == "expense")]
        incoming = [r for r in legs if (r["idempotency_key"] or "").endswith(":yield-in")
                    or (r["idempotency_key"] is None and r["type"] == "income")]
        reasons = []
        if not root or len(legs) != 2 or len(out) != 1 or len(incoming) != 1:
            reasons.append("ambiguous_group")
        if root and (root["recon_status"] == "locked" or root["recon_checkpoint_id"]):
            reasons.append("sealed_root")
        if any(r["recon_status"] == "locked" or r["recon_checkpoint_id"] for r in legs):
            reasons.append("sealed_leg")
        new_key = None
        if root and len(legs) == 2 and len(out) == 1 and len(incoming) == 1:
            debit, credit = out[0], incoming[0]
            key = root["idempotency_key"]
            root_category = db.execute("SELECT name FROM categories WHERE id=?", (root["category_id"],)).fetchone()
            if not root_category or root_category["name"].lower() == "internal transfer":
                reasons.append("unverified_external_expense")
            keyed = (key and debit["idempotency_key"] == key + SUFFIXES[0]
                     and credit["idempotency_key"] == key + SUFFIXES[1])
            unkeyed = (
                key is None and debit["idempotency_key"] is None and credit["idempotency_key"] is None
                and debit["notes"] == f'Rút {debit["account_name"]} -> {credit["account_name"]} ({root["notes"]}) [txn:{root["id"]}]'
                and credit["notes"] == f'Từ {debit["account_name"]} chuyển sang ({root["notes"]}) [txn:{root["id"]}]'
            )
            memo = f' ({root["notes"]})' if root["notes"] is not None else ""
            markerless = (
                matched_legacy.get(debit["id"]) == root["id"]
                and matched_legacy.get(credit["id"]) == root["id"]
                and debit["notes"] == f'Rút {debit["account_name"]} -> {credit["account_name"]}{memo}'
                and credit["notes"] == f'Từ {debit["account_name"]} chuyển sang{memo}'
            )
            if not keyed and not unkeyed and not markerless:
                reasons.append("unverified_keys")
            if (debit["type"] != "expense" or credit["type"] != "income" or root["type"] != "expense"
                    or debit["account_type"] not in ("bank", "savings") or credit["account_type"] != "bank"
                    or debit["parent_id"] != credit["account_id"] or root["account_id"] != credit["account_id"]
                    or debit["amount"] is None or debit["amount"] <= 0
                    or debit["amount"] != credit["amount"] or root["amount"] != debit["amount"]
                    or debit["occurred_at"] != credit["occurred_at"]
                    or (not markerless and root["occurred_at"] != debit["occurred_at"])
                    or any(r["status"] != "posted" or r["not_calculate_balance"] for r in (root, debit, credit))
                    or any((r["category_name"] or "").lower() != "internal transfer" for r in (debit, credit))
                    or debit["from_account_id"] is not None or credit["from_account_id"] is not None):
                reasons.append("unexpected_topology")
            nearby = db.execute(
                """SELECT COUNT(*) FROM transactions WHERE amount=? AND occurred_at IN (?,?)
                   AND account_id IN (?,?) AND id NOT IN (?,?,?) AND status='posted'""",
                (debit["amount"], debit["occurred_at"], root["occurred_at"], debit["account_id"], credit["account_id"],
                 root["id"], debit["id"], credit["id"]),
            ).fetchone()[0]
            if nearby:
                reasons.append("ambiguous_same_time_amount")
            new_key = "yield-migration:" + debit["id"]
            if db.execute("SELECT 1 FROM transactions WHERE idempotency_key IN (?,?)", (new_key, new_key + ":paired")).fetchone():
                reasons.append("key_collision")
        entry = {
            "root_id": root_id, "legacy_ids": [row["id"] for row in legs],
            "classification": "blocked" if reasons else "normalize_pair_preserve_expense",
            "blockers": reasons, "new_key": new_key,
            "old_legs": [{k: row[k] for k in ("id", "account_id", "from_account_id", "type", "amount", "occurred_at", "idempotency_key")} for row in legs],
            "root_expense_id": root["id"] if root else None,
            "row_checksums": {row["id"]: row_digest(row) for row in legs},
        }
        if root:
            entry["row_checksums"][root["id"]] = row_digest(root)
        if not reasons:
            entry["new_legs"] = [
                {"id": out[0]["id"], "account_id": out[0]["account_id"], "from_account_id": incoming[0]["account_id"], "idempotency_key": new_key},
                {"id": incoming[0]["id"], "account_id": incoming[0]["account_id"], "from_account_id": out[0]["account_id"], "idempotency_key": new_key + ":paired"},
            ]
        output.append(entry)
    for debit, credit in pairs:
        reasons = ["sealed_leg"] if any(row["recon_status"] == "locked" or row["recon_checkpoint_id"]
                                       for row in (debit, credit)) else []
        key = "yield-migration:" + debit["id"]
        if db.execute("SELECT 1 FROM transactions WHERE idempotency_key IN (?,?)", (key, key + ":paired")).fetchone():
            reasons.append("key_collision")
        entry = {
            "root_id": "pair:" + debit["id"], "root_expense_id": None,
            "legacy_ids": [debit["id"], credit["id"]],
            "classification": "blocked" if reasons else "normalize_standalone_pair",
            "blockers": reasons, "new_key": key,
            "old_legs": [{k: row[k] for k in ("id", "account_id", "from_account_id", "type", "amount", "occurred_at", "idempotency_key")}
                         for row in (debit, credit)],
            "row_checksums": {row["id"]: row_digest(row) for row in (debit, credit)},
        }
        if not reasons:
            entry["new_legs"] = [
                {"id": debit["id"], "account_id": debit["account_id"], "from_account_id": credit["account_id"], "idempotency_key": key},
                {"id": credit["id"], "account_id": credit["account_id"], "from_account_id": debit["account_id"], "idempotency_key": key + ":paired"},
            ]
        output.append(entry)
    return sorted(output, key=lambda group: group["root_id"])


def row_snapshots(db, plan):
    ids = sorted({item for group in plan for item in [group["root_expense_id"], *group["legacy_ids"]] if item})
    return [dict(db.execute("SELECT * FROM transactions WHERE id=?", (item,)).fetchone()) for item in ids]


def resolve_reviewed_groups(db, plan, resolution):
    if not isinstance(resolution, dict) or set(resolution) != {"defer_group_ids", "withdrawal_only"}:
        raise ValueError("resolution requires defer_group_ids and withdrawal_only")
    deferred_ids = resolution["defer_group_ids"]
    if not isinstance(deferred_ids, list) or not all(isinstance(item, str) for item in deferred_ids) or len(set(deferred_ids)) != len(deferred_ids):
        raise ValueError("deferred groups must be unique IDs")
    corrections = resolution["withdrawal_only"]
    if not isinstance(corrections, list):
        raise ValueError("withdrawal_only must be an array")
    by_id = {group["root_id"]: group for group in plan}
    if any(identifier not in by_id for identifier in deferred_ids):
        raise ValueError("deferred group is missing or changed")
    deferred = [by_id.pop(identifier) for identifier in deferred_ids]
    completed = []
    seen = set()
    for correction in corrections:
        if not isinstance(correction, dict) or set(correction) != {"root_id", "debit_id", "credit_id", "cancelled_at"}:
            raise ValueError("correction requires the exact root, debit, credit and cancellation timestamp")
        identifiers = [correction[key] for key in ("root_id", "debit_id", "credit_id")]
        if not all(isinstance(identifier, str) for identifier in identifiers) or len(set(identifiers)) != 3 or seen.intersection(identifiers):
            raise ValueError("correction IDs must be distinct and non-overlapping")
        seen.update(identifiers)
        timestamp = correction["cancelled_at"]
        if not isinstance(timestamp, str) or datetime.fromisoformat(timestamp.replace("Z", "+00:00")).utcoffset() is None:
            raise ValueError("cancellation timestamp must have a timezone")
        root_id, debit_id, credit_id = identifiers
        rows = [db.execute("SELECT * FROM transactions WHERE id=?", (identifier,)).fetchone() for identifier in identifiers]
        if any(row is None for row in rows):
            raise ValueError("correction row is missing")
        root, debit, credit = rows
        key = "yield-migration:" + debit_id
        root_update = {"status": "cancelled", "cancelled_at": timestamp, "idempotency_key": "yield-correction:" + root_id}
        if (all(root[field] == value for field, value in root_update.items())
                and debit["idempotency_key"] == key and credit["idempotency_key"] == key + ":paired"
                and debit["from_account_id"] == credit["account_id"] and credit["from_account_id"] == debit["account_id"]
                and root["type"] == debit["type"] == "expense" and credit["type"] == "income"
                and root["account_id"] == credit["account_id"] and debit["account_id"] != credit["account_id"]
                and root["amount"] == debit["amount"] == credit["amount"]
                and root["occurred_at"] == debit["occurred_at"] == credit["occurred_at"]
                and debit["status"] == credit["status"] == "posted"):
            completed.append(root_id)
            continue
        group = by_id.get(root_id)
        category = db.execute("SELECT name FROM categories WHERE id=?", (root["category_id"],)).fetchone()
        if (not group or group["blockers"] != ["unverified_external_expense"]
                or set(group["legacy_ids"]) != {debit_id, credit_id}
                or debit["type"] != "expense" or credit["type"] != "income"
                or not category or category["name"].lower() != "internal transfer"
                or root["from_account_id"] is not None or root["person_id"] is not None
                or root["cancelled_at"] is not None):
            raise ValueError("correction is not an unlocked, uniquely verified duplicate withdrawal root")
        names = {row["id"]: row["name"] for row in db.execute("SELECT id,name FROM accounts WHERE id IN (?,?)", (debit["account_id"], credit["account_id"]))}
        group.update(classification="correct_withdrawal_only_duplicate_root", blockers=[], root_update=root_update,
                     new_legs=[
                         {"id": debit_id, "account_id": debit["account_id"], "from_account_id": credit["account_id"],
                          "idempotency_key": key, "notes": f'Rút {names[debit["account_id"]]} -> {names[credit["account_id"]]}'},
                         {"id": credit_id, "account_id": credit["account_id"], "from_account_id": debit["account_id"],
                          "idempotency_key": key + ":paired", "notes": f'Từ {names[debit["account_id"]]} chuyển sang'},
                     ])
    if seen.intersection(identifier for group in deferred for identifier in [group["root_expense_id"], *group["legacy_ids"]]):
        raise ValueError("a correction overlaps deferred history")
    return list(by_id.values()), deferred, completed


def project_balances(db, plan):
    projection = sqlite3.connect(":memory:")
    projection.row_factory = sqlite3.Row
    try:
        db.backup(projection)
        for group in plan:
            if group["blockers"]:
                continue
            if group.get("root_update"):
                update = group["root_update"]
                projection.execute("UPDATE transactions SET status=?,cancelled_at=?,idempotency_key=? WHERE id=?",
                                   (update["status"], update["cancelled_at"], update["idempotency_key"], group["root_expense_id"]))
        return balances(projection)
    finally:
        projection.close()


def create_backup(db, directory):
    path = directory / f"yield-backup-{uuid4()}.sqlite"
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    backup = sqlite3.connect(path)
    try:
        db.backup(backup)
    finally:
        backup.close()
    return path, file_digest(path)


def update_output(file, value):
    file.seek(0)
    json.dump(value, file, ensure_ascii=False, indent=2)
    file.write("\n")
    file.truncate()
    file.flush()
    os.fsync(file.fileno())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    parser.add_argument("--database", required=True, help="Local SQLite fixture/dev database path; remote databases are not supported")
    parser.add_argument("--output", required=True, help="New report file, never overwritten")
    parser.add_argument("--backup-dir", required=True, help="Existing private backup directory")
    parser.add_argument("--confirm-local", action="store_true", help="Allow local SQLite apply; never targets Turso")
    parser.add_argument("--reviewed-report", help="Previously reviewed dry-run report for this database")
    parser.add_argument("--resolution-file", help="Reviewed deferred IDs and exact withdrawal-only corrections; dry-run analysis only")
    args = parser.parse_args()
    if args.resolution_file and args.apply:
        parser.error("reviewed resolutions apply only through the guarded libSQL adapter")
    resolution = json.loads(Path(args.resolution_file).read_text()) if args.resolution_file else None
    database = Path(args.database).resolve(strict=True)
    backup_dir = Path(args.backup_dir).resolve(strict=True)
    if not database.is_file() or not backup_dir.is_dir():
        parser.error("database must be a local file and backup-dir an existing directory")
    if args.apply and (not args.confirm_local or not args.reviewed_report):
        parser.error("local apply requires --confirm-local and --reviewed-report; Turso is not supported")
    if (args.confirm_local or args.reviewed_report) and not args.apply:
        parser.error("--confirm-local and --reviewed-report require --apply")
    commit = subprocess.run(
        ["git", "-C", str(Path(__file__).resolve().parent.parent), "rev-parse", "HEAD"],
        capture_output=True, text=True, check=True,
    ).stdout.strip()
    script_sha256 = file_digest(Path(__file__).resolve())
    reviewed = json.loads(Path(args.reviewed_report).read_text()) if args.reviewed_report else None
    fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    output = os.fdopen(fd, "w", encoding="utf-8")
    update_output(output, {"status": "in_progress", "message": "Check the database and backup before retrying."})
    db = sqlite3.connect(f"{database.as_uri()}?mode={'rw' if args.apply else 'ro'}", uri=True)
    db.row_factory = sqlite3.Row
    backup_info = {"status": "not_created", "reason": "dry-run only", "directory": str(backup_dir)}
    try:
        if args.apply:
            backup_path, checksum = create_backup(db, backup_dir)
            backup_info = {"status": "created", "path": str(backup_path), "sha256": checksum}
            update_output(output, {"status": "backup_created", "backup": backup_info, "message": "Check the database before retrying."})
            backup = sqlite3.connect(f"{backup_path.as_uri()}?mode=ro", uri=True)
            backup.row_factory = sqlite3.Row
            try:
                before = balances(backup)
                plan = load_plan(backup)
                snapshots = row_snapshots(backup, plan)
            finally:
                backup.close()
            db.execute("BEGIN IMMEDIATE")
            schema_version = db.execute("PRAGMA schema_version").fetchone()[0]
            row_count = db.execute("SELECT COUNT(*) FROM transactions").fetchone()[0]
            if before != balances(db) or plan != load_plan(db) or snapshots != row_snapshots(db, plan):
                raise ValueError("database changed after backup; no migration applied")
            if (reviewed.get("mode") != "dry-run" or reviewed.get("commit") != commit
                    or reviewed.get("database") != str(database) or reviewed.get("script_sha256") != script_sha256
                    or reviewed.get("schema_version") != schema_version
                    or reviewed.get("transaction_row_count") != row_count
                    or reviewed.get("groups") != plan or reviewed.get("balances_before") != before):
                raise ValueError("database differs from reviewed dry-run; no migration applied")
        else:
            db.execute("BEGIN")
            before = balances(db)
            plan = load_plan(db)
            schema_version = db.execute("PRAGMA schema_version").fetchone()[0]
            row_count = db.execute("SELECT COUNT(*) FROM transactions").fetchone()[0]
        scope_exclusions = candidate_inventory(db)[1]
        deferred, completed = [], []
        if resolution is not None:
            plan, deferred, completed = resolve_reviewed_groups(db, plan, resolution)
        expected_balances = project_balances(db, plan) if resolution is not None else before
        if args.apply and any(group["blockers"] for group in plan):
            raise ValueError("blocked groups require review; no migration applied")
        if args.apply:
            for group in plan:
                for leg in group["new_legs"]:
                    result = db.execute(
                        "UPDATE transactions SET from_account_id=?, idempotency_key=? WHERE id=? AND COALESCE(recon_status,'unreconciled')<>'locked' AND recon_checkpoint_id IS NULL",
                        (leg["from_account_id"], leg["idempotency_key"], leg["id"]),
                    )
                    if result.rowcount != 1:
                        raise ValueError("migration row changed or became sealed; no migration applied")
            after = balances(db)
            if before != after:
                raise ValueError("balance invariant failed; no migration applied")
            remaining = load_plan(db)
            if remaining:
                raise ValueError("migration left unresolved groups; no migration applied")
            db.commit()
        else:
            after = before
            remaining = plan
            db.rollback()
    finally:
        db.close()
    report = {
        "mode": "apply-local" if args.apply else "dry-run", "created_at": datetime.now(timezone.utc).isoformat(),
        "commit": commit, "script_sha256": script_sha256, "database": str(database), "build": None, "schema_version": schema_version,
        "transaction_row_count": row_count,
        "backup": backup_info,
        "balances_before": before,
        "balances_after": after,
        "projection_note": None if args.apply else "Projected balances are not post-apply verification; reviewed root cancellations, if present, are separate data corrections.",
        "groups": plan, "pending_count": sum(group["classification"] != "blocked" for group in remaining),
        "blocked_count": sum(group["classification"] == "blocked" for group in remaining),
        "scope_exclusions": scope_exclusions,
        "deferred_groups": deferred, "completed_corrections": completed,
        "expected_balances": expected_balances,
        "apply_available": "local SQLite only",
    }
    try:
        update_output(output, report)
    except OSError as error:
        if args.apply:
            raise RuntimeError("local migration committed but report writing failed; inspect DB and backup before retrying") from error
        raise
    output.close()
    print(json.dumps({"report": args.output, "pending_count": report["pending_count"], "blocked_count": report["blocked_count"], "apply_available": "local SQLite only"}))


if __name__ == "__main__":
    try:
        main()
    except (OSError, sqlite3.Error, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"migration failed: {error}", file=sys.stderr)
        sys.exit(1)
