#!/usr/bin/env python3
"""Real offline crypto/copy roundtrip of a reviewed stage, synthetic inputs only."""
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

# Loading the guard from the disposable Git checkout must not dirty it.
sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
PROJECT = "a" * 20
SCRIPTS = (
    "run-reviewed-offline-backup-stage.py", "review-backup-stage-arguments.py",
    "review-backup-plan.py", "review-backup-capacity.py",
    "review-first-backup-readiness.py", "package-encrypted-backup.sh",
    "copy-encrypted-backup.py",
)


class ReviewedOfflineRoundtrip(unittest.TestCase):
    def test_real_crypto_copy_and_recovery(self):
        old_umask = os.umask(0o077)
        try:
            with tempfile.TemporaryDirectory(prefix="ird-") as tmp, \
                 tempfile.TemporaryDirectory(prefix="ird-copy-", dir="/dev/shm") as second:
                root, external = Path(tmp).resolve(), Path(second).resolve()
                self.assertNotEqual(root.stat().st_dev, external.stat().st_dev,
                                    "Synthetic rehearsal requires separate filesystem devices")
                checkout = root / "checkout"
                scripts = checkout / "scripts" / "ops"
                scripts.mkdir(parents=True, mode=0o700)
                for name in SCRIPTS:
                    shutil.copyfile(HERE / name, scripts / name)
                home = root / "home"
                home.mkdir(mode=0o700)
                env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "LANG": "C.UTF-8",
                       "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
                       "GIT_OPTIONAL_LOCKS": "0"}

                def run(command, input_data=None, cwd=checkout):
                    return subprocess.run(command, input=input_data, cwd=cwd, env=env,
                                          check=True, stdout=subprocess.PIPE,
                                          stderr=subprocess.PIPE, timeout=90).stdout

                git = ["/usr/bin/git"]
                run(git + ["init", "-q"])
                run(git + ["add", "--", "scripts"])
                run(git + ["-c", "user.name=Synthetic Rehearsal",
                           "-c", "user.email=test@example.invalid", "commit", "-q",
                           "--no-gpg-sign", "-m", "Synthetic fixture checkout"])
                source_sha = run(git + ["rev-parse", "HEAD"]).decode().strip()
                spec = importlib.util.spec_from_file_location(
                    "guard", scripts / "run-reviewed-offline-backup-stage.py")
                guard = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(guard)
                workspace, package, keys, public = (
                    root / name for name in ("workspace", "package", "keys", "public"))
                for directory in (workspace, package, keys, public):
                    directory.mkdir(mode=0o700)
                payloads = {"database.dump": b"synthetic fixture, not a PostgreSQL dump",
                            "storage.tar": b"synthetic fixture, not a Storage export"}
                for name, data in payloads.items():
                    (workspace / name).write_bytes(data)
                now = datetime.now(timezone.utc).replace(microsecond=0)
                stamp = lambda dt: dt.strftime("%Y-%m-%dT%H:%M:%S+00:00")
                doc = {"schema": 1, "project": PROJECT, "source_sha": source_sha,
                       "created_at": stamp(now - timedelta(seconds=1)),
                       "expires_at": stamp(now + timedelta(hours=1)),
                       "directories": {"workspace": str(workspace), "package": str(package),
                                       "external": str(external)},
                       "budgets": {"database_bytes": 65536, "storage_bytes": 65536,
                                   "object_bytes": 4096, "package_bytes": 1048576,
                                   "reserve_bytes": 256*1024**2},
                       "storage_timeout_seconds": 60}
                evidence = {"schema": 1, "project": PROJECT, "source_sha": source_sha,
                            "checks": {name: {"state": "confirmed", "checked_at": stamp(now),
                                              "evidence_ref": "EV-SYNTHETIC-ONLY"}
                                       for name in guard.stage_review.plan.readiness.CHECKS}}

                def capacity(**kwargs):
                    # Only availability of unused PostgreSQL clients is simulated.
                    # Actual directory permissions, filesystem IDs, free bytes,
                    # free inodes and all offline tool checks remain real.
                    def locate(name):
                        if name in ("pg_dump", "pg_restore"):
                            return "/synthetic/unused-client"
                        return shutil.which(name, path=env["PATH"])
                    return guard.stage_review.plan.capacity.review(**kwargs, locate=locate)

                def review_plan(doc, project, sha, at):
                    return guard.stage_review.plan.review(
                        doc, project, sha, at, check_capacity=capacity)

                report = review_plan(doc, PROJECT, source_sha, now)
                self.assertEqual(report["status"], "CAPACITY_ESTIMATE_SUFFICIENT",
                                 "Synthetic station must meet real capacity checks")
                plan_sha = report["plan_sha256"]

                def verify(*args):
                    return guard.stage_review.verify(*args, review_plan=review_plan)

                # The production CLI rejects CI. Exercise its internal stage
                # boundary directly with real subprocesses, no live input and
                # an explicit synthetic station environment.
                def child(command, **kwargs):
                    return subprocess.run(command, **kwargs, timeout=90,
                                          stdout=subprocess.PIPE, stderr=subprocess.PIPE)

                def stage(name, argv, digest=plan_sha):
                    guard.run_stage(doc, PROJECT, source_sha, digest, name, argv,
                                    guard.CONFIRM, evidence, env=env, verify=verify, run=child)

                def gpg(directory):
                    return ["/usr/bin/gpg", "--no-options", "--homedir", str(directory),
                            "--batch", "--no-tty", "--no-auto-key-locate",
                            "--auto-key-locate", "local", "--no-auto-key-retrieve"]

                try:
                    run(gpg(keys) + ["--passphrase", "", "--quick-gen-key",
                                     "Synthetic Review <test@example.invalid>", "rsa2048", "encr", "1d"])
                    fingerprint = next(line.split(":")[9] for line in
                                       run(gpg(keys) + ["--with-colons", "--list-keys"]).decode().splitlines()
                                       if line.startswith("fpr:"))
                    run(gpg(public) + ["--import"], run(gpg(keys) + ["--export", fingerprint]))
                    argv = ["bash", "scripts/ops/package-encrypted-backup.sh",
                            str(workspace), str(package), str(public), fingerprint, "1048576"]
                    with self.assertRaises(ValueError):
                        stage("package", argv, "0"*64)
                    self.assertEqual(list(package.iterdir()), [])
                    changed = argv[:-1] + ["1048575"]
                    with self.assertRaises(ValueError):
                        stage("package", changed)
                    self.assertEqual(list(package.iterdir()), [])
                    # Prove a real dirty checkout blocks the actual execution.
                    dirty = checkout / "untracked.txt"
                    dirty.write_text("synthetic")
                    with self.assertRaises(ValueError):
                        stage("package", argv)
                    dirty.unlink()
                    self.assertEqual(list(package.iterdir()), [])
                    stage("package", argv)
                    bundles = list(package.iterdir())
                    self.assertEqual(len(bundles), 1)
                    bundle = bundles[0]
                    encrypted = bundle / "backup.tar.gpg"
                    self.assertLessEqual(encrypted.stat().st_size, 1048576)
                    digest = hashlib.sha256(encrypted.read_bytes()).hexdigest()
                    self.assertEqual((bundle / "COMPLETE").read_bytes(), b"encrypted-backup-v1\n")
                    copy = ["python3", "scripts/ops/copy-encrypted-backup.py",
                            "--source", str(bundle), "--dest", str(external),
                            "--expected-sha256", digest, "--max-bytes", "1048576",
                            "--confirm", "CONFIRMAR_COPIA_CIFRADA_EXTERNA"]
                    stage("external_copy", copy)
                    target = external / ("backup-" + digest)
                    self.assertEqual({p.name for p in target.iterdir()},
                                     {"backup.tar.gpg", "SHA256SUMS", "COMPLETE"})
                    for name in ("backup.tar.gpg", "SHA256SUMS", "COMPLETE"):
                        self.assertEqual((target / name).read_bytes(), (bundle / name).read_bytes())
                    # The exporter holds only public material. Recover from
                    # the copied ciphertext with the separate synthetic keyring.
                    failed = subprocess.run(gpg(public) + ["--decrypt", str(target / "backup.tar.gpg")],
                                            env=env, stdout=subprocess.PIPE,
                                            stderr=subprocess.PIPE, timeout=60)
                    self.assertNotEqual(failed.returncode, 0)
                    plaintext = run(gpg(keys) + ["--decrypt", str(target / "backup.tar.gpg")])
                    with tarfile.open(fileobj=io.BytesIO(plaintext), mode="r:") as archive:
                        self.assertEqual(archive.getnames(), list(payloads))
                        for name, data in payloads.items():
                            self.assertEqual(archive.extractfile(name).read(), data)
                    with self.assertRaises(ValueError):
                        stage("external_copy", copy)
                    self.assertEqual(len(list(external.iterdir())), 1)
                    self.assertEqual(hashlib.sha256((target / "backup.tar.gpg").read_bytes()).hexdigest(),
                                     digest)
                finally:
                    for directory in (keys, public):
                        subprocess.run(["/usr/bin/gpgconf", "--homedir", str(directory), "--kill", "gpg-agent"],
                                       env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                       timeout=20, check=False)
        finally:
            os.umask(old_umask)


if __name__ == "__main__":
    unittest.main()
