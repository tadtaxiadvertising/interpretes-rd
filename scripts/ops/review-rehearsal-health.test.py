#!/usr/bin/env python3
"""Synthetic journal inspection tests; no production operations."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("health", Path(__file__).with_name("review-rehearsal-health.py"))
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)
NOW = "2026-12-16T10:00:00+00:00"
RECENT = "2026-12-16T09:00:00+00:00"
OLD = "2026-12-14T09:00:00+00:00"


class HealthTests(unittest.TestCase):
    def setUp(self):
        self.old_umask = os.umask(0o077)
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        with h.o.exclusive_lock(self.root):
            pass

    def tearDown(self):
        self.tmp.cleanup()
        os.umask(self.old_umask)

    def run_fixture(self, when=RECENT, runner=lambda _: None):
        with patch.object(h.o, "utc_now", return_value=when):
            return h.o.rehearse(self.root, runner=runner)

    def review(self):
        return h.review(self.root, NOW)

    def test_no_evidence(self):
        self.assertEqual(self.review()["status"], "NO_EVIDENCE")

    def test_success_does_not_authorize_production(self):
        result = self.run_fixture()
        path = self.root / ("rehearsal-" + result["run_id"] + ".json")
        original = path.read_bytes()
        report = self.review()
        self.assertEqual(report["status"], "RECENT_SYNTHETIC_SUCCESS")
        self.assertEqual(report["last_synthetic_success"], RECENT)
        self.assertEqual(report["production_backup_status"], "NOT_VERIFIED")
        for flag in ("restore_verified", "deletion_authorized", "deployment_authorized"):
            self.assertIs(report[flag], False)
        self.assertEqual(path.read_bytes(), original)

    def test_stale(self):
        self.run_fixture(OLD)
        self.assertEqual(self.review()["status"], "STALE")

    def test_busy(self):
        with h.o.exclusive_lock(self.root):
            result = self.review()
            self.assertEqual(result["status"], "BUSY")
            self.assertIsNone(result["apparently_interrupted_runs"])

    def test_interrupted_and_failed(self):
        def interrupt(command):
            raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.run_fixture(OLD, interrupt)
        self.run_fixture()
        self.assertEqual(self.review()["status"], "REVIEW_REQUIRED")
        self.assertEqual(self.review()["apparently_interrupted_runs"], 1)

    def test_latest_failure(self):
        self.run_fixture(OLD)
        def fail(command):
            raise RuntimeError()
        self.run_fixture(RECENT, fail)
        result = self.review()
        self.assertEqual(result["status"], "REVIEW_REQUIRED")
        self.assertEqual(result["failed_runs"], 1)

    def test_impossible_success_and_future_timestamp(self):
        result = self.run_fixture()
        path = self.root / ("rehearsal-" + result["run_id"] + ".json")
        result["stages"][0]["status"] = "NOT_RUN"
        path.write_text(json.dumps(result))
        with self.assertRaises(ValueError):
            self.review()
        result["stages"][0]["status"] = "PASSED"
        result["finished_at"] = "2027-01-01T00:00:00+00:00"
        path.write_text(json.dumps(result))
        with self.assertRaises(ValueError):
            self.review()

    def test_corrupt_symlink_and_unsafe_permissions(self):
        result = self.run_fixture()
        path = self.root / ("rehearsal-" + result["run_id"] + ".json")
        path.chmod(0o644)
        with self.assertRaises(ValueError):
            self.review()
        path.chmod(0o600)
        path.write_text('{"mode":1,"mode":2}')
        with self.assertRaises(ValueError):
            self.review()
        path.unlink()
        path.symlink_to(self.root / h.o.LOCK)
        with self.assertRaises(OSError):
            self.review()

    def test_missing_lock_never_created(self):
        (self.root / h.o.LOCK).unlink()
        with self.assertRaises(FileNotFoundError):
            self.review()
        self.assertEqual(list(self.root.iterdir()), [])

    def test_journal_limit(self):
        self.run_fixture()
        with patch.object(h, "MAX_JOURNALS", 0):
            with self.assertRaises(ValueError):
                self.review()


if __name__ == "__main__":
    unittest.main()
