#!/usr/bin/env python3
"""Synthetic boundary tests; no database or Storage connections."""
from datetime import datetime, timezone
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("runner", Path(__file__).with_name("run-reviewed-backup-export-stage.py"))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
NOW = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)


class ExportStageTests(unittest.TestCase):
    def setUp(self):
        self.pg = ["bash", "scripts/ops/export-postgres-backup.sh", "/workspace",
                   "/service", "/password", "reader", "10000", "CONFIRMAR_EXPORTACION_LECTURA"]
        self.storage = ["python3", "scripts/ops/export-storage-backup.py", "--dest", "/workspace",
                        "--project", "a"*20, "--inventory", "/inventory",
                        "--publishable-key-file", "/key", "--access-token-file", "/token",
                        "--max-archive-bytes", "10240", "--max-object-bytes", "1024",
                        "--timeout-seconds", "60", "--confirm", "CONFIRMAR_EXPORTACION_LECTURA"]
        self.checkout = Mock()
        self.verify = Mock(return_value={"status": "EXPORT_INPUTS_MATCH"})
        self.readiness = Mock(return_value={"status": "DECLARATIONS_COMPLETE"})
        self.child = Mock(return_value=SimpleNamespace(returncode=0))
        self.args = dict(doc={"expires_at": "2026-01-01T13:00:00+00:00"},
                         project="a"*20, source_sha="b"*40, plan_sha="c"*64,
                         name="postgres", argv=self.pg, input_sha="d"*64, ca_sha="e"*64,
                         evidence={}, confirm=r.CONFIRM, env={"PATH": "/usr/bin:/bin"},
                         checkout=self.checkout, verify=self.verify,
                         review_readiness=self.readiness, clock=lambda: NOW, run=self.child)

    def invoke(self, **changes):
        r.run_stage(**{**self.args, **changes})

    def test_postgres_exact_arguments(self):
        self.invoke()
        self.assertEqual(self.verify.call_count, 2)
        self.assertEqual(self.checkout.call_count, 2)
        self.assertEqual(self.readiness.call_count, 2)
        self.verify.assert_called_with(self.args["doc"], "a"*20, "b"*40, "c"*64,
                                       "postgres", self.pg, "d"*64, "e"*64, NOW)
        self.child.assert_called_once_with(
            ["/bin/bash", str(r.guard.ROOT / self.pg[1]), *self.pg[2:]],
            cwd=r.guard.ROOT, env=self.args["env"], check=False)

    def test_storage_exact_arguments(self):
        self.invoke(name="storage", argv=self.storage, ca_sha=None)
        self.child.assert_called_once_with(
            ["/usr/bin/python3", str(r.guard.ROOT / self.storage[1]), *self.storage[2:]],
            cwd=r.guard.ROOT, env=self.args["env"], check=False)

    def test_stage_confirmation_and_ca_scope(self):
        for change in ({"name": "package"}, {"confirm": ""}, {"ca_sha": None},
                       {"name": "storage", "argv": self.storage},
                       {"argv": ["bash", "unreviewed.sh"]}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.invoke(**change)
        self.child.assert_not_called()

    def test_initial_or_final_review_blocks(self):
        for side_effect in ([{"status": "BLOCKED"}],
                            [{"status": "EXPORT_INPUTS_MATCH"}, {"status": "BLOCKED"}],
                            [{"status": "EXPORT_INPUTS_MATCH"}, ValueError()]):
            self.verify.side_effect = side_effect
            with self.assertRaises(ValueError):
                self.invoke()
        self.child.assert_not_called()

    def test_checkout_and_readiness_fail_closed(self):
        self.checkout.side_effect = [None, ValueError()]
        with self.assertRaises(ValueError):
            self.invoke()
        self.checkout.side_effect = None
        self.readiness.side_effect = [{"status": "DECLARATIONS_COMPLETE"}, {"status": "BLOCKED"}]
        with self.assertRaises(ValueError):
            self.invoke()
        self.child.assert_not_called()

    def test_expiration_after_final_review(self):
        clock = Mock(side_effect=[NOW, NOW, datetime(2026, 1, 1, 13, tzinfo=timezone.utc)])
        with self.assertRaises(ValueError):
            self.invoke(clock=clock)
        self.child.assert_not_called()

    def test_failed_child_not_retried(self):
        self.child.return_value.returncode = 1
        with self.assertRaises(ValueError):
            self.invoke()
        self.assertEqual(self.child.call_count, 1)

    def test_ci_station_rejected(self):
        with patch.dict(r.guard.os.environ, {"GITHUB_ACTIONS": "true"}):
            with self.assertRaises(ValueError):
                r.guard.trusted_env()


if __name__ == "__main__":
    unittest.main()
