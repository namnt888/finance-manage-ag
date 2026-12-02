import os
import re
import sqlite3
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET
from unittest import mock

import batch_xlsx
import neon_cli


class BatchXlsxTursoTest(unittest.TestCase):
    def test_neon_cli_defaults_to_turso_when_db_backend_unset(self):
        with mock.patch.dict(os.environ, {}, clear=True), \
             mock.patch.object(neon_cli, "load_env_var", side_effect=lambda k, d=None: d), \
             mock.patch.object(neon_cli, "run_turso_sql", return_value={"backend": "turso", "rows": []}) as m_turso:
            res = neon_cli.run_sql("SELECT 1")
            self.assertEqual(res["backend"], "turso")
            self.assertTrue(m_turso.called)

    def test_batch_xlsx_queries_and_excel_generation_run_on_turso_sqlite_schema(self):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        schema_path = os.path.join(batch_xlsx.REPO_ROOT, "database", "d1", "01_schema.sql")
        with open(schema_path, "r", encoding="utf-8") as f:
            con.executescript(f.read())
        con.executescript("""
            INSERT INTO accounts (id, name, type, is_active, credit_limit, payment_due_day, account_number, receiver_name)
            VALUES
              ('a-vib-bank', 'VIB', 'bank', 1, 0, NULL, '000111', 'NGUYEN THANH NAM'),
              ('a-vib-card', 'Vib Max', 'credit_card', 1, 100000000, 21, '999888', 'NGUYEN THANH NAM');
            INSERT INTO transactions (id, account_id, type, amount, status, occurred_at)
            VALUES ('t1', 'a-vib-card', 'expense', 4200000, 'posted', '2026-11-10T10:00:00+07:00');
        """)

        def sqlite_run_sql(sql, params=None):
            s = sql.replace("public.", "")
            s = re.sub(r"\$\d+", "?", s)
            cur = con.execute(s, params or [])
            if cur.description:
                return {"backend": "turso", "rows": [dict(r) for r in cur.fetchall()]}
            con.commit()
            return {"backend": "turso", "rows": []}

        with mock.patch.object(neon_cli, "run_sql", side_effect=sqlite_run_sql):
            with tempfile.TemporaryDirectory() as tmp:
                out_mbb = os.path.join(tmp, "mbb_out.xlsx")
                out_vib = os.path.join(tmp, "vib_out.xlsx")
                items = [{
                    "receiver_name": "NGUYEN THANH NAM",
                    "bank_number": "999888",
                    "bank_code": "VIB",
                    "amount": 4200000,
                    "note": "Vib Max test",
                }]
                r1 = batch_xlsx.generate_batch_xlsx("MBB", items, out_mbb)
                r2 = batch_xlsx.generate_batch_xlsx("VIB", items, out_vib)
                self.assertEqual(r1["rows_written"], 1)
                self.assertEqual(r2["rows_written"], 1)
                self.assertTrue(os.path.exists(out_mbb))
                self.assertTrue(os.path.exists(out_vib))

                rows = batch_xlsx.db_query("""
                    WITH latest_hist AS (
                        SELECT bi.target_account_id, bi.receiver_name, bi.bank_number, bi.bank_code, bi.cleared_account_id,
                               ROW_NUMBER() OVER (PARTITION BY bi.target_account_id ORDER BY bi.created_at DESC, bi.id DESC) AS rn
                        FROM public.batch_items bi
                    )
                    SELECT v.account_id AS target_account_id, v.account_name AS target_account_name, v.payment_due_day,
                           MAX(0, CAST(ROUND(COALESCE(v.effective_credit_limit, 0) - COALESCE(v.available_balance, 0)) AS INTEGER)) AS current_debt
                    FROM public.v_account_available_balance v
                    JOIN public.accounts a ON a.id = v.account_id
                    LEFT JOIN latest_hist hist ON hist.target_account_id = v.account_id AND hist.rn = 1
                    WHERE v.is_active = 1 AND v.type = 'credit_card' AND (v.payment_due_day >= 20)
                """)
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0]["current_debt"], 4200000)

    def test_bank_mappings_migration_markdown_fallback_and_autopay_filter(self):
        md_mbb = batch_xlsx.load_bank_lookup_from_markdown("mbb_name")
        md_vib = batch_xlsx.load_bank_lookup_from_markdown("vib_name")
        self.assertEqual(md_mbb["TCB"], "Kỹ Thương (TCB)")
        self.assertEqual(md_vib["TCB"], "Ngan hang Ky thuong Viet Nam (Techcombank)")

        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        for rel in ("01_schema.sql", "11_add_bank_mappings.sql", "12_add_batch_export_profiles.sql", "13_add_batch_sheet_profiles.sql", "14_add_sacombank_batch_mapping.sql", "17_normalize_techcombank_batch_mapping.sql", "18_normalize_msb_batch_mapping.sql"):
            p = os.path.join(batch_xlsx.REPO_ROOT, "database", "d1", rel)
            with open(p, "r", encoding="utf-8") as f:
                con.executescript(f.read())
        self.assertEqual(con.execute("SELECT COUNT(*) FROM bank_mappings").fetchone()[0], 47)

        con.executescript("""
            INSERT INTO accounts (id, name, type, is_active, account_number, receiver_name, bank_receive)
            VALUES
              ('b-vib', 'VIB', 'bank', 1, '111222', 'NGUYEN THANH NAM', 'VIB'),
              ('b-mbb', 'MBB', 'bank', 1, '333444', 'NGUYEN THANH NAM', 'MBB'),
              ('c-tcb', 'Techcombank Everyday #Rei', 'credit_card', 1, '555666', 'NGUYEN THANH NAM', NULL),
              ('c-vcb', 'VCB Signature', 'credit_card', 1, '777888', 'NGUYEN THANH NAM', 'VCB');
            INSERT INTO card_autopay_cycles (id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status, total_amount)
            VALUES
              ('cy-1', '2026-12', 'vib-cluster', 'Cụm VIB', 'b-vib', 21, '2026-12-21', 'batch_saved', 15000000),
              ('cy-2', '2026-12', 'mbb-cluster', 'Cụm MBB', 'b-mbb', 25, '2026-12-25', 'batch_saved', 8000000);
            INSERT INTO card_autopay_items (id, cycle_id, card_account_id, statement_amount, status)
            VALUES
              ('it-1', 'cy-1', 'c-tcb', 15000000, 'pending'),
              ('it-2', 'cy-2', 'c-vcb', 8000000, 'pending');
        """)

        def sqlite_run_sql(sql, params=None):
            s = sql.replace("public.", "")
            s = re.sub(r"\$\d+", "?", s)
            cur = con.execute(s, params or [])
            if cur.description:
                return {"backend": "turso", "rows": [dict(r) for r in cur.fetchall()]}
            con.commit()
            return {"backend": "turso", "rows": []}

        with mock.patch.object(neon_cli, "run_sql", side_effect=sqlite_run_sql):
            vib_items = batch_xlsx.fetch_autopay_items("2026-12", source_bank="VIB")
            self.assertEqual(len(vib_items), 1)
            self.assertEqual(vib_items[0]["amount"], 15000000)
            self.assertEqual(vib_items[0]["bank_code"], "TCB")
            self.assertEqual(vib_items[0]["bank_number"], "555666")
            self.assertEqual(vib_items[0]["receiver_name"], "NGUYEN THANH NAM")

            all_items = batch_xlsx.fetch_autopay_items("2026-12")
            self.assertEqual(len(all_items), 2)
            with tempfile.TemporaryDirectory() as tmp:
                for bank, column, first_row, expected in (("MBB", "E", 3, 8000000), ("VIB", "D", 5, 15000000)):
                    with self.subTest(bank=bank):
                        items = batch_xlsx.fetch_autopay_items("2026-12", source_bank=bank)
                        self.assertEqual([item["amount"] for item in items], [expected])
                        out = os.path.join(tmp, f"{bank}_2026-12.xlsx")
                        res = batch_xlsx.generate_batch_xlsx(bank, items, out)
                        self.assertEqual(res["rows_written"], 1)
                        self.assertEqual(res["total_amount"], expected)
                        with zipfile.ZipFile(out) as workbook:
                            sheet = ET.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
                            ns = {"m": batch_xlsx.MAIN_NS}
                            cell = sheet.find(f".//m:c[@r='{column}{first_row}']/m:v", ns)
                            self.assertIsNotNone(cell)
                            self.assertEqual(int(cell.text), expected)
            con.execute(
                "INSERT INTO transactions (id, account_id, type, amount, status, occurred_at) VALUES (?, ?, 'income', ?, 'posted', ?)",
                ("manual-repay", "c-tcb", 15000000, "2026-12-02T10:00:00+07:00"),
            )
            self.assertEqual(batch_xlsx.fetch_autopay_items("2026-12", source_bank="VIB"), [])
            con.executescript("""
                INSERT INTO accounts (id, name, type, is_active, account_number, receiver_name, bank_receive)
                VALUES ('c-msb', 'MSB mDigi - Rei', 'credit_card', 1, '04201012971663', 'NGUYEN THANH NAM', NULL);
                INSERT INTO card_autopay_cycles (id, cycle_month, cluster_key, cluster_name, source_bank_id, payment_due_day, due_date, status, total_amount)
                VALUES ('cy-msb', '2026-12', 'msb-cluster', 'Cụm 2 thẻ MSB', 'b-mbb', 5, '2026-12-05', 'batch_ready', 547560);
                INSERT INTO card_autopay_items (id, cycle_id, card_account_id, statement_amount, status)
                VALUES ('it-msb', 'cy-msb', 'c-msb', 547560, 'pending');
            """)
            msb_items = batch_xlsx.fetch_autopay_items("2026-12", source_bank="MBB")
            msb = next(item for item in msb_items if item["card_name"] == "MSB mDigi - Rei")
            self.assertEqual(msb["bank_code"], "MSB")
            self.assertEqual(msb["bank_number"], "04201012971663")
            self.assertEqual(msb["amount"], 547560)

    def test_batch_profile_checksum_and_zero_amount_filtering(self):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        for rel in ("01_schema.sql", "11_add_bank_mappings.sql", "12_add_batch_export_profiles.sql", "13_add_batch_sheet_profiles.sql", "14_add_sacombank_batch_mapping.sql"):
            with open(os.path.join(batch_xlsx.REPO_ROOT, "database", "d1", rel), "r", encoding="utf-8") as f:
                con.executescript(f.read())
        with open(os.path.join(batch_xlsx.REPO_ROOT, "database", "d1", "13_add_batch_sheet_profiles.sql"), "r", encoding="utf-8") as f:
            con.executescript(f.read())
        self.assertEqual(con.execute("SELECT COUNT(*) FROM batch_export_profiles").fetchone()[0], 2)
        self.assertGreater(
            con.execute("SELECT COUNT(*) FROM batch_export_bank_mappings WHERE export_bank_type = 'MBB'").fetchone()[0],
            1,
        )
        self.assertEqual(tuple(
            con.execute("SELECT sheet_name, data_start_row FROM batch_export_sheet_profiles WHERE bank_type='MBB'").fetchone()
        ), ("eMB_BulkPayment", 3))
        self.assertEqual(
            con.execute("SELECT display_name FROM batch_export_bank_mappings WHERE export_bank_type='MBB' AND bank_code='HDB'").fetchone()[0],
            "Phát triển nhà TP HCM (HDB)",
        )
        self.assertEqual(
            con.execute("SELECT display_name FROM batch_export_bank_mappings WHERE export_bank_type='MBB' AND bank_code='STB'").fetchone()[0],
            "Sacombank (STB)",
        )

        def sqlite_run_sql(sql, params=None):
            cur = con.execute(sql.replace("public.", "").replace("$1", "?").replace("$2", "?"), params or [])
            return {"backend": "turso", "rows": [dict(r) for r in cur.fetchall()] if cur.description else []}

        with mock.patch.object(neon_cli, "run_sql", side_effect=sqlite_run_sql):
            profile = batch_xlsx.resolve_schema("MBB")
            self.assertEqual(profile["profile_version"], 1)
            self.assertEqual(
                batch_xlsx.render_batch_note(profile, {
                    "card_name": "HDBank Visa Gold",
                    "cycle_month": "2026-05",
                    "payment_due_day": 5,
                }),
                "HDBank Visa Gold Before 5 May2026 by Mbb",
            )
            with tempfile.TemporaryDirectory() as tmp:
                out = os.path.join(tmp, "filtered.xlsx")
                result = batch_xlsx.generate_batch_xlsx("MBB", [
                    {"bank_number": "123", "receiver_name": "A", "bank_code": "MB", "amount": 0, "note": "skip"},
                    {"bank_number": "456", "receiver_name": "B", "bank_code": "MB", "amount": 200000, "note": "keep"},
                ], out)
                self.assertEqual(result["rows_written"], 1)
                self.assertEqual(result["zero_amount_items_skipped"], 1)
                with self.assertRaisesRegex(RuntimeError, "Incomplete beneficiary metadata"):
                    batch_xlsx.generate_batch_xlsx("MBB", [
                        {"receiver_name": "", "bank_number": "", "bank_code": "", "amount": 400000}
                    ], os.path.join(tmp, "incomplete.xlsx"))
                leading_zero_out = os.path.join(tmp, "leading-zero.xlsx")
                batch_xlsx.generate_batch_xlsx("MBB", [{
                    "receiver_name": "NGUYEN THANH NAM",
                    "bank_number": "014704070009500",
                    "bank_code": "HDB",
                    "amount": 5941947,
                    "note": "HDBank Before 5 May2026 by Mbb",
                }], leading_zero_out)
                with zipfile.ZipFile(leading_zero_out) as workbook:
                    sheet = ET.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
                    shared = ET.fromstring(workbook.read("xl/sharedStrings.xml"))
                    ns = {"m": batch_xlsx.MAIN_NS}
                    cell = sheet.find(".//m:c[@r='B3']", ns)
                    self.assertEqual(cell.attrib.get("t"), "s")
                    strings = ["".join(t.text or "" for t in si.findall(".//m:t", ns)) for si in shared.findall("m:si", ns)]
                    self.assertEqual(strings[int(cell.find("m:v", ns).text)], "014704070009500")
            con.execute("UPDATE batch_export_profiles SET template_sha256 = 'bad' WHERE bank_type = 'MBB'")
            with self.assertRaisesRegex(RuntimeError, "checksum mismatch"):
                batch_xlsx.resolve_schema("MBB")


if __name__ == "__main__":
    unittest.main()
