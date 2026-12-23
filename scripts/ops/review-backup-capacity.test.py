#!/usr/bin/env python3
"""Synthetic tests for offline capacity estimates."""
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("capacity", Path(__file__).with_name("review-backup-capacity.py"))
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)


class CapacityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.paths = [self.root / name for name in ("workspace", "package", "external")]
        for path in self.paths:
            path.mkdir(mode=0o700)
        self.samples = {p: {"device": i // 2, "available": c.GIB,
                            "inodes": 1000, "block": 4096, "readonly": False}
                        for i, p in enumerate(self.paths)}

    def tearDown(self):
        self.tmp.cleanup()

    def review(self, **changes):
        args = dict(zip(("workspace", "package", "external"), self.paths))
        args.update(database_bytes=10*c.MIB, storage_bytes=20*c.MIB,
                    object_bytes=5*c.MIB, package_bytes=32*c.MIB,
                    reserve_bytes=c.MIN_RESERVE, inspect=self.samples.__getitem__,
                    locate=lambda _: "/synthetic/tool")
        args.update(changes)
        return c.review(**args)

    def test_grouping_and_no_authorization(self):
        report = self.review()
        self.assertEqual(report["status"], "CAPACITY_ESTIMATE_SUFFICIENT")
        self.assertEqual(report["declared_byte_budgets"], {
            "database": 10*c.MIB, "storage_tar": 20*c.MIB, "storage_object": 5*c.MIB,
            "encrypted_package": 32*c.MIB, "external_ciphertext": 32*c.MIB,
            "reserve_per_device": c.MIN_RESERVE})
        local, external = report["filesystems"]
        self.assertEqual(local["locations"], ["workspace", "package"])
        self.assertEqual(local["required_bytes"], c.MIN_RESERVE + 69*c.MIB)
        self.assertEqual(external["required_bytes"], c.MIN_RESERVE + 33*c.MIB)
        self.assertEqual(local["required_inodes"], 64)
        for key in ("physical_independence_verified", "quota_verified",
                    "tool_versions_verified", "capacity_reserved",
                    "production_backup_authorized", "restore_verified",
                    "deletion_authorized", "deployment_authorized"):
            self.assertIs(report[key], False)

    def test_shared_device_uses_minimum_available(self):
        self.samples[self.paths[0]]["available"] = c.MIN_RESERVE + 68*c.MIB
        result = self.review()
        self.assertEqual(result["status"], "BLOCKED")
        self.assertFalse(result["filesystems"][0]["sufficient"])

    def test_same_device_external_rejected(self):
        self.samples[self.paths[2]]["device"] = 0
        result = self.review()
        self.assertFalse(result["destination_separate_device"])
        self.assertEqual(result["status"], "BLOCKED")

    def test_readonly_inodes_and_dependencies(self):
        self.samples[self.paths[1]]["readonly"] = True
        self.samples[self.paths[2]]["inodes"] = 31
        result = self.review(locate=lambda name: None if name == "pg_dump" else "/test")
        self.assertEqual(result["status"], "BLOCKED")
        self.assertEqual(result["missing_tools"], ["pg_dump"])
        self.assertTrue(all(not g["sufficient"] for g in result["filesystems"]))

    def test_invalid_budgets(self):
        for changes in ({"database_bytes": True}, {"package_bytes": 30*c.MIB},
                        {"reserve_bytes": 0}, {"object_bytes": 21*c.MIB},
                        {"storage_bytes": 3*c.GIB}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.review(**changes)

    def test_real_probe_and_permissions(self):
        sample = c.probe(self.paths[0])
        self.assertGreater(sample["block"], 0)
        self.assertGreaterEqual(sample["available"], 0)
        self.paths[0].chmod(0o755)
        with self.assertRaises(ValueError):
            c.probe(self.paths[0])

    def test_nested_and_symlink_rejected(self):
        child = self.paths[0] / "child"
        child.mkdir(mode=0o700)
        with self.assertRaises(ValueError):
            self.review(package=child)
        link = self.root / "link"
        link.symlink_to(self.paths[1])
        with self.assertRaises(ValueError):
            self.review(package=link)

    def test_rounds_allocations_to_blocks(self):
        result = self.review(database_bytes=1, storage_bytes=1,
                             object_bytes=1, package_bytes=3)
        self.assertEqual(result["filesystems"][0]["required_bytes"],
                         c.MIN_RESERVE + 2*c.MIB + 4*4096)


if __name__ == "__main__":
    unittest.main()
