#!/usr/bin/env python3
"""Test the execution boundary using injected synthetic validators and runner."""
from datetime import datetime, timezone
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("guard", Path(__file__).with_name("run-reviewed-offline-backup-stage.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)
NOW = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)


class GuardTests(unittest.TestCase):
    def setUp(self):
        self.argv = ["bash", "scripts/ops/package-encrypted-backup.sh", "/workspace",
                     "/packages", "/keys", "A"*40, "40000"]
        self.checkout = Mock()
        self.verify = Mock(return_value={"status": "PROPOSED_ARGUMENTS_MATCH",
                                         "plan_expires_at": "2026-01-01T13:00:00+00:00"})
        self.readiness = Mock(return_value={"status": "DECLARATIONS_COMPLETE"})
        self.run = Mock(return_value=SimpleNamespace(returncode=0))
        self.env = {"PATH": "/usr/bin:/bin", "HOME": "/synthetic"}
        self.args = dict(doc={}, project="a"*20, source_sha="b"*40, plan_sha="c"*64,
                         stage="package", argv=self.argv, confirm=g.CONFIRM,
                         evidence={}, env=self.env, checkout=self.checkout,
                         verify=self.verify, review_readiness=self.readiness,
                         clock=lambda: NOW, run=self.run)

    def invoke(self, **changes):
        g.run_stage(**{**self.args, **changes})

    def test_same_arguments_and_no_automatic_next_stage(self):
        self.invoke()
        self.verify.assert_called_once_with({}, "a"*20, "b"*40, "c"*64,
                                            "package", self.argv, NOW)
        self.run.assert_called_once_with(
            ["/bin/bash", str(g.ROOT / self.argv[1]), *self.argv[2:]],
            cwd=g.ROOT, env=self.env, check=False)
        self.assertEqual(self.checkout.call_count, 2)

    def test_copy_uses_fixed_python(self):
        argv = ["python3", "scripts/ops/copy-encrypted-backup.py", "--source",
                "/packages/backup-abcdefghijkl", "--dest", "/external",
                "--expected-sha256", "d"*64, "--max-bytes", "40000",
                "--confirm", "CONFIRMAR_COPIA_CIFRADA_EXTERNA"]
        self.invoke(stage="external_copy", argv=argv)
        self.run.assert_called_once_with(
            ["/usr/bin/python3", str(g.ROOT / argv[1]), *argv[2:]],
            cwd=g.ROOT, env=self.env, check=False)

    def test_confirmation_and_stage_rejected(self):
        for changes in ({"confirm": ""}, {"stage": "postgres"}, {"stage": "storage"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.invoke(**changes)
        self.run.assert_not_called()

    def test_checkout_readiness_and_plan_fail_closed(self):
        self.checkout.side_effect = ValueError()
        with self.assertRaises(ValueError):
            self.invoke()
        self.checkout.side_effect = None
        self.readiness.return_value = {"status": "BLOCKED"}
        with self.assertRaises(ValueError):
            self.invoke()
        self.readiness.return_value = {"status": "DECLARATIONS_COMPLETE"}
        self.verify.return_value = {"status": "BLOCKED"}
        with self.assertRaises(ValueError):
            self.invoke()
        self.run.assert_not_called()

    def test_expired_before_launch(self):
        self.args["clock"] = Mock(side_effect=[NOW, datetime(2026, 1, 1, 13, tzinfo=timezone.utc)])
        with self.assertRaises(ValueError):
            self.invoke()
        self.run.assert_not_called()

    def test_failed_child_not_retried(self):
        self.run.return_value.returncode = 1
        with self.assertRaises(ValueError):
            self.invoke()
        self.assertEqual(self.run.call_count, 1)

    def test_ci_environment_rejected(self):
        with patch.dict(g.os.environ, {"CI": "true"}):
            with self.assertRaises(ValueError):
                g.trusted_env()


if __name__ == "__main__":
    unittest.main()
