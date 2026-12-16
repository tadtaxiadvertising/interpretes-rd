#!/usr/bin/env python3
"""Local synthetic copies; no real storage providers or network."""
import hashlib
import importlib.util
import io
import subprocess
import sys
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("copier", Path(__file__).with_name("copy-encrypted-backup.py"))
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)
DATA = b"synthetic ciphertext fixture"
SHA = hashlib.sha256(DATA).hexdigest()


class CopyTests(unittest.TestCase):
    def setUp(self):
        self.old = os.umask(0o077)
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.source, self.dest = root / "source", root / "dest"
        self.source.mkdir()
        self.dest.mkdir()
        (self.source / "backup.tar.gpg").write_bytes(DATA)
        (self.source / "SHA256SUMS").write_text(SHA + "  backup.tar.gpg\n")
        (self.source / "COMPLETE").write_bytes(c.MARKER)
        self.target = self.dest / ("backup-" + SHA)

    def tearDown(self):
        self.tmp.cleanup()
        os.umask(self.old)

    def copy(self, expected=SHA, max_bytes=len(DATA)):
        with patch.object(c, "separate_filesystems", return_value=True):
            return c.copy_bundle(self.source, self.dest, expected, max_bytes)

    def test_copy_and_no_overwrite(self):
        self.assertEqual(self.copy(), self.target)
        for name in c.NAMES:
            self.assertEqual((self.target / name).read_bytes(), (self.source / name).read_bytes())
            self.assertEqual((self.target / name).stat().st_mode & 0o777, 0o600)
        with self.assertRaises(FileExistsError):
            self.copy()
        self.assertEqual((self.target / "backup.tar.gpg").read_bytes(), DATA)

    def test_budget_rejected_before_destination_creation(self):
        for limit in (0, -1, True, 1.5, c.MAX_BYTES + 1, len(DATA) - 1):
            with self.subTest(limit=limit), self.assertRaises(ValueError):
                self.copy(max_bytes=limit)
            self.assertEqual(list(self.dest.iterdir()), [])

    def test_stream_budget_checked_before_write(self):
        target = io.BytesIO()
        with self.assertRaises(ValueError):
            c.digest(io.BytesIO(DATA), len(DATA) - 1, target)
        self.assertEqual(target.getvalue(), b"")
        self.assertEqual(c.digest(io.BytesIO(DATA), len(DATA), target), SHA)
        self.assertEqual(target.getvalue(), DATA)

    def test_old_cli_requires_explicit_budget(self):
        result = subprocess.run(
            [sys.executable, str(Path(c.__file__)), "--source", str(self.source),
             "--dest", str(self.dest), "--expected-sha256", SHA,
             "--confirm", "CONFIRMAR_COPIA_CIFRADA_EXTERNA"],
            capture_output=True, check=False)
        self.assertEqual(result.returncode, 2)
        self.assertIn(b"--max-bytes", result.stderr)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_same_filesystem(self):
        with self.assertRaises(ValueError):
            c.copy_bundle(self.source, self.dest, SHA, len(DATA))
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_wrong_hash_and_corruption(self):
        with self.assertRaises(ValueError):
            self.copy("0" * 64)
        (self.source / "backup.tar.gpg").write_bytes(b"corrupt")
        with self.assertRaises(ValueError):
            self.copy()
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_incomplete_or_extra_source(self):
        (self.source / "COMPLETE").unlink()
        with self.assertRaises(ValueError):
            self.copy()
        (self.source / "COMPLETE").write_bytes(c.MARKER)
        (self.source / "unexpected").touch()
        with self.assertRaises(ValueError):
            self.copy()
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_symlink_and_permissions(self):
        file = self.source / "backup.tar.gpg"
        file.chmod(0o644)
        with self.assertRaises(ValueError):
            self.copy()
        file.unlink()
        file.symlink_to(self.source / "SHA256SUMS")
        with self.assertRaises(OSError):
            self.copy()
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_readback_failure_never_completes(self):
        with patch.object(c, "digest", side_effect=[SHA, SHA, "0" * 64]):
            with self.assertRaises(ValueError):
                self.copy()
        self.assertTrue(self.target.is_dir())
        self.assertFalse((self.target / "COMPLETE").exists())

    def test_sync_failure_never_completes(self):
        with patch.object(c, "sync_dir", side_effect=[None, None, OSError("synthetic")]):
            with self.assertRaises(OSError):
                self.copy()
        self.assertFalse((self.target / "COMPLETE").exists())


if __name__ == "__main__":
    unittest.main()
