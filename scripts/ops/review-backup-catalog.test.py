#!/usr/bin/env python3
"""Synthetic retention reconciliation tests; no actual backup destination."""
import hashlib
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("reviewer", Path(__file__).with_name("review-backup-catalog.py"))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
NOW = "2026-12-15T22:00:00Z"


class ReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.old_umask = os.umask(0o077)
        self.tmp = tempfile.TemporaryDirectory()
        self.dest = Path(self.tmp.name)
        self.catalog = {"schema": 1, "backups": []}
        self.today = self.add(b"today", "2026-12-15T01:00:00Z")
        self.yesterday = self.add(b"yesterday", "2026-12-14T01:00:00Z")
        self.old = self.add(b"old", "2026-01-01T01:00:00Z")

    def tearDown(self):
        self.tmp.cleanup()
        os.umask(self.old_umask)

    def add(self, data, stamp, state="copy_verified", protected=False):
        sha = hashlib.sha256(data).hexdigest()
        folder = self.dest / ("backup-" + sha)
        folder.mkdir(mode=0o700)
        (folder / "backup.tar.gpg").write_bytes(data)
        (folder / "SHA256SUMS").write_text(sha + "  backup.tar.gpg\n")
        if state == "copy_verified":
            (folder / "COMPLETE").write_bytes(r.copier.MARKER)
        self.catalog["backups"].append({"sha256": sha, "created_at": stamp,
                                        "state": state, "protected": protected})
        return folder

    def review(self):
        return r.review(self.catalog, NOW, self.dest)

    def test_verified_plan(self):
        result = self.review()
        self.assertTrue(result["destination_reconciled"])
        self.assertEqual(result["ciphertext_copies_checked"], 3)
        self.assertFalse(result["deletion_authorized"])
        self.assertFalse(result["catalog_verified"])
        self.assertFalse(result["restore_verified"])
        by_sha = {row["sha256"]: row["decision"] for row in result["entries"]}
        self.assertEqual(by_sha[self.old.name[7:]], "REVIEW_EXPIRATION")
        self.assertEqual(by_sha[self.today.name[7:]], "KEEP")
        self.assertEqual((self.old / "backup.tar.gpg").read_bytes(), b"old")

    def test_missing_and_unknown_directory(self):
        self.today.rename(self.dest / "unknown")
        with self.assertRaises(ValueError):
            self.review()
        (self.dest / "unknown").rename(self.today)
        self.catalog["backups"].pop()
        with self.assertRaises(ValueError):
            self.review()

    def test_corruption_and_missing_marker(self):
        (self.today / "backup.tar.gpg").write_bytes(b"corrupt")
        with self.assertRaises(ValueError):
            self.review()
        (self.today / "backup.tar.gpg").write_bytes(b"today")
        (self.today / "COMPLETE").unlink()
        with self.assertRaises(ValueError):
            self.review()

    def test_wrong_manifest_or_extra_file(self):
        manifest = self.today / "SHA256SUMS"
        original = manifest.read_bytes()
        manifest.write_text("bad\n")
        with self.assertRaises(ValueError):
            self.review()
        manifest.write_bytes(original)
        (self.today / "extra").touch()
        with self.assertRaises(ValueError):
            self.review()

    def test_symlink_and_permissions(self):
        file = self.today / "backup.tar.gpg"
        file.chmod(0o644)
        with self.assertRaises(ValueError):
            self.review()
        file.unlink()
        file.symlink_to(self.old / "backup.tar.gpg")
        with self.assertRaises(ValueError):
            self.review()

    def test_unverified_remains_protected(self):
        folder = self.add(b"partial", "2026-01-02T01:00:00Z", "incomplete")
        result = self.review()
        self.assertEqual(result["ciphertext_copies_checked"], 3)
        entry = next(row for row in result["entries"] if row["sha256"] == folder.name[7:])
        self.assertEqual(entry["decision"], "KEEP")
        self.assertFalse((folder / "COMPLETE").exists())

    def test_byte_budget_fails_closed(self):
        with patch.object(r, "MAX_REVIEW_BYTES", 5):
            with self.assertRaises(ValueError):
                self.review()


if __name__ == "__main__":
    unittest.main()
