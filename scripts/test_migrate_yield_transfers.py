import json
import hashlib
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / "scripts/migrate_yield_transfers.py"


class YieldMigrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "fixture.sqlite"
        self.db = sqlite3.connect(self.path)
        self.db.executescript((ROOT / "database/d1/01_schema.sql").read_text())
        self.db.executescript("""
            INSERT INTO accounts(id,name,type,initial_balance) VALUES ('bank','Bank','bank',1000);
            INSERT INTO accounts(id,name,type,parent_id,initial_balance) VALUES ('pocket','Pocket','savings','bank',500);
            INSERT INTO categories(id,name) VALUES ('internal','Internal Transfer'),('food','Food');
            INSERT INTO transactions(id,amount,final_price,type,account_id,category_id,occurred_at,notes,status,idempotency_key)
            VALUES
              ('e8000000-0000-4000-8000-000000000001',100,100,'expense','bank','food','2026-01-01','lunch','posted','request-key'),
              ('e8000000-0000-4000-8000-000000000002',100,100,'expense','pocket','internal','2026-01-01',
               'Rút Pocket -> Bank (lunch) [txn:e8000000-0000-4000-8000-000000000001]','posted','request-key:yield-out'),
              ('e8000000-0000-4000-8000-000000000003',100,100,'income','bank','internal','2026-01-01',
               'Từ Pocket chuyển sang (lunch) [txn:e8000000-0000-4000-8000-000000000001]','posted','request-key:yield-in');
        """)
        self.db.commit()
        self.addCleanup(self.db.close)

    def run_cli(self, mode, name, *extra):
        output = Path(self.tmp.name) / name
        result = subprocess.run(
            [sys.executable, str(CLI), mode, "--database", str(self.path),
             "--output", str(output), "--backup-dir", self.tmp.name] + list(extra),
            capture_output=True, text=True,
        )
        return result, output

    def test_dry_run_classifies_pair_without_writing_database(self):
        before = self.db.execute("SELECT * FROM transactions ORDER BY id").fetchall()
        result, output = self.run_cli("--dry-run", "report.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual(report["pending_count"], 1)
        self.assertEqual(report["blocked_count"], 0)
        self.assertEqual(report["groups"][0]["classification"], "normalize_pair_preserve_expense")
        self.assertEqual(report["groups"][0]["root_expense_id"], "e8000000-0000-4000-8000-000000000001")
        self.assertEqual(len(report["groups"][0]["new_legs"]), 2)
        self.assertEqual(report["apply_available"], "local SQLite only")
        self.assertEqual(before, self.db.execute("SELECT * FROM transactions ORDER BY id").fetchall())
        self.assertEqual(report["balances_before"], report["balances_after"])

    def test_locked_or_ambiguous_groups_are_blocked(self):
        self.db.execute("UPDATE transactions SET recon_status='locked' WHERE id LIKE '%000002'")
        self.db.execute("""INSERT INTO transactions(id,amount,type,account_id,occurred_at,status)
                           VALUES ('other',100,'expense','bank','2026-01-01','posted')""")
        self.db.commit()
        result, output = self.run_cli("--dry-run", "blocked.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual(report["blocked_count"], 1)
        self.assertIn("sealed_leg", report["groups"][0]["blockers"])
        self.assertIn("ambiguous_same_time_amount", report["groups"][0]["blockers"])
        self.assertNotIn("new_legs", report["groups"][0])

    def test_internal_transfer_root_is_blocked_once_and_retained_in_review(self):
        self.db.execute("UPDATE transactions SET category_id='internal',notes='Rút Pocket -> Bank' WHERE id LIKE '%000001'")
        self.db.execute("UPDATE transactions SET notes=replace(notes,'lunch','Rút Pocket -> Bank') WHERE id NOT LIKE '%000001'")
        self.db.commit()
        result, output = self.run_cli("--dry-run", "invalid-root.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual((report["pending_count"], report["blocked_count"]), (0, 1))
        group = report["groups"][0]
        self.assertEqual(group["blockers"], ["unverified_external_expense"])
        self.assertEqual(len(group["row_checksums"]), 3)
        self.assertEqual(group["root_expense_id"], "e8000000-0000-4000-8000-000000000001")

    def test_apply_fails_closed(self):
        before = self.db.execute("SELECT * FROM transactions ORDER BY id").fetchall()
        result, output = self.run_cli("--apply", "apply.json")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("requires --confirm-local", result.stderr)
        self.assertFalse(output.exists())
        self.assertEqual(before, self.db.execute("SELECT * FROM transactions ORDER BY id").fetchall())

    def test_strongly_marked_unkeyed_group_is_migrated(self):
        self.db.execute("UPDATE transactions SET idempotency_key=NULL")
        self.db.commit()
        result, preview = self.run_cli("--dry-run", "unkeyed-preview.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(preview.read_text())
        self.assertEqual((report["pending_count"], report["blocked_count"]), (1, 0))
        result, output = self.run_cli("--apply", "unkeyed-apply.json", "--confirm-local", "--reviewed-report", str(preview))
        self.assertEqual(result.returncode, 0, result.stderr)
        applied = json.loads(output.read_text())
        self.assertEqual(applied["balances_before"], applied["balances_after"])
        self.assertEqual(applied["pending_count"], 0)
        rows = self.db.execute("SELECT from_account_id,idempotency_key FROM transactions ORDER BY id").fetchall()
        self.assertEqual(rows[1][0], "bank")
        self.assertEqual(rows[2][0], "pocket")
        self.assertEqual(rows[2][1], rows[1][1] + ":paired")

    def test_unkeyed_group_with_changed_marker_text_is_blocked(self):
        self.db.execute("UPDATE transactions SET idempotency_key=NULL")
        self.db.execute("UPDATE transactions SET notes=replace(notes,'Pocket -> Bank','Other -> Bank') WHERE type='expense' AND account_id='pocket'")
        self.db.commit()
        result, output = self.run_cli("--dry-run", "unkeyed-blocked.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        group = json.loads(output.read_text())["groups"][0]
        self.assertEqual(group["classification"], "blocked")
        self.assertIn("unverified_keys", group["blockers"])

    def test_non_yield_child_group_is_blocked(self):
        self.db.execute("UPDATE accounts SET type='investment' WHERE id='pocket'")
        self.db.commit()
        result, output = self.run_cli("--dry-run", "non-yield.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        group = json.loads(output.read_text())["groups"][0]
        self.assertEqual(group["classification"], "blocked")
        self.assertIn("unexpected_topology", group["blockers"])

    def set_markerless_fixture(self):
        self.db.execute("""UPDATE transactions SET notes='Rút Pocket -> Bank (lunch)', idempotency_key=NULL
                           WHERE id LIKE '%000002'""")
        self.db.execute("""UPDATE transactions SET notes='Từ Pocket chuyển sang (lunch)', idempotency_key=NULL
                           WHERE id LIKE '%000003'""")
        self.db.execute("UPDATE transactions SET occurred_at='2026-01-01T00:00:01Z' WHERE id LIKE '%000001'")
        self.db.commit()

    def test_exact_unmarked_legacy_group_is_migrated(self):
        self.set_markerless_fixture()
        result, preview = self.run_cli("--dry-run", "markerless-preview.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(preview.read_text())
        self.assertEqual((report["pending_count"], report["blocked_count"]), (1, 0))
        result, output = self.run_cli("--apply", "markerless-apply.json", "--confirm-local", "--reviewed-report", str(preview))
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual(report["balances_before"], report["balances_after"])
        self.assertEqual(report["pending_count"], 0)
        rows = self.db.execute("SELECT id,from_account_id FROM transactions ORDER BY id").fetchall()
        self.assertEqual(rows[0][1], None)
        self.assertEqual(rows[1][1], "bank")
        self.assertEqual(rows[2][1], "pocket")

    def test_ambiguous_markerless_roots_are_not_guessed(self):
        self.set_markerless_fixture()
        self.db.execute("""INSERT INTO transactions(id,amount,final_price,type,account_id,category_id,occurred_at,notes,status)
            VALUES ('other-root',100,100,'expense','bank','food','2026-01-01T00:00:01Z','lunch','posted')""")
        self.db.commit()
        result, output = self.run_cli("--dry-run", "ambiguous-markerless.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual(report["pending_count"], 0)
        self.assertEqual(report["blocked_count"], 2)
        self.assertTrue(all(group["classification"] == "blocked" for group in report["groups"]))

    def test_reviewed_apply_creates_backup_preserves_expense_and_is_idempotent(self):
        result, preview = self.run_cli("--dry-run", "preview.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        result, output = self.run_cli("--apply", "apply.json", "--confirm-local", "--reviewed-report", str(preview))
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual(report["balances_before"], report["balances_after"])
        self.assertEqual(report["pending_count"], 0)
        self.assertEqual(report["blocked_count"], 0)
        backup = Path(report["backup"]["path"])
        self.assertEqual(hashlib.sha256(backup.read_bytes()).hexdigest(), report["backup"]["sha256"])
        rows = self.db.execute("SELECT id,from_account_id,idempotency_key FROM transactions ORDER BY id").fetchall()
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[0][2], "request-key")
        self.assertEqual(rows[1][1], "bank")
        self.assertEqual(rows[2][1], "pocket")
        self.assertEqual(rows[2][2], rows[1][2] + ":paired")
        result, replay = self.run_cli("--dry-run", "replay.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(replay.read_text())["pending_count"], 0)

    def test_changed_row_or_locked_row_cannot_apply_reviewed_report(self):
        result, preview = self.run_cli("--dry-run", "preview.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.db.execute("UPDATE transactions SET recon_status='locked' WHERE id LIKE '%000002'")
        self.db.commit()
        before = self.db.execute("SELECT * FROM transactions ORDER BY id").fetchall()
        result, output = self.run_cli("--apply", "blocked-apply.json", "--confirm-local", "--reviewed-report", str(preview))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differs from reviewed dry-run", result.stderr)
        self.assertEqual(json.loads(output.read_text())["status"], "backup_created")
        self.assertEqual(before, self.db.execute("SELECT * FROM transactions ORDER BY id").fetchall())

    def test_late_update_failure_rolls_back_both_legs(self):
        self.db.executescript("""
            CREATE TRIGGER reject_second BEFORE UPDATE ON transactions
            WHEN NEW.id='e8000000-0000-4000-8000-000000000003'
            BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;
        """)
        self.db.commit()
        result, preview = self.run_cli("--dry-run", "preview.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        before = self.db.execute("SELECT * FROM transactions ORDER BY id").fetchall()
        result, output = self.run_cli("--apply", "failure.json", "--confirm-local", "--reviewed-report", str(preview))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("fixture failure", result.stderr)
        self.assertEqual(json.loads(output.read_text())["status"], "backup_created")
        self.assertEqual(before, self.db.execute("SELECT * FROM transactions ORDER BY id").fetchall())

    def test_existing_reciprocal_transfer_is_not_a_legacy_group(self):
        self.db.executescript("""
            DELETE FROM transactions;
            INSERT INTO transactions(id,amount,type,account_id,from_account_id,category_id,occurred_at,notes,idempotency_key)
            VALUES
              ('pair-out',100,'expense','pocket','bank','internal','2026-01-01','transfer','normal'),
              ('pair-in',100,'income','bank','pocket','internal','2026-01-01',
               'Từ Pocket chuyển sang (transfer) [txn:00000000-0000-4000-8000-000000000000]','normal:paired');
        """)
        self.db.commit()
        result, output = self.run_cli("--dry-run", "normal.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.read_text())["groups"], [])

    def test_unmarked_pocket_transfer_in_either_direction_is_blocked(self):
        self.db.executescript("""
            DELETE FROM transactions;
            INSERT INTO transactions(id,amount,type,account_id,category_id,occurred_at,notes,status)
            VALUES
              ('unknown-deposit',100,'income','pocket','internal','2026-01-01','unmarked','posted'),
              ('unknown-withdrawal',200,'expense','pocket','internal','2026-01-02','unmarked','posted');
        """)
        self.db.commit()
        result, output = self.run_cli("--dry-run", "unmarked.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual(report["pending_count"], 0)
        self.assertEqual(report["blocked_count"], 2)
        self.assertEqual({group["legacy_ids"][0] for group in report["groups"]},
                         {"unknown-deposit", "unknown-withdrawal"})
        self.assertTrue(all("ambiguous_group" in group["blockers"] for group in report["groups"]))

    def test_exact_standalone_transfers_apply_in_both_directions(self):
        for source, target, source_name, target_name in [
            ("bank", "pocket", "Bank", "Pocket"), ("pocket", "bank", "Pocket", "Bank"),
        ]:
            with self.subTest(source=source):
                self.db.execute("DELETE FROM transactions")
                self.db.executemany(
                    """INSERT INTO transactions(id,amount,final_price,type,account_id,category_id,occurred_at,notes,status)
                       VALUES (?,100,100,?,?,'internal','2026-01-01',?,'posted')""",
                    [("standalone-out", "expense", source, f"Chuyển {source_name} -> {target_name}"),
                     ("standalone-in", "income", target, f"Từ {source_name} chuyển sang")],
                )
                self.db.commit()
                result, preview = self.run_cli("--dry-run", source + "-preview.json")
                self.assertEqual(result.returncode, 0, result.stderr)
                report = json.loads(preview.read_text())
                self.assertEqual((report["pending_count"], report["blocked_count"]), (1, 0))
                self.assertEqual(report["groups"][0]["classification"], "normalize_standalone_pair")
                result, output = self.run_cli("--apply", source + "-apply.json", "--confirm-local", "--reviewed-report", str(preview))
                self.assertEqual(result.returncode, 0, result.stderr)
                report = json.loads(output.read_text())
                self.assertEqual(report["balances_before"], report["balances_after"])
                self.assertEqual(report["pending_count"], 0)
                self.assertEqual(self.db.execute("SELECT COUNT(*) FROM transactions").fetchone()[0], 2)
                self.assertEqual(self.db.execute("SELECT from_account_id FROM transactions WHERE id='standalone-out'").fetchone()[0], target)

    def test_unrelated_bank_card_notes_are_inventoried_without_blocking_yield(self):
        self.db.executescript("""
            INSERT INTO accounts(id,name,type) VALUES ('card','Card','credit_card');
            INSERT INTO transactions(id,amount,type,account_id,category_id,occurred_at,notes,status,recon_status)
            VALUES ('card-credit',10,'income','card','internal','2026-02-01','Từ Bank chuyển sang','posted','locked');
        """)
        result, preview = self.run_cli("--dry-run", "scope-preview.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(preview.read_text())
        self.assertEqual((report["pending_count"], report["blocked_count"]), (1, 0))
        self.assertEqual(report["scope_exclusions"], [
            {"id": "card-credit", "account_id": "card", "reason": "outside_yield_scope"},
        ])
        result, _ = self.run_cli("--apply", "scope-apply.json", "--confirm-local", "--reviewed-report", str(preview))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.db.execute("SELECT recon_status FROM transactions WHERE id='card-credit'").fetchone()[0], "locked")

    def test_only_unique_authoritative_account_aliases_enable_pairing(self):
        self.db.executescript("""
            DELETE FROM transactions;
            CREATE TABLE IF NOT EXISTS agent_aliases(alias TEXT PRIMARY KEY,target_type TEXT,target_name TEXT);
            INSERT INTO accounts(id,name,type) VALUES ('other','Other','bank');
            INSERT INTO agent_aliases(alias,target_type,target_name) VALUES ('pk','account','Pocket');
            INSERT INTO transactions(id,amount,type,account_id,category_id,occurred_at,notes,status)
            VALUES ('out',100,'expense','pocket','internal','2026-01-01','Rút PK -> Other','posted'),
                   ('in',100,'income','other','internal','2026-01-01','Từ PK chuyển sang','posted');
        """)
        result, output = self.run_cli("--dry-run", "alias.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual((report["pending_count"], report["blocked_count"]), (1, 0))
        self.db.execute("INSERT INTO agent_aliases(alias,target_type,target_name) VALUES ('PK','account','Bank')")
        self.db.commit()
        result, output = self.run_cli("--dry-run", "ambiguous-alias.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual(report["pending_count"], 0)
        self.assertEqual(report["blocked_count"], 2)
        self.assertEqual(report["scope_exclusions"], [])

    def test_standalone_pair_with_same_time_ambiguity_or_lock_stays_blocked(self):
        self.db.executescript("""
            DELETE FROM transactions;
            INSERT INTO transactions(id,amount,type,account_id,category_id,occurred_at,notes,status)
            VALUES ('out',100,'expense','bank','internal','2026-01-01','Chuyển Bank -> Pocket','posted'),
                   ('in',100,'income','pocket','internal','2026-01-01','Từ Bank chuyển sang','posted'),
                   ('other',100,'expense','bank','internal','2026-01-01','Chuyển Bank -> Pocket','posted');
        """)
        result, output = self.run_cli("--dry-run", "pair-ambiguity.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.read_text())["pending_count"], 0)
        self.db.execute("DELETE FROM transactions WHERE id='other'")
        self.db.execute("UPDATE transactions SET recon_status='locked' WHERE id='out'")
        self.db.commit()
        result, output = self.run_cli("--dry-run", "pair-locked.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual((report["pending_count"], report["blocked_count"]), (0, 1))
        self.assertIn("sealed_leg", report["groups"][0]["blockers"])

    def test_exact_english_pair_preserves_distinct_same_time_expense(self):
        self.db.executescript("""
            DELETE FROM transactions;
            INSERT INTO transactions(id,amount,type,account_id,category_id,occurred_at,notes,status)
            VALUES ('out',100,'expense','pocket','internal','2026-01-01','Transfer to Bank','posted'),
                   ('in',100,'income','bank','internal','2026-01-01','Transfer from Pocket','posted'),
                   ('external',100,'expense','bank','food','2026-01-01','lunch','posted');
        """)
        before = self.db.execute("SELECT * FROM transactions WHERE id='external'").fetchone()
        result, preview = self.run_cli("--dry-run", "same-time-preview.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(preview.read_text())
        self.assertEqual((report["pending_count"], report["blocked_count"]), (1, 0))
        result, output = self.run_cli("--apply", "same-time-apply.json", "--confirm-local", "--reviewed-report", str(preview))
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text())
        self.assertEqual(report["balances_before"], report["balances_after"])
        self.assertEqual(before, self.db.execute("SELECT * FROM transactions WHERE id='external'").fetchone())

    def test_exact_markerless_memo_also_identifies_same_time_external_expense(self):
        self.set_markerless_fixture()
        self.db.execute("UPDATE transactions SET occurred_at='2026-01-01' WHERE id LIKE '%000001'")
        self.db.commit()
        result, preview = self.run_cli("--dry-run", "same-time-memo-preview.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(preview.read_text())
        self.assertEqual((report["pending_count"], report["blocked_count"]), (1, 0))
        self.assertEqual(report["groups"][0]["classification"], "normalize_pair_preserve_expense")


if __name__ == "__main__":
    unittest.main()
