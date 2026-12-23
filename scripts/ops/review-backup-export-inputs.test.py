#!/usr/bin/env python3
"""Synthetic input validation, no credentials or connections."""
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location("review", Path(__file__).with_name("review-backup-export-inputs.py"))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
PROJECT = "a"*20
NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


class ExportInputsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.ca = self.root / "ca.pem"
        self.ca.write_bytes(b"synthetic CA bytes, not a certificate")
        self.ca.chmod(0o600)
        self.profile = ("[backup]\nhost=db." + PROJECT + ".supabase.co\nport=5432\n"
                        "dbname=postgres\nuser=backup_reader\nsslmode=verify-full\n"
                        "sslrootcert=" + str(self.ca) + "\n").encode("ascii")
        self.service = self.root / "service.conf"
        self.service.write_bytes(self.profile)
        self.service.chmod(0o600)
        self.inventory = self.root / "inventory.json"
        self.inventory.write_text(json.dumps({"project": PROJECT, "objects": [
            {"bucket": "synthetic", "name": "test.bin", "size": 5}]}))
        self.inventory.chmod(0o600)
        self.compare = Mock(return_value={"status": "PROPOSED_ARGUMENTS_MATCH"})

    def tearDown(self):
        self.tmp.cleanup()

    def sha(self, path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def pg(self, **changes):
        args = dict(doc={}, project=PROJECT, source_sha="b"*40, plan_sha="c"*64,
                    name="postgres", argv=["bash", "scripts/ops/export-postgres-backup.sh",
                                           "/synthetic", str(self.service), "/unused", "backup",
                                           "10000", "CONFIRMAR_EXPORTACION_LECTURA"],
                    input_sha=self.sha(self.service), ca_sha=self.sha(self.ca),
                    now=NOW, compare=self.compare)
        return r.verify(**{**args, **changes})

    def st(self, **changes):
        args = dict(doc={}, project=PROJECT, source_sha="b"*40, plan_sha="c"*64,
                    name="storage", argv=["python3", "scripts/ops/export-storage-backup.py",
                    "--dest", "/synthetic", "--project", PROJECT, "--inventory", str(self.inventory),
                    "--publishable-key-file", "/unused", "--access-token-file", "/unused",
                    "--max-archive-bytes", "10240", "--max-object-bytes", "1024",
                    "--timeout-seconds", "60", "--confirm", "CONFIRMAR_EXPORTACION_LECTURA"],
                    input_sha=self.sha(self.inventory), ca_sha=None, now=NOW, compare=self.compare)
        return r.verify(**{**args, **changes})

    def test_direct_profile_and_no_authorization(self):
        report = self.pg()
        self.assertEqual(report["status"], "EXPORT_INPUTS_MATCH")
        self.assertTrue(report["configured_target_matches_project"])
        for flag in ("credential_scope_verified", "tls_connection_verified",
                     "execution_arguments_verified", "production_backup_authorized"):
            self.assertIs(report[flag], False)
        self.assertNotIn(str(self.root), json.dumps(report))

    def test_profile_rejects_alternate_targets_and_options(self):
        for raw in (self.profile.replace(b"db."+PROJECT.encode(), b"db."+b"z"*20),
                    self.profile.replace(b"port=5432", b"port=6543"),
                    self.profile.replace(b"sslmode=verify-full", b"sslmode=require"),
                    self.profile + b"hostaddr=127.0.0.1\n",
                    self.profile + b"password=synthetic\n",
                    self.profile + b"host=db."+PROJECT.encode()+b".supabase.co\n",
                    self.profile + b"[other]\n",
                    self.profile.replace(b"user=backup_reader", b"user=backup,other")):
            self.service.write_bytes(raw)
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                self.pg()

    def test_approved_bytes_and_ca_required(self):
        for changes in ({"input_sha": "0"*64}, {"ca_sha": "0"*64}, {"ca_sha": None}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.pg(**changes)
        self.ca.chmod(0o644)
        with self.assertRaises(ValueError):
            self.pg()

    def test_storage_inventory_and_exact_budget(self):
        report = self.st()
        self.assertEqual(report["status"], "EXPORT_INPUTS_MATCH")
        self.assertEqual(report["inventory_objects"], 1)
        self.assertEqual(report["expected_storage_archive_bytes"], 10240)
        self.inventory.write_text(json.dumps({"project": PROJECT, "objects": [
            {"bucket": "synthetic", "name": "test.bin", "size": 1025}]}))
        with self.assertRaises(ValueError):
            self.st()

    def test_storage_project_and_digest_mismatch(self):
        with self.assertRaises(ValueError):
            self.st(input_sha="0"*64)
        self.inventory.write_text(json.dumps({"project": "z"*20, "objects": []}))
        with self.assertRaises(ValueError):
            self.st()

    def test_blocked_plan_does_not_read_inputs(self):
        self.compare.return_value = {"status": "BLOCKED"}
        self.assertEqual(self.pg(input_sha=None, ca_sha=None)["status"], "BLOCKED")


if __name__ == "__main__":
    unittest.main()
