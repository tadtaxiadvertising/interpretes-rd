#!/usr/bin/env python3
"""Synthetic retention policies; no provider or deletion operations."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("planner", Path(__file__).with_name("plan-backup-retention.py"))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
NOW = "2026-01-05T12:00:00Z"


def backup(n, date, state="copy_verified", protected=False):
    return {"sha256": f"{n:064x}", "created_at": date, "state": state, "protected": protected}


def catalog(*rows):
    return {"schema": 1, "backups": list(rows)}


class RetentionTests(unittest.TestCase):
    def setUp(self):
        self.today = backup(1, NOW)
        self.yesterday = backup(2, "2026-01-04T12:00:00Z")
        self.old = backup(3, "2025-07-01T12:00:00Z")

    def decisions(self, *rows):
        result = p.plan(catalog(*rows), NOW)
        self.assertFalse(result["deletion_authorized"])
        self.assertFalse(result["restore_verified"])
        return {row["sha256"]: row for row in result["entries"]}

    def test_daily_weekly_monthly_across_year(self):
        weekly = backup(4, "2025-12-22T12:00:00Z")
        monthly = backup(5, "2025-11-15T12:00:00Z")
        daily = backup(6, "2025-12-31T12:00:00Z")
        rows = self.decisions(self.today, self.yesterday, self.old, weekly, monthly, daily)
        self.assertIn("weekly", rows[weekly["sha256"]]["reasons"])
        self.assertIn("monthly", rows[monthly["sha256"]]["reasons"])
        self.assertIn("daily", rows[daily["sha256"]]["reasons"])
        self.assertEqual(rows[self.old["sha256"]]["decision"], "REVIEW_EXPIRATION")

    def test_protected_and_unverified_are_kept(self):
        protected = {**self.old, "protected": True}
        pending = backup(4, "2025-07-02T00:00:00Z", "incomplete")
        unknown = backup(5, "2025-07-03T00:00:00Z", "unverified")
        rows = self.decisions(self.today, self.yesterday, protected, pending, unknown)
        self.assertTrue(all(row["decision"] == "KEEP" for row in rows.values()))

    def test_missing_recent_coverage_blocks_expiration(self):
        for records in ((self.today, self.old), (self.yesterday, self.old), (self.old,), ()):
            result = p.plan(catalog(*records), NOW)
            self.assertFalse(result["recent_coverage_declared"])
            self.assertTrue(all(row["decision"] == "KEEP" for row in result["entries"]))

    def test_latest_distinct_days_kept_even_if_old(self):
        older = backup(5, "2025-06-01T00:00:00Z")
        rows = self.decisions(self.old, older)
        self.assertTrue(all("latest_distinct_day" in row["reasons"] for row in rows.values()))

    def test_deterministic_tie_and_duplicate_rejection(self):
        other = backup(9, NOW)
        a = p.plan(catalog(other, self.today, self.yesterday), NOW)
        b = p.plan(catalog(self.yesterday, self.today, other), NOW)
        self.assertEqual(a, b)
        with self.assertRaises(ValueError): p.plan(catalog(self.today, self.today), NOW)

    def test_invalid_evidence(self):
        for changes in ({"created_at": "2026-01-06T00:00:00Z"}, {"created_at": "2026-01-05T12:00:00+00:00"},
                        {"protected": 1}, {"sha256": "bad"}, {"state": "restored"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                p.plan(catalog({**self.today, **changes}), NOW)
        with self.assertRaises(ValueError): p.plan({"schema": True, "backups": []}, NOW)

    def test_private_catalog_and_duplicate_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "catalog.json"
            path.write_text(json.dumps(catalog(self.today)))
            path.chmod(0o600)
            self.assertEqual(p.read_catalog(path), catalog(self.today))
            link = Path(tmp) / "link.json"
            link.symlink_to(path)
            with self.assertRaises(OSError): p.read_catalog(link)
            path.chmod(0o644)
            with self.assertRaises(ValueError): p.read_catalog(path)
            path.chmod(0o600)
            path.write_text('{"schema":1,"schema":1,"backups":[]}')
            with self.assertRaises(ValueError): p.read_catalog(path)


if __name__ == "__main__":
    unittest.main()
