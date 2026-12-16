#!/usr/bin/env python3
"""Test the synthetic rehearsal controller without running external services."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("orchestrator", Path(__file__).with_name("rehearse-backup-pipeline.py"))
o = importlib.util.module_from_spec(spec)
spec.loader.exec_module(o)


class RehearsalTests(unittest.TestCase):
    def setUp(self):
        self.old_umask = os.umask(0o077)
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()
        os.umask(self.old_umask)

    def test_order_and_no_authorization(self):
        calls = []
        report = o.rehearse(self.root, runner=calls.append)
        self.assertEqual(calls, [command for _, command in o.STAGES])
        self.assertEqual(report["status"], "REHEARSAL_PASSED")
        self.assertTrue(all(s["status"] == "PASSED" for s in report["stages"]))
        for key in ("production_backup_created", "restore_verified", "deletion_authorized", "deployment_authorized"):
            self.assertIs(report[key], False)

    def test_failure_stops_following_stages(self):
        calls = []
        def runner(command):
            calls.append(command)
            if len(calls) == 3:
                raise subprocess.CalledProcessError(1, command)
        report = o.rehearse(self.root, runner=runner)
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertEqual([s["status"] for s in report["stages"]],
                         ["PASSED", "PASSED", "FAILED"] + ["NOT_RUN"] * (len(o.STAGES) - 3))
        self.assertEqual(len(calls), 3)
        self.assertEqual(o.rehearse(self.root, runner=lambda _: None)["status"], "REHEARSAL_PASSED")

    def test_timeout_stops(self):
        def timeout(command):
            raise subprocess.TimeoutExpired(command, 120)
        report = o.rehearse(self.root, runner=timeout)
        self.assertEqual(report["stages"][0]["status"], "FAILED")
        self.assertTrue(all(s["status"] == "NOT_RUN" for s in report["stages"][1:]))

    def test_exclusive_lock(self):
        with o.exclusive_lock(self.root):
            with self.assertRaises(BlockingIOError):
                o.rehearse(self.root, runner=lambda _: self.fail("must not run"))
        self.assertEqual(o.rehearse(self.root, runner=lambda _: None)["status"], "REHEARSAL_PASSED")

    def test_lock_symlink_and_permissions(self):
        self.root.chmod(0o755)
        with self.assertRaises(ValueError):
            o.rehearse(self.root, runner=lambda _: self.fail("must not run"))
        self.root.chmod(0o700)
        target = self.root / "sentinel"
        target.write_text("unchanged")
        (self.root / o.LOCK).symlink_to(target)
        with self.assertRaises(OSError):
            o.rehearse(self.root, runner=lambda _: self.fail("must not run"))
        self.assertEqual(target.read_text(), "unchanged")

    def journals(self):
        return sorted(self.root.glob("rehearsal-*.json"))

    def test_journal_tracks_success_and_failure(self):
        import json
        result = o.rehearse(self.root, runner=lambda _: None)
        path = self.root / ("rehearsal-" + result["run_id"] + ".json")
        self.assertEqual(json.loads(path.read_text()), result)
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertIn("finished_at", result)

        def fail(command):
            raise subprocess.CalledProcessError(1, command)
        failed = o.rehearse(self.root, runner=fail)
        other = self.root / ("rehearsal-" + failed["run_id"] + ".json")
        self.assertEqual(json.loads(other.read_text()), failed)
        self.assertEqual(failed["status"], "INCOMPLETE")
        self.assertEqual(len(self.journals()), 2)
        self.assertEqual(json.loads(path.read_text()), result)

    def test_interrupted_run_is_preserved_and_not_resumed(self):
        import json
        def interrupt(command):
            raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            o.rehearse(self.root, runner=interrupt)
        path, = self.journals()
        previous = path.read_bytes()
        old = json.loads(previous)
        self.assertEqual(old["status"], "RUNNING")
        self.assertEqual(old["stages"][0]["status"], "RUNNING")
        calls = []
        new = o.rehearse(self.root, runner=calls.append)
        self.assertEqual(new["previous_interrupted_runs"], [old["run_id"]])
        self.assertEqual(calls, [command for _, command in o.STAGES])
        self.assertEqual(path.read_bytes(), previous)
        self.assertNotEqual(new["run_id"], old["run_id"])

    def test_corrupt_journal_blocks_start(self):
        path = self.root / "rehearsal-invalid.json"
        path.write_text("{")
        with self.assertRaises(ValueError):
            o.rehearse(self.root, runner=lambda _: self.fail("must not run"))
        self.assertEqual(path.read_text(), "{")

    def test_symlink_journal_blocks_start(self):
        target = self.root / "sentinel"
        target.write_text("unchanged")
        (self.root / "rehearsal-invalid.json").symlink_to(target)
        with self.assertRaises(OSError):
            o.rehearse(self.root, runner=lambda _: self.fail("must not run"))
        self.assertEqual(target.read_text(), "unchanged")

    def test_persistence_failure_prevents_stage_start(self):
        with patch.object(o, "persist", side_effect=OSError("synthetic disk failure")):
            with self.assertRaises(OSError):
                o.rehearse(self.root, runner=lambda _: self.fail("must not run"))
        self.assertEqual(self.journals(), [])

    def test_subprocess_does_not_inherit_credentials(self):
        with patch.dict(os.environ, {"PGPASSWORD": "synthetic", "SUPABASE_SERVICE_ROLE_KEY": "synthetic"}):
            with patch.object(o.subprocess, "run") as run:
                o.run_stage(o.STAGES[0][1])
        args, kwargs = run.call_args
        self.assertEqual(args[0][1], str(o.HERE / "export-postgres-backup.test.sh"))
        self.assertNotIn("PGPASSWORD", kwargs["env"])
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", kwargs["env"])
        self.assertTrue(kwargs["check"])
        self.assertEqual(kwargs["timeout"], 120)


if __name__ == "__main__":
    unittest.main()
