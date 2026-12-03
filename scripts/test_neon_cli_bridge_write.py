import io
import json
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

import neon_cli


class _FakeResponse:
    def __init__(self, body, content_type="application/json"):
        self._raw = json.dumps(body).encode("utf-8") if not isinstance(body, str) else body.encode("utf-8")
        self.headers = {"Content-Type": content_type}

    def read(self):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class NeonCliBridgeWriteTests(unittest.TestCase):
    def test_no_postgres_submit_agent_txn_rpc_remaining(self):
        src = (Path(__file__).resolve().parent / "neon_cli.py").read_text(encoding="utf-8")
        self.assertNotIn("public.submit_agent_txn", src)

    def test_submit_txn_routes_via_bridge_live_and_dry_run(self):
        captured = []

        def fake_urlopen(req, timeout=45):
            captured.append((req.full_url, dict(req.header_items()), json.loads(req.data.decode("utf-8"))))
            body = json.loads(req.data.decode("utf-8"))
            if not body.get("confirm"):
                return _FakeResponse({"status": "ok", "result": {"status": "confirmation_required", "preview": True}})
            return _FakeResponse({
                "status": "ok",
                "result": {
                    "transaction": {
                        "id": "11111111-2222-3333-4444-555555555555",
                        "executed_account": "Vcb Digi",
                        "amount": 1000,
                        "type": "expense",
                    },
                    "updated_account": {"account_name": "Vcb Digi", "available_balance": 99000},
                    "sheet_sync": None,
                },
            })

        base_args = dict(
            amount=1000,
            type="expense",
            account="Vcb Digi",
            person=None,
            note="[E2E-TEST] smoke write",
            occurred_at="2026-11-26T00:00:00Z",
            subtype=None,
            shop=None,
            category="Other",
            target_account=None,
            cashback_share_percent=0,
            cashback_share_fixed=0,
            persisted_cycle_tag=None,
            debt_cycle_tag=None,
            idempotency_key="e2e-smoke-01",
            allow_duplicate=False,
            no_sync_sheet=True,
        )

        with mock.patch.object(neon_cli, "load_env_var", side_effect=lambda k, d=None: "tok-test" if k == "BRIDGE_API_TOKEN" else (d or "https://bridge.example")), \
             mock.patch.object(neon_cli.urllib.request, "urlopen", side_effect=fake_urlopen), \
             mock.patch.object(neon_cli, "generate_vault_snapshot"), \
             mock.patch.object(neon_cli, "build_chat_balance_card", return_value="card"):
            out_dry = io.StringIO()
            with redirect_stdout(out_dry):
                neon_cli.cmd_submit_txn(types.SimpleNamespace(**base_args, dry_run=True))
            dry_json = json.loads(out_dry.getvalue())
            self.assertEqual(dry_json["mode"], "dry_run")
            self.assertFalse(captured[0][2]["confirm"])
            self.assertTrue(captured[0][0].endswith("/api/submit-txn"))

            out_live = io.StringIO()
            with redirect_stdout(out_live):
                neon_cli.cmd_submit_txn(types.SimpleNamespace(**base_args, dry_run=False))
            live_json = json.loads(out_live.getvalue())
            self.assertEqual(live_json["transaction"]["id"], "11111111-2222-3333-4444-555555555555")
            self.assertTrue(captured[1][2]["confirm"])
            self.assertEqual(captured[1][2]["category_name"], "Other")
            self.assertEqual(captured[1][2]["idempotency_key"], "e2e-smoke-01")

    def test_confirmed_submit_rejects_response_without_uuid_receipt(self):
        with mock.patch.object(
            neon_cli,
            "load_env_var",
            side_effect=lambda k, d=None: "tok-test" if k == "BRIDGE_API_TOKEN" else (d or "https://bridge.example"),
        ), mock.patch.object(
            neon_cli.urllib.request,
            "urlopen",
            return_value=_FakeResponse({"service": "finance-manage-ag-bridge"}),
        ):
            with self.assertRaisesRegex(RuntimeError, "no UUID receipt"):
                neon_cli.submit_via_bridge({"confirm": True, "amount": 1000})

    def test_services_cron_uses_pending_account_and_checks_insert_receipt(self):
        calls = []

        def fake_run_sql(query, params=None):
            calls.append((query, params))
            if "sub.next_due" in query:
                return {
                    "rows": [{
                        "sub_id": "850d5ba8-cbfa-476b-ae92-ecad96ccfad5",
                        "slot_number": 1,
                        "next_due": "2026-12-01",
                        "prepaid_until": None,
                        "service_id": "48f09704-f82b-4cd2-9878-987819d26758",
                        "service_name": "Google One",
                        "price_per_cycle": 133000,
                        "total_slots": 6,
                        "person_id": "8e5cc5d9-ba46-4d5e-9303-151e7e985a8f",
                        "person_name": "Rei",
                        "person_label": "Me",
                        "account_name": "SERVICE_PENDING",
                    }],
                }
            return {"rows": []}

        submitted = []

        def fake_submit(payload):
            submitted.append(payload)
            return {
                "id": "11111111-2222-3333-4444-555555555555",
                "inserted": True,
                "duplicate_skipped": False,
            }

        with mock.patch.object(neon_cli, "run_sql", side_effect=fake_run_sql), \
             mock.patch.object(neon_cli, "submit_via_bridge", side_effect=fake_submit), \
             mock.patch.object(neon_cli, "sync_person_sheet", return_value={"status": "skipped"}), \
             mock.patch.object(neon_cli, "generate_vault_snapshot"), \
             mock.patch.object(neon_cli, "load_env_var", return_value=""):
            out = io.StringIO()
            with redirect_stdout(out):
                neon_cli.cmd_run_services_cron(types.SimpleNamespace(
                    date="2026-12-01",
                    execute=True,
                    no_sync_sheet=True,
                ))
            result = json.loads(out.getvalue())

        self.assertIn("COALESCE(a_srv.name, a_sub.name, 'SERVICE_PENDING')", calls[0][0])
        self.assertEqual(submitted[0]["account_name"], "SERVICE_PENDING")
        self.assertEqual(submitted[0]["occurred_at"], "2026-12-01T07:15:00+07:00")
        self.assertEqual(submitted[0]["idempotency_key"], "services-cron:2026-12:850d5ba8-cbfa-476b-ae92-ecad96ccfad5")
        self.assertTrue(submitted[0]["is_sync_sheet"])
        self.assertEqual(result["inserted_count"], 1)
        self.assertEqual(result["created"][0]["result"]["id"], "11111111-2222-3333-4444-555555555555")

    def test_sync_person_sheet_honors_live_year_mode(self):
        queries = []

        def fake_run_sql(query, params=None):
            queries.append((query, params))
            if "AS gas_url" in query:
                return {
                    "rows": [{
                        "id": "person-my",
                        "name": "My",
                        "label": "My",
                        "sheet_mode": "year",
                        "gas_url": "https://script.google.com/macros/s/test/exec",
                        "spreadsheet_url": "https://docs.google.com/spreadsheets/d/test/edit",
                        "sheet_receipt_info": "{}",
                        "sheet_show_bank_account": False,
                        "sheet_show_qr_image": False,
                    }],
                }
            if "spreadsheet_url" in query and "ORDER BY p.name" in query:
                return {
                    "rows": [
                        {"id": "person-my", "name": "My", "label": "My", "sheet_mode": "year"},
                        {"id": "person-nhu", "name": "nhu-le", "label": "Như Lê", "sheet_mode": "year"},
                    ],
                }
            if "FROM public.subscriptions sub" in query:
                return {
                    "rows": [
                        {"person_id": "person-my", "service_name": "iCloud", "slot_number": 6, "total_slots": 6},
                        {"person_id": "person-nhu", "service_name": "iCloud", "slot_number": 4, "total_slots": 6},
                    ],
                }
            return {
                "rows": [{
                    "id": "txn-dec",
                    "type": "expense",
                    "subtype": "lent",
                    "occurred_at": "2026-12-01T07:15:00",
                    "notes": "iCloud 2026-12",
                    "amount": 49833,
                    "person_id": "person-my",
                    "cashback_share_percent": 0,
                    "cashback_share_fixed": 0,
                    "shop_source": "iCloud",
                    "recon": "",
                    "cycle_tag": "2026-12",
                }],
            }

        captured = []

        class _FakeOpener:
            def open(self, req, timeout):
                captured.append(json.loads(req.data.decode("utf-8")))
                return _FakeResponse({
                    "success": True,
                    "action": "full_sync",
                    "target_tab": "2026",
                    "count": 1,
                })

        with mock.patch.object(neon_cli, "run_sql", side_effect=fake_run_sql), \
             mock.patch.object(neon_cli.urllib.request, "build_opener", return_value=_FakeOpener()):
            result = neon_cli.sync_person_sheet("My", "2026-12")

        self.assertEqual(queries[3][1], ["person-my", "person-nhu", "2026", "2026-%"])
        self.assertIn("LIKE $4", queries[3][0])
        self.assertIn("WHEN LOWER(COALESCE(t.notes, '')) LIKE '%icloud%' THEN 'iCloud'", queries[3][0])
        record = captured[0]["record"]
        self.assertEqual(record["sheet_mode"], "year")
        self.assertEqual(record["target_tab"], "2026")
        self.assertEqual(record["requested_cycle_tag"], "2026-12")
        self.assertEqual(record["records"][0]["cycle_tag"], "2026-12")
        self.assertEqual(record["records"][0]["notes"], "My [iCloud slot 6/6]: iCloud 2026-12")
        self.assertEqual(result["sheet_mode"], "year")
        self.assertEqual(result["target_tab"], "2026")
        self.assertEqual(result["synced_transaction_ids"], ["txn-dec"])
        self.assertEqual(result["sheet_people"], ["My", "nhu-le"])

    def test_update_person_sheet_mode_previews_before_confirming(self):
        calls = []

        def fake_write(operation, arguments, confirm=True):
            calls.append((operation, arguments, confirm))
            return {
                "status": "updated" if confirm else "confirmation_required",
                "before": {"sheet_mode": "cycle"},
                "changes": {"sheet_mode": "year"},
            }

        with mock.patch.object(neon_cli, "call_bridge_mcp_write", side_effect=fake_write):
            out = io.StringIO()
            with redirect_stdout(out):
                neon_cli.cmd_update_person_sheet_mode(types.SimpleNamespace(
                    person="My",
                    mode="year",
                    reason="Use year tab",
                    execute=True,
                ))
            result = json.loads(out.getvalue())

        self.assertEqual([call[2] for call in calls], [False, True])
        self.assertEqual(calls[0][0], "update_finance_person")
        self.assertEqual(calls[0][1]["changes"], {"sheet_mode": "year"})
        self.assertEqual(result["result"]["status"], "updated")

    def test_submit_batch_is_atomic_and_previewed_before_write(self):
        calls = []

        def fake_write(operation, arguments, confirm=True):
            calls.append((operation, arguments, confirm))
            if not confirm:
                return {"status": "confirmation_required", "count": 2}
            return {
                "status": "ok",
                "result": {
                    "count": 2,
                    "inserted_count": 2,
                    "duplicate_skipped_count": 0,
                    "results": [
                        {"index": 0, "transaction": {"id": "11111111-2222-3333-4444-555555555551", "debt_cycle_tag": "2026-11"}},
                        {"index": 1, "transaction": {"id": "11111111-2222-3333-4444-555555555552", "debt_cycle_tag": "2026-11"}},
                    ],
                },
            }

        items = [
            {"amount": 100000, "type": "income", "account": "Volunteer Account", "person": "My",
             "category": "Other Income", "note": "Bonus", "occurred_at": "2026-11-25T07:00:00+07:00"},
            {"amount": 100000, "type": "income", "account": "Volunteer Account", "person": "Như Lê",
             "category": "Other Income", "note": "Bonus", "occurred_at": "2026-11-25T07:00:00+07:00"},
        ]
        with mock.patch.object(neon_cli, "call_bridge_mcp_write", side_effect=fake_write), \
             mock.patch.object(neon_cli, "sync_person_sheet", return_value={"status": "ok"}), \
             mock.patch.object(neon_cli, "generate_vault_snapshot"):
            out = io.StringIO()
            with redirect_stdout(out):
                neon_cli.cmd_submit_batch(types.SimpleNamespace(
                    json=json.dumps(items),
                    file=None,
                    idempotency_key="bonus:2026-11-25",
                    dry_run=False,
                    no_sync_sheet=False,
                    no_snapshot=False,
                ))
            result = json.loads(out.getvalue())

        self.assertEqual([call[2] for call in calls], [False, True])
        self.assertEqual(calls[0][0], "submit_finance_transactions_batch")
        self.assertEqual(calls[0][1]["idempotency_key"], "bonus:2026-11-25")
        self.assertFalse(calls[0][1]["sync_sheet"])
        self.assertEqual(result["inserted_count"], 2)
        self.assertEqual(len(result["results"]), 2)

    def test_delete_txn_routes_via_bridge_mcp_write(self):
        captured = []

        def fake_urlopen(req, timeout=45):
            captured.append((req.full_url, json.loads(req.data.decode("utf-8"))))
            return _FakeResponse({
                "jsonrpc": "2.0",
                "id": 1,
                "result": {
                    "content": [{"type": "text", "text": json.dumps({"status": "deleted", "deleted_ids": ["abc-123"]})}]
                },
            })

        with mock.patch.object(neon_cli, "load_env_var", side_effect=lambda k, d=None: "tok-test" if k == "BRIDGE_API_TOKEN" else (d or "https://bridge.example")), \
             mock.patch.object(neon_cli.urllib.request, "urlopen", side_effect=fake_urlopen), \
             mock.patch.object(neon_cli, "generate_vault_snapshot"):
            out = io.StringIO()
            with redirect_stdout(out):
                neon_cli.cmd_delete_txn(types.SimpleNamespace(
                    txn_id="abc-123",
                    reason="e2e cleanup",
                    dry_run=False,
                    override_lock=False,
                    no_snapshot=True,
                ))
            res = json.loads(out.getvalue())
            self.assertEqual(res["status"], "deleted")
            self.assertTrue(captured[0][0].endswith("/mcp/write"))
            rpc_args = captured[0][1]["params"]["arguments"]
            self.assertEqual(rpc_args["operation"], "delete_finance_transaction")
            self.assertEqual(rpc_args["arguments"]["txn_id"], "abc-123")
            self.assertTrue(rpc_args["confirm"])


if __name__ == "__main__":
    unittest.main()
