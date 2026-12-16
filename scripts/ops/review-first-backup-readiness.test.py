#!/usr/bin/env python3
"""Synthetic tests for the review-only first backup checklist."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("readiness", Path(__file__).with_name("review-first-backup-readiness.py"))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
PROJECT = "a" * 20
SHA = "b" * 40
NOW = "2026-12-16T10:00:00+00:00"
RECENT = "2026-12-16T09:00:00+00:00"


def fixture():
    return {"schema": 1, "project": PROJECT, "source_sha": SHA,
            "checks": {name: {"state": "confirmed", "checked_at": RECENT,
                              "evidence_ref": "EV-SYNTHETIC"}
                       for name in r.CHECKS}}


class ReadinessTests(unittest.TestCase):
    def review(self, doc):
        return r.review(doc, PROJECT, SHA, NOW)

    def test_complete_is_not_authorization(self):
        report = self.review(fixture())
        self.assertEqual(report["status"], "DECLARATIONS_COMPLETE")
        self.assertEqual(len(report["checks"]), 12)
        for key in ("evidence_authenticated", "production_backup_created",
                    "production_backup_authorized", "restore_verified",
                    "deletion_authorized", "deployment_authorized"):
            self.assertIs(report[key], False)
        self.assertNotIn("EV-SYNTHETIC", json.dumps(report))

    def test_missing_and_blocked(self):
        doc = fixture()
        del doc["checks"]["operator_and_window"]
        doc["checks"]["postgres_read_role_and_tls"]["state"] = "blocked"
        report = self.review(doc)
        self.assertEqual(report["status"], "BLOCKED")
        statuses = {row["check"]: row["status"] for row in report["checks"]}
        self.assertEqual(statuses["operator_and_window"], "MISSING")
        self.assertEqual(statuses["postgres_read_role_and_tls"], "BLOCKED")

    def test_stale_and_key_custody_window(self):
        doc = fixture()
        for name in ("operator_and_window", "recovery_key_custody_and_trial"):
            doc["checks"][name]["checked_at"] = "2026-12-14T09:00:00+00:00"
        statuses = {row["check"]: row["status"] for row in self.review(doc)["checks"]}
        self.assertEqual(statuses["operator_and_window"], "STALE")
        self.assertEqual(statuses["recovery_key_custody_and_trial"], "DECLARED_CURRENT")

    def test_future_and_bad_evidence(self):
        for value in ("2027-01-01T00:00:00+00:00", "2026-12-16T09:00:00Z"):
            doc = fixture()
            doc["checks"]["operator_and_window"]["checked_at"] = value
            with self.assertRaises(ValueError):
                self.review(doc)
        doc = fixture()
        doc["checks"]["operator_and_window"]["evidence_ref"] = "https://example.invalid"
        with self.assertRaises(ValueError):
            self.review(doc)

    def test_wrong_scope_and_unknown_check(self):
        for key, value in (("project", "c" * 20), ("source_sha", "c" * 40),
                           ("schema", True)):
            doc = fixture()
            doc[key] = value
            with self.assertRaises(ValueError):
                self.review(doc)
        doc = fixture()
        doc["checks"]["unknown"] = {}
        with self.assertRaises(ValueError):
            self.review(doc)

    def test_private_input_and_no_symlinks(self):
        old = os.umask(0o077)
        try:
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "evidence.json"
                path.write_text(json.dumps(fixture()))
                self.assertEqual(r.read_private(path), fixture())
                path.chmod(0o644)
                with self.assertRaises(ValueError):
                    r.read_private(path)
                path.chmod(0o600)
                path.write_text('{"schema":1,"schema":2}')
                with self.assertRaises(ValueError):
                    r.read_private(path)
                link = path.with_name("link.json")
                link.symlink_to(path)
                with self.assertRaises(OSError):
                    r.read_private(link)
        finally:
            os.umask(old)


if __name__ == "__main__":
    unittest.main()
