#!/usr/bin/env python3
"""Synthetic argument comparisons, without executing any backup operation."""
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("stage", Path(__file__).with_name("review-backup-stage-arguments.py"))
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)
PROJECT = "a" * 20
SHA = "b" * 40
NOW = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)


class StageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.dirs = {name: str(self.root / name) for name in ("workspace", "package", "external")}
        for value in self.dirs.values():
            Path(value).mkdir(mode=0o700)
        self.samples = {Path(value): {"device": i // 2, "available": s.plan.capacity.GIB,
                                     "inodes": 1000, "block": 4096, "readonly": False}
                        for i, value in enumerate(self.dirs.values())}
        self.doc = {"schema": 1, "project": PROJECT, "source_sha": SHA,
                    "created_at": "2026-01-01T11:00:00+00:00",
                    "expires_at": "2026-01-01T13:00:00+00:00",
                    "directories": self.dirs,
                    "budgets": {"database_bytes": 10000, "storage_bytes": 20000,
                                "object_bytes": 5000, "package_bytes": 40000,
                                "reserve_bytes": s.plan.capacity.MIN_RESERVE},
                    "storage_timeout_seconds": 60}
        fixture = self.root / "fixture"
        fixture.write_text("synthetic")
        fixture.chmod(0o600)
        home = self.root / "gpg"
        home.mkdir(mode=0o700)
        bundle = Path(self.dirs["package"]) / "backup-abcdefghijkl"
        bundle.mkdir(mode=0o700)
        workspace, package, external = self.dirs.values()
        self.commands = {
            "postgres": ["bash", "scripts/ops/export-postgres-backup.sh", workspace,
                         str(fixture), str(fixture), "synthetic", "10000",
                         "CONFIRMAR_EXPORTACION_LECTURA"],
            "storage": ["python3", "scripts/ops/export-storage-backup.py", "--dest", workspace,
                        "--project", PROJECT, "--inventory", str(fixture),
                        "--publishable-key-file", str(fixture), "--access-token-file", str(fixture),
                        "--max-archive-bytes", "20000", "--max-object-bytes", "5000",
                        "--timeout-seconds", "60", "--confirm", "CONFIRMAR_EXPORTACION_LECTURA"],
            "package": ["bash", "scripts/ops/package-encrypted-backup.sh", workspace, package,
                        str(home), "A"*40, "40000"],
            "external_copy": ["python3", "scripts/ops/copy-encrypted-backup.py", "--source",
                              str(bundle), "--dest", external, "--expected-sha256", "c"*64,
                              "--max-bytes", "40000", "--confirm", "CONFIRMAR_COPIA_CIFRADA_EXTERNA"],
        }
        self.digest = self.review_plan(self.doc, PROJECT, SHA, NOW)["plan_sha256"]

    def tearDown(self):
        self.tmp.cleanup()

    def review_plan(self, doc, project, source_sha, now):
        def capacity(**kwargs):
            return s.plan.capacity.review(**kwargs, inspect=self.samples.__getitem__,
                                          locate=lambda _: "/synthetic/tool")
        return s.plan.review(doc, project, source_sha, now, check_capacity=capacity)

    def verify(self, stage, argv=None, **kwargs):
        params = dict(doc=self.doc, project=PROJECT, source_sha=SHA,
                      expected_plan_sha=self.digest, stage=stage,
                      argv=self.commands[stage] if argv is None else argv,
                      now=NOW, review_plan=self.review_plan)
        params.update(kwargs)
        return s.verify(**params)

    def test_all_four_stages_and_no_authorization(self):
        for stage in self.commands:
            result = self.verify(stage)
            self.assertEqual(result["status"], "PROPOSED_ARGUMENTS_MATCH")
            self.assertTrue(result["proposed_arguments_match"])
            for flag in ("execution_arguments_verified", "credential_scope_verified",
                         "capacity_reserved", "production_backup_created",
                         "production_backup_authorized", "restore_verified",
                         "deletion_authorized", "deployment_authorized"):
                self.assertIs(result[flag], False)
            self.assertNotIn(str(self.root), json.dumps(result))

    def test_budget_project_and_route_changes(self):
        for stage, index, value in (
            ("postgres", 6, "10001"), ("storage", 13, "20001"),
            ("storage", 17, "61"), ("storage", 5, "z"*20),
            ("package", 6, "40001"), ("external_copy", 9, "40001"),
            ("postgres", 2, self.dirs["package"]), ("external_copy", 5, self.dirs["workspace"])):
            cmd = self.commands[stage].copy()
            cmd[index] = value
            with self.subTest(stage=stage, index=index), self.assertRaises(ValueError):
                self.verify(stage, cmd)

    def test_extra_duplicate_and_alternative_commands(self):
        for stage, cmd in self.commands.items():
            with self.subTest(stage=stage), self.assertRaises(ValueError):
                self.verify(stage, cmd + ["--max-bytes", "40000"])
            changed = cmd.copy()
            changed[1] = "unreviewed.py"
            with self.assertRaises(ValueError):
                self.verify(stage, changed)

    def test_expiry_and_digest_mismatch(self):
        with self.assertRaises(ValueError):
            self.verify("postgres", now=datetime(2026, 1, 1, 13, tzinfo=timezone.utc))
        self.doc["budgets"]["package_bytes"] += 1
        with self.assertRaises(ValueError):
            self.verify("package")

    def test_capacity_block(self):
        self.samples[Path(self.dirs["external"])]["device"] = 0
        result = self.verify("external_copy")
        self.assertEqual(result["status"], "BLOCKED")
        self.assertFalse(result["proposed_arguments_match"])

    def test_private_paths_and_bundle_location(self):
        fixture = Path(self.commands["postgres"][3])
        fixture.chmod(0o644)
        with self.assertRaises(ValueError):
            self.verify("postgres")
        other = Path(self.dirs["workspace"]) / "backup-abcdefghijkl"
        other.mkdir(mode=0o700)
        cmd = self.commands["external_copy"].copy()
        cmd[3] = str(other)
        with self.assertRaises(ValueError):
            self.verify("external_copy", cmd)


if __name__ == "__main__":
    unittest.main()
