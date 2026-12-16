#!/usr/bin/env python3
"""Synthetic capacity tests; no writes to real backup locations."""
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "budget", Path(__file__).with_name("review-backup-resource-budget.py"))
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)


class BudgetTests(unittest.TestCase):
    def setUp(self):
        self.paths = {"export": (1, 101, 4*b.GIB, 1000),
                      "package": (1, 102, 4*b.GIB, 1000),
                      "external": (2, 103, 4*b.GIB, 1000)}

    def review(self, database=20*b.MIB, storage=24*b.MIB, largest=8*b.MIB, count=3):
        return b.review("export", "package", "external", database, storage,
                        largest, count, probe=self.paths.__getitem__)

    def test_shared_filesystem_budget_and_no_authorization(self):
        report = self.review()
        self.assertEqual(report["status"], "CAPACITY_ESTIMATE_SUFFICIENT")
        self.assertEqual(len(report["groups"]), 2)
        local = report["groups"][0]
        self.assertEqual(local["roles"], ["export", "package"])
        self.assertEqual(local["required_bytes"], b.RESERVE +
                         report["estimated_dump_bytes"] + report["estimated_storage_tar_bytes"] +
                         8*b.MIB + report["estimated_package_bytes"])
        for flag in ("capacity_reserved", "external_independence_verified",
                     "production_backup_authorized", "restore_verified",
                     "deployment_authorized", "deletion_authorized"):
            self.assertIs(report[flag], False)

    def test_aggregated_space_insufficient(self):
        self.paths["package"] = (1, 102, 800*b.MIB, 1000)
        report = self.review()
        self.assertEqual(report["status"], "BLOCKED")
        self.assertFalse(report["groups"][0]["sufficient"])

    def test_external_space_and_inodes(self):
        self.paths["external"] = (2, 103, 4*b.GIB, 79)
        self.assertEqual(self.review()["status"], "BLOCKED")
        self.paths["external"] = (2, 103, 100*b.MIB, 1000)
        self.assertEqual(self.review()["status"], "BLOCKED")

    def test_same_device_and_duplicate_directory_rejected(self):
        self.paths["external"] = (1, 103, 4*b.GIB, 1000)
        with self.assertRaises(ValueError):
            self.review()
        self.paths["external"] = (2, 103, 4*b.GIB, 1000)
        self.paths["package"] = self.paths["export"]
        with self.assertRaises(ValueError):
            self.review()

    def test_input_limits_and_inconsistent_inventory(self):
        for args in ((True, 0, 0, 0), (0, 0, 0, 0), (b.GIB, 3*b.GIB, b.MIB, 10000),
                     (b.MIB, b.MIB, 0, 1), (b.MIB, b.MIB, b.MIB, 0),
                     (b.MIB, 3*b.MIB, b.MIB, 2), (b.MIB, 0, 0, 10001),
                     (4*b.GIB, 0, 0, 0), (b.MIB, 0, 1, 1)):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.review(*args)

    def test_empty_storage(self):
        self.assertEqual(self.review(storage=0, largest=0, count=0)["status"],
                         "CAPACITY_ESTIMATE_SUFFICIENT")

    def test_real_private_directory_probe(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            p.chmod(0o700)
            device, inode, free, free_inodes = b.inspect(p)
            self.assertEqual((device, inode), (p.stat().st_dev, p.stat().st_ino))
            self.assertGreaterEqual(free, 0)
            self.assertGreaterEqual(free_inodes, 0)
            link = p / "link"
            link.symlink_to(p)
            with self.assertRaises(OSError):
                b.inspect(link)
            p.chmod(0o755)
            with self.assertRaises(ValueError):
                b.inspect(p)
            p.chmod(0o700)


if __name__ == "__main__":
    unittest.main()
