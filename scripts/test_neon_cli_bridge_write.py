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
            self.assertTrue(captured[0][0].endswith("/api/transactions"))

            out_live = io.StringIO()
            with redirect_stdout(out_live):
                neon_cli.cmd_submit_txn(types.SimpleNamespace(**base_args, dry_run=False))
            live_json = json.loads(out_live.getvalue())
            self.assertEqual(live_json["transaction"]["id"], "11111111-2222-3333-4444-555555555555")
            self.assertTrue(captured[1][2]["confirm"])
            self.assertEqual(captured[1][2]["category_name"], "Other")
            self.assertEqual(captured[1][2]["idempotency_key"], "e2e-smoke-01")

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
