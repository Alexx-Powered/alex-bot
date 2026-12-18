"""Console diagnostic tests. All events and services here are simulated."""
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("qq_console", Path(__file__).resolve().parents[1] /
                                             "ops" / "ordinary_qq_console.py")
console = importlib.util.module_from_spec(spec)
spec.loader.exec_module(console)


class DeliveryEvidenceTest(unittest.TestCase):
    def test_accepts_only_http_send_results_and_exports_no_private_text(self):
        messages = [
            "07:30:07 ERROR HttpModule ip 调用 API /send_group_message（失败 UnknownError）",
            "08:11:33 ERROR HttpModule ip 调用 API /send_group_message（失败 UrlSignException）",
            "08:19:00  INFO HttpModule ip 调用 API /get_group_list（成功 4ms）",
            "08:30:08  \033[32mINFO\033[0m HttpModule ip 调用 API /send_group_message（成功 1619ms）",
            "08:31:07 INFO Message 08:31:07 ERROR HttpModule ip 调用 API /send_group_message（失败 Other）",
            "08:31:08 ERROR HttpModule ip 调用 API /send_private_message（失败 UrlSignException）",
            [0, 0],
        ]
        logs = "\n".join(json.dumps({"MESSAGE": msg, "__REALTIME_TIMESTAMP": str((i + 1) * 1000)})
                         for i, msg in enumerate(messages))
        with patch.object(console, "command", return_value=logs) as command:
            self.assertEqual(console.delivery_evidence("bad"), {})
            command.assert_not_called()
            result = console.delivery_evidence("a" * 32)
            self.assertEqual(result, {"failureAt": 2, "failureCode": "signature", "successAt": 4})
            self.assertIn("_SYSTEMD_INVOCATION_ID=" + "a" * 32, command.call_args.args)
            self.assertNotIn("-n", command.call_args.args)

    def test_missing_journal_returns_only_start_and_is_never_a_login(self):
        with patch.object(console, "unit", return_value=("active", "f" * 32, 500)), \
                patch.object(console, "command", side_effect=OSError):
            self.assertEqual(console.handle(b"evidence\n"), {"ok": True, "gatewayStarted": 500})
