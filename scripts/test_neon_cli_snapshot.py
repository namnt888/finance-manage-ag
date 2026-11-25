import os
import tempfile
import unittest
from unittest import mock

import neon_cli


class SnapshotVolunteerTest(unittest.TestCase):
    def test_cycle_award_is_not_attributed_to_each_transaction(self):
        transactions = [
            {
                "id": txn_id,
                "account_name": "Vib Max",
                "amount": 1000,
                "type": "expense",
                "subtype": "lent",
                "notes": "góp 9m",
                "persisted_cycle_tag": "2026-11",
                "cashback_share_fixed": 200,
            }
            for txn_id in ("first", "second")
        ]

        def fake_query(sql, params=None):
            if "WITH cb_entry" in sql:
                return {"rows": transactions}
            if "v_card_cycle_cashback" in sql:
                return {"rows": [
                    {"account_name": "Vib Max", "cycle_tag": "2026-11", "real_awarded": 100}
                ]}
            return {"rows": []}

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "snapshot.json")
            with mock.patch.object(neon_cli, "run_sql", side_effect=fake_query):
                with mock.patch.object(neon_cli, "SNAPSHOT_PATH", path):
                    volunteer = neon_cli.generate_vault_snapshot()["volunteer"]
        self.assertEqual(volunteer["data_completeness"], "partial")
        self.assertIsNone(volunteer["total_real_cashback"])
        self.assertIsNone(volunteer["net_volunteer_balance"])


if __name__ == "__main__":
    unittest.main()
