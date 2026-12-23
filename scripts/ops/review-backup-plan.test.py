#!/usr/bin/env python3
"""Synthetic private plan reviews; no real export or network."""
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("plan", Path(__file__).with_name("review-backup-plan.py"))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
PROJECT = "a" * 20
SHA = "b" * 40
NOW = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.dirs = {name: self.root / name for name in ("workspace", "package", "external")}
        for path in self.dirs.values():
            path.mkdir(mode=0o700)
        self.samples = {path: {"device": index // 2, "available": p.capacity.GIB,
                              "inodes": 1000, "block": 4096, "readonly": False}
                        for index, path in enumerate(self.dirs.values())}
        self.doc = {
            "schema": 1, "project": PROJECT, "source_sha": SHA,
            "created_at": "2026-01-01T11:00:00+00:00",
            "expires_at": "2026-01-01T13:00:00+00:00",
            "directories": {name: str(path) for name, path in self.dirs.items()},
            "budgets": {"database_bytes": 10000, "storage_bytes": 20000,
                        "object_bytes": 5000, "package_bytes": 40000,
                        "reserve_bytes": p.capacity.MIN_RESERVE},
            "storage_timeout_seconds": 60,
        }

    def tearDown(self):
        self.tmp.cleanup()

    def review(self, **kwargs):
        def capacity(**args):
            return p.capacity.review(**args, inspect=self.samples.__getitem__,
                                     locate=lambda _: "/synthetic/tool")
        params = dict(doc=self.doc, project=PROJECT, source_sha=SHA, now=NOW,
                      check_capacity=capacity)
        params.update(kwargs)
        return p.review(**params)

    def test_single_budget_source_and_no_authorization(self):
        result = self.review()
        self.assertEqual(result["status"], "CAPACITY_ESTIMATE_SUFFICIENT")
        self.assertEqual(result["stage_budget_arguments"], {
            "postgres": ["10000"],
            "storage": ["--max-archive-bytes", "20000", "--max-object-bytes", "5000",
                        "--timeout-seconds", "60"],
            "package": ["40000"], "external_copy": ["--max-bytes", "40000"]})
        self.assertTrue(result["stage_arguments_generated"])
        for flag in ("execution_arguments_verified", "production_backup_created",
                     "production_backup_authorized", "capacity_reserved", "restore_verified",
                     "deletion_authorized", "deployment_authorized"):
            self.assertIs(result[flag], False)
        self.assertNotIn(str(self.root), json.dumps(result))
        self.assertRegex(result["plan_sha256"], r"^[a-f0-9]{64}$")
        self.doc["budgets"]["package_bytes"] += 1
        revised = self.review()
        self.assertNotEqual(result["plan_sha256"], revised["plan_sha256"])
        self.assertEqual(revised["stage_budget_arguments"]["external_copy"][-1], "40001")

    def test_blocked_capacity_never_generates_arguments(self):
        self.samples[self.dirs["external"]]["device"] = 0
        result = self.review()
        self.assertEqual(result["status"], "BLOCKED")
        self.assertNotIn("stage_budget_arguments", result)
        self.assertFalse(result["stage_arguments_generated"])

    def test_identity_and_expiration(self):
        for changes in ({"project": "c"*20}, {"source_sha": "d"*40},
                        {"now": datetime(2026, 1, 1, 13, tzinfo=timezone.utc)},
                        {"now": datetime(2026, 1, 1, 10, tzinfo=timezone.utc)}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.review(**changes)
        self.doc["expires_at"] = "2026-01-03T13:00:00+00:00"
        with self.assertRaises(ValueError):
            self.review()

    def test_invalid_budget_and_timeout(self):
        for value in (True, 0, 901, "60"):
            self.doc["storage_timeout_seconds"] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.review()
        self.doc["storage_timeout_seconds"] = 60
        self.doc["budgets"]["package_bytes"] = 30000
        with self.assertRaises(ValueError):
            self.review()

    def test_unknown_fields_and_noncanonical_directory(self):
        self.doc["password"] = "synthetic"
        with self.assertRaises(ValueError):
            self.review()
        del self.doc["password"]
        link = self.root / "link"
        link.symlink_to(self.dirs["workspace"])
        self.doc["directories"]["workspace"] = str(link)
        with self.assertRaises(ValueError):
            self.review()

    def test_private_reader(self):
        plan = self.root / "plan.json"
        plan.write_text(json.dumps(self.doc))
        plan.chmod(0o600)
        self.assertEqual(p.readiness.read_private(plan), self.doc)
        plan.chmod(0o644)
        with self.assertRaises(ValueError):
            p.readiness.read_private(plan)
        plan.chmod(0o600)
        plan.write_text('{"schema":1,"schema":1}')
        with self.assertRaises(ValueError):
            p.readiness.read_private(plan)
        link = self.root / "plan-link"
        link.symlink_to(plan)
        with self.assertRaises(OSError):
            p.readiness.read_private(link)
        os.link(plan, self.root / "plan-hardlink")
        with self.assertRaises(ValueError):
            p.readiness.read_private(plan)


if __name__ == "__main__":
    unittest.main()
