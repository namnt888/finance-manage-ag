import os
import re
import sqlite3
import tempfile
import unittest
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


if __name__ == "__main__":
    unittest.main()
