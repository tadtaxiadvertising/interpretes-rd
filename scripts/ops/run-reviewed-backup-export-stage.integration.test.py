#!/usr/bin/env python3
"""Integrated reviewed export boundary with synthetic client/transport only."""
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
PROJECT = "a"*20
PAYLOAD = b"synthetic storage bytes"
DUMP = b"synthetic dump, not a PostgreSQL archive\n"
SCRIPTS = (
    "run-reviewed-backup-export-stage.py", "run-reviewed-offline-backup-stage.py",
    "review-backup-export-inputs.py", "review-backup-stage-arguments.py",
    "review-backup-plan.py", "review-backup-capacity.py",
    "review-first-backup-readiness.py", "export-postgres-backup.sh",
    "export-storage-backup.py", "verify-storage-backup.py",
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ReviewedExportIntegration(unittest.TestCase):
    def test_reviewed_exports_without_network(self):
        old = os.umask(0o077)
        try:
            with tempfile.TemporaryDirectory(prefix="ird-export-") as tmp, \
                 tempfile.TemporaryDirectory(prefix="ird-export-copy-", dir="/dev/shm") as second:
                root, external = Path(tmp).resolve(), Path(second).resolve()
                self.assertNotEqual(root.stat().st_dev, external.stat().st_dev)
                checkout = root / "checkout"
                scripts = checkout / "scripts" / "ops"
                scripts.mkdir(parents=True, mode=0o700)
                for name in SCRIPTS:
                    shutil.copyfile(HERE / name, scripts / name)
                home, workspace, package, clients = (
                    root / name for name in ("home", "workspace", "package", "clients"))
                for directory in (home, workspace, package, clients):
                    directory.mkdir(mode=0o700)
                env = {"PATH": str(clients) + ":/usr/bin:/bin", "HOME": str(home),
                       "LANG": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1",
                       "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_OPTIONAL_LOCKS": "0"}

                def git(*args):
                    return subprocess.check_output(["/usr/bin/git", *args], cwd=checkout,
                                                   env=env, stderr=subprocess.DEVNULL, timeout=30)
                git("init", "-q")
                git("add", "--", "scripts")
                git("-c", "user.name=Synthetic", "-c", "user.email=test@example.invalid",
                    "commit", "-q", "--no-gpg-sign", "-m", "Synthetic export fixture")
                source_sha = git("rev-parse", "HEAD").decode().strip()
                runner = load("runner", scripts / "run-reviewed-backup-export-stage.py")
                verifier = load("verifier", scripts / "verify-storage-backup.py")

                def private(name, data):
                    path = root / name
                    path.write_bytes(data)
                    path.chmod(0o600)
                    return path

                ca = private("ca.pem", b"synthetic CA, not a certificate")
                service = private("service.conf", (
                    "[backup]\nhost=db." + PROJECT + ".supabase.co\nport=5432\n"
                    "dbname=postgres\nuser=backup_reader\nsslmode=verify-full\n"
                    "sslrootcert=" + str(ca) + "\n").encode())
                password = private("pass", b"synthetic only\n")
                key = private("key", b"sb_publishable_synthetic")
                claims = base64.urlsafe_b64encode(b'{"role":"authenticated"}').rstrip(b"=")
                token = private("token", b"synthetic." + claims + b".synthetic")
                obj = {"bucket": "synthetic", "name": "fixture.bin",
                       "size": len(PAYLOAD), "sha256": sha(PAYLOAD)}
                inventory_data = json.dumps({"project": PROJECT, "objects": [obj]}).encode()
                before = private("before.json", inventory_data)
                after = private("after.json", inventory_data)
                # Never use installed database clients. The shell exporter still
                # executes its real prlimit, timeout, private checks and publication.
                dump_client = clients / "pg_dump"
                dump_client.write_text("""#!/bin/bash
set -euo pipefail
[[ -f $PGSERVICEFILE && -f $PGPASSFILE ]]
[[ -z ${PGHOST+x}${PGPASSWORD+x}${PGOPTIONS+x} ]]
[[ " $* " == *'sslmode=verify-full gssencmode=disable connect_timeout=10 options='* ]]
[[ " $* " == *'default_transaction_read_only=on'* && " $* " == *'--no-password'* ]]
for arg; do case "$arg" in --file=*) out=${arg#--file=};; esac; done
printf 'synthetic dump, not a PostgreSQL archive\\n' > "$out"
""".replace("\\$", "$"))
                restore_client = clients / "pg_restore"
                restore_client.write_text("""#!/bin/bash
set -euo pipefail
[[ $# == 2 && -s $2 && ( $1 == --list || $1 == --file=/dev/null ) ]]
[[ -z ${PGSERVICEFILE+x}${PGPASSFILE+x} ]]
""".replace("\\$", "$"))
                for client in (dump_client, restore_client):
                    client.chmod(0o700)

                now = datetime.now(timezone.utc).replace(microsecond=0)
                stamp = lambda t: t.strftime("%Y-%m-%dT%H:%M:%S+00:00")
                doc = {"schema": 1, "project": PROJECT, "source_sha": source_sha,
                       "created_at": stamp(now-timedelta(seconds=1)),
                       "expires_at": stamp(now+timedelta(hours=1)),
                       "directories": {"workspace": str(workspace), "package": str(package),
                                       "external": str(external)},
                       "budgets": {"database_bytes": 65536, "storage_bytes": 10240,
                                   "object_bytes": 1024, "package_bytes": 1048576,
                                   "reserve_bytes": 256*1024**2},
                       "storage_timeout_seconds": 60}
                evidence = {"schema": 1, "project": PROJECT, "source_sha": source_sha,
                            "checks": {name: {"state": "confirmed", "checked_at": stamp(now),
                                              "evidence_ref": "EV-SYNTHETIC-ONLY"}
                                       for name in runner.inputs.stage.plan.readiness.CHECKS}}

                def capacity(**kwargs):
                    return runner.inputs.stage.plan.capacity.review(
                        **kwargs, locate=lambda name: shutil.which(name, path=env["PATH"]))

                def plan_review(*args):
                    return runner.inputs.stage.plan.review(*args, check_capacity=capacity)

                def compare(*args):
                    return runner.inputs.stage.verify(*args, review_plan=plan_review)

                def verify(*args):
                    return runner.inputs.verify(*args, compare=compare)

                plan = plan_review(doc, PROJECT, source_sha, now)
                self.assertEqual(plan["status"], "CAPACITY_ESTIMATE_SUFFICIENT")
                plan_sha = plan["plan_sha256"]
                calls, requests = [], []

                def child(command, **kwargs):
                    calls.append(command)
                    self.assertEqual(kwargs["cwd"], checkout)
                    self.assertEqual(kwargs["env"], env)
                    if command[:2] == ["/bin/bash", str(scripts / "export-postgres-backup.sh")]:
                        self.assertEqual(shutil.which("pg_dump", path=env["PATH"]), str(dump_client))
                        self.assertEqual(shutil.which("pg_restore", path=env["PATH"]), str(restore_client))
                        return subprocess.run(command, **kwargs, timeout=60,
                                              stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                    # Execute original Storage main in-process with injected HTTP
                    # transport, never instantiate a real HTTPS connection.
                    self.assertEqual(command[:2], ["/usr/bin/python3", str(scripts / "export-storage-backup.py")])
                    exporter = load("synthetic_storage", scripts / "export-storage-backup.py")
                    original = exporter.download

                    class Response(io.BytesIO):
                        status = 200
                        def getheader(self, name, default=None):
                            return str(len(PAYLOAD)) if name == "Content-Length" else default

                    class Connection:
                        def __init__(self, host, timeout):
                            requests.append((host, timeout))
                        def request(self, method, path, headers):
                            requests.append((method, path))
                            if headers["Authorization"] != "Bearer " + token.read_text():
                                raise ValueError("synthetic authorization mismatch")
                        def getresponse(self):
                            return Response(PAYLOAD)
                        def close(self):
                            pass

                    def download(*args):
                        return original(*args, connect=Connection)

                    # export() captured download as a default at import time.
                    # Route the real export implementation through fake transport.
                    actual_export = exporter.export
                    exporter.export = lambda *a, **kw: actual_export(*a, **kw, fetch=download)
                    from unittest.mock import patch
                    with patch.object(sys, "argv", [command[1], *command[2:]]):
                        try:
                            exporter.main()
                        except SystemExit as exc:
                            return subprocess.CompletedProcess(command, exc.code)
                    return subprocess.CompletedProcess(command, 0)

                pg = ["bash", "scripts/ops/export-postgres-backup.sh", str(workspace),
                      str(service), str(password), "backup", "65536", "CONFIRMAR_EXPORTACION_LECTURA"]
                st = ["python3", "scripts/ops/export-storage-backup.py", "--dest", str(workspace),
                      "--project", PROJECT, "--inventory", str(before),
                      "--publishable-key-file", str(key), "--access-token-file", str(token),
                      "--max-archive-bytes", "10240", "--max-object-bytes", "1024",
                      "--timeout-seconds", "60", "--confirm", "CONFIRMAR_EXPORTACION_LECTURA"]

                def stage(name, argv, input_sha, ca_sha=None):
                    runner.run_stage(doc, PROJECT, source_sha, plan_sha, name, argv,
                                     input_sha, ca_sha, evidence, runner.CONFIRM, env=env,
                                     verify=verify, run=child)

                pg_sha, ca_sha = sha(service.read_bytes()), sha(ca.read_bytes())
                with self.assertRaises(ValueError):
                    stage("postgres", pg, "0"*64, ca_sha)
                with self.assertRaises(ValueError):
                    stage("postgres", pg, pg_sha, "0"*64)
                self.assertEqual(calls, [])
                self.assertEqual(list(workspace.iterdir()), [])
                stage("postgres", pg, pg_sha, ca_sha)
                self.assertEqual((workspace / "database.dump").read_bytes(), DUMP)
                self.assertEqual(len(calls), 1)
                original_inventory_sha = sha(inventory_data)
                before.write_bytes(inventory_data + b" ")
                with self.assertRaises(ValueError):
                    stage("storage", st, original_inventory_sha)
                self.assertEqual(len(calls), 1)
                self.assertEqual(requests, [])
                before.write_bytes(inventory_data)
                stage("storage", st, original_inventory_sha)
                self.assertEqual(len(calls), 2)
                self.assertEqual(requests, [(PROJECT+".supabase.co", 20),
                    ("GET", "/storage/v1/object/authenticated/synthetic/fixture.bin")])
                archive = workspace / "storage.tar"
                self.assertEqual(archive.stat().st_size, 10240)
                with tarfile.open(archive, "r:") as tar:
                    self.assertEqual(tar.extractfile("objects/00000000.bin").read(), PAYLOAD)
                checked = verifier.verify(archive, before, after, PROJECT)
                self.assertEqual(checked["independent_hashes"], 1)
                self.assertFalse(checked["restore_verified"])
                original = archive.read_bytes()
                with self.assertRaises(ValueError):
                    stage("storage", st, original_inventory_sha)
                self.assertEqual(archive.read_bytes(), original)
                self.assertEqual(len(requests), 2)
                self.assertEqual({p.name for p in workspace.iterdir()}, {"database.dump", "storage.tar"})
        finally:
            os.umask(old)


if __name__ == "__main__":
    unittest.main()
