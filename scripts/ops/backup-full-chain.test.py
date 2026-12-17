#!/usr/bin/env python3
"""Combine only CI-produced synthetic exports, copy and recover verified bytes."""
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
from unittest.mock import patch

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
PROJECT = "a"*20
LIMIT = 8*1024**2
DATABASE_LIMIT = 1048576  # matches isolated TLS export
STORAGE_LIMIT = 10240  # matches isolated HTTPS export
SCRIPTS = ("run-reviewed-offline-backup-stage.py", "review-backup-stage-arguments.py",
           "review-backup-plan.py", "review-backup-capacity.py",
           "review-first-backup-readiness.py", "package-encrypted-backup.sh",
           "copy-encrypted-backup.py", "run-reviewed-backup-export-stage.py",
           "review-backup-export-inputs.py", "export-storage-backup.py")


def require(condition):
    if not condition:
        raise ValueError("synthetic recovery check failed")


def private_dir(value):
    path = Path(value)
    require(path.is_absolute() and path.resolve(strict=True) == path)
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_mode & 0o777 == 0o700)
    return path


def read(path, limit=LIMIT):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_nlink == 1 and info.st_mode & 0o077 == 0
            and 0 < info.st_size <= limit)
    data = path.read_bytes()
    require(len(data) == info.st_size)
    return data


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    require(os.environ.get("CI") == "true" and os.environ.get("CI_SYNTHETIC_CHAIN") == "true"
            and os.geteuid() != 0 and len(sys.argv) == 4)
    os.umask(0o077)
    pg, storage, recovered = map(private_dir, sys.argv[1:])
    require(len({pg, storage, recovered}) == 3
            and pg.parent == storage.parent == recovered.parent
            and {p.name for p in pg.iterdir()} == {"database.dump"}
            and not list(storage.iterdir())
            and not list(recovered.iterdir()))
    expected = {"database.dump": read(pg/"database.dump")}
    require(expected["database.dump"].startswith(b"PGDMP")
            and len(expected["database.dump"]) <= DATABASE_LIMIT)
    spec = importlib.util.spec_from_file_location("https_fixture", HERE/"export-storage-backup.https.test.py")
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    fixture.assert_isolated()
    spec = importlib.util.spec_from_file_location("verifier", HERE/"verify-storage-backup.py")
    verifier = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verifier)
    with tempfile.TemporaryDirectory(prefix="chain-", dir=pg.parent) as tmp, \
         tempfile.TemporaryDirectory(prefix="chain-copy-", dir="/dev/shm") as second:
        root, external = Path(tmp), Path(second)
        require(root.stat().st_dev != external.stat().st_dev)
        workspace, package, keys, public, home = (
            root/name for name in ("workspace", "package", "keys", "public", "home"))
        for path in (workspace, package, keys, public, home):
            path.mkdir(mode=0o700)
        for name, data in expected.items():
            (workspace/name).write_bytes(data)
        env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "LANG": "C.UTF-8",
               "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
               "GIT_OPTIONAL_LOCKS": "0"}
        checkout = root/"checkout"
        scripts = checkout/"scripts"/"ops"
        scripts.mkdir(parents=True, mode=0o700)
        for name in SCRIPTS:
            shutil.copyfile(HERE/name, scripts/name)

        def git(*args):
            return subprocess.check_output(["/usr/bin/git", *args], cwd=checkout,
                                           env=env, stderr=subprocess.DEVNULL, timeout=30)

        git("init", "-q")
        git("add", "--", "scripts")
        git("-c", "user.name=Synthetic", "-c", "user.email=test@example.invalid",
            "commit", "-q", "--no-gpg-sign", "-m", "Synthetic full-chain fixture")
        source_sha = git("rev-parse", "HEAD").decode().strip()
        spec = importlib.util.spec_from_file_location(
            "guard", scripts/"run-reviewed-offline-backup-stage.py")
        guard = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(guard)
        now = datetime.now(timezone.utc).replace(microsecond=0)

        def stamp(dt):
            return dt.strftime("%Y-%m-%dT%H:%M:%S+00:00")

        doc = {"schema": 1, "project": PROJECT, "source_sha": source_sha,
               "created_at": stamp(now-timedelta(seconds=1)),
               "expires_at": stamp(now+timedelta(hours=1)),
               "directories": {"workspace": str(workspace), "package": str(package),
                               "external": str(external)},
               "budgets": {"database_bytes": DATABASE_LIMIT, "storage_bytes": STORAGE_LIMIT,
                           "object_bytes": 1024, "package_bytes": LIMIT,
                           "reserve_bytes": 256*1024**2},
               "storage_timeout_seconds": 10}
        evidence = {"schema": 1, "project": PROJECT, "source_sha": source_sha,
                    "checks": {name: {"state": "confirmed", "checked_at": stamp(now),
                                      "evidence_ref": "EV-SYNTHETIC-ONLY"}
                               for name in guard.stage_review.plan.readiness.CHECKS}}

        def capacity(**kwargs):
            # Only availability of unused local PostgreSQL clients is simulated.
            # Real permissions, devices, free bytes and inodes remain checked.
            def locate(name):
                if name in ("pg_dump", "pg_restore"):
                    return "/synthetic/unused-client"
                return shutil.which(name, path=env["PATH"])
            return guard.stage_review.plan.capacity.review(**kwargs, locate=locate)

        def review_plan(*args):
            return guard.stage_review.plan.review(*args, check_capacity=capacity)

        plan = review_plan(doc, PROJECT, source_sha, now)
        require(plan["status"] == "CAPACITY_ESTIMATE_SUFFICIENT")
        plan_sha = plan["plan_sha256"]

        def verify(*args):
            return guard.stage_review.verify(*args, review_plan=review_plan)

        calls = []

        def child(command, **kwargs):
            calls.append(command)
            return subprocess.run(command, **kwargs, timeout=90,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        def stage(name, argv, digest=plan_sha):
            guard.run_stage(doc, PROJECT, source_sha, digest, name, argv,
                            guard.CONFIRM, evidence, env=env, verify=verify, run=child)

        def reject(name, argv, digest=plan_sha):
            previous = len(calls)
            try:
                stage(name, argv, digest)
            except ValueError:
                require(len(calls) == previous)
            else:
                raise ValueError("unexpected stage acceptance")

        # Exercise the original Storage exporter over real HTTPS while the
        # fixture supplies its ephemeral CA and loopback resolution. The
        # online guard shares the exact same plan, SHA and evidence as offline.
        spec = importlib.util.spec_from_file_location(
            "online", scripts/"run-reviewed-backup-export-stage.py")
        online = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(online)
        spec = importlib.util.spec_from_file_location(
            "storage_exporter", scripts/"export-storage-backup.py")
        exporter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(exporter)
        storage_calls = []

        def compare(*args):
            return online.inputs.stage.verify(*args, review_plan=review_plan)

        def verify_export(*args):
            return online.inputs.verify(*args, compare=compare)

        def reviewed_export(argv):
            proposed = ["python3", "scripts/ops/export-storage-backup.py", *argv[1:]]
            inventory_sha = sha(Path(proposed[7]).read_bytes())

            def storage_child(command, **kwargs):
                require(command == ["/usr/bin/python3", str(scripts/"export-storage-backup.py"),
                                    *proposed[2:]])
                require(kwargs == {"cwd": checkout, "env": env, "check": False})
                storage_calls.append(command)
                # Only the test runner is injected; main(), TLS, HTTP, files
                # and digest checks are the original implementations.
                with patch.object(sys, "argv", command[1:]):
                    try:
                        exporter.main()
                    except SystemExit as exc:
                        return subprocess.CompletedProcess(command, exc.code)
                return subprocess.CompletedProcess(command, 0)

            def invoke(digest):
                online.run_stage(doc, PROJECT, source_sha, plan_sha, "storage", proposed,
                                 digest, None, evidence, online.CONFIRM, env=env,
                                 verify=verify_export, run=storage_child)

            try:
                invoke("0"*64)
            except ValueError:
                require(not storage_calls and not (workspace/"storage.tar").exists())
            else:
                raise ValueError("unexpected inventory digest acceptance")
            invoke(inventory_sha)
            require(len(storage_calls) == 1)

        fixture.HTTPSRehearsal().exercise_https(reviewed_export=reviewed_export,
                                              reviewed_dest=workspace, handoff_dir=storage)
        require(len(storage_calls) == 1)
        expected["storage.tar"] = read(workspace/"storage.tar")
        require(len(expected["storage.tar"]) == STORAGE_LIMIT
                and read(storage/"storage.tar") == expected["storage.tar"])
        report = verifier.verify(workspace/"storage.tar", storage/"before.json",
                                 storage/"after.json", PROJECT)
        require(report["independent_hashes"] == 1 and not report["restore_verified"])

        def run(command, input_data=None):
            return subprocess.run(command, input=input_data, env=env, check=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=90).stdout

        def gpg(path):
            return ["gpg", "--no-options", "--homedir", str(path), "--batch", "--no-tty",
                    "--no-auto-key-locate", "--auto-key-locate", "local", "--no-auto-key-retrieve"]

        try:
            run(gpg(keys)+["--passphrase", "", "--quick-gen-key",
                           "Synthetic Full Chain <test@example.invalid>", "rsa2048", "encr", "1d"])
            fingerprint = next(line.split(":")[9] for line in
                               run(gpg(keys)+["--with-colons", "--list-keys"]).decode().splitlines()
                               if line.startswith("fpr:"))
            require(re.fullmatch(r"[0-9A-F]{40}", fingerprint))
            run(gpg(public)+["--import"], run(gpg(keys)+["--export", fingerprint]))
            argv = ["bash", "scripts/ops/package-encrypted-backup.sh", str(workspace),
                    str(package), str(public), fingerprint, str(LIMIT)]
            reject("package", argv, "0"*64)
            reject("package", argv[:-1]+[str(LIMIT-1)])
            require(not list(package.iterdir()))
            stage("package", argv)
            bundles = list(package.iterdir())
            require(len(bundles) == 1)
            bundle = bundles[0]
            digest = sha(read(bundle/"backup.tar.gpg"))
            copy = ["python3", "scripts/ops/copy-encrypted-backup.py", "--source", str(bundle),
                    "--dest", str(external), "--expected-sha256", digest, "--max-bytes", str(LIMIT),
                    "--confirm", "CONFIRMAR_COPIA_CIFRADA_EXTERNA"]
            changed = copy.copy()
            changed[9] = str(LIMIT-1)
            reject("external_copy", changed)
            require(not list(external.iterdir()))
            stage("external_copy", copy)
            require(len(calls) == 2)
            target = external/("backup-"+digest)
            require({p.name for p in target.iterdir()} == {"backup.tar.gpg", "SHA256SUMS", "COMPLETE"})
            require(read(target/"COMPLETE") == b"encrypted-backup-v1\n"
                    and sha(read(target/"backup.tar.gpg")) == digest
                    and read(target/"SHA256SUMS") == (digest+"  backup.tar.gpg\n").encode())
            denied = subprocess.run(gpg(public)+["--decrypt", str(target/"backup.tar.gpg")],
                                    env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    timeout=60)
            require(denied.returncode != 0)
            plaintext = run(gpg(keys)+["--decrypt", str(target/"backup.tar.gpg")])
            # Never extract arbitrary paths. Match exact regular members and
            # bytes before publishing the recovered synthetic fixtures.
            with tarfile.open(fileobj=io.BytesIO(plaintext), mode="r:") as archive:
                require(archive.getnames() == list(expected))
                for member in archive.getmembers():
                    require(member.isfile() and member.size == len(expected[member.name]))
                    data = archive.extractfile(member).read()
                    require(data == expected[member.name])
                    with (recovered/member.name).open("xb") as stream:
                        stream.write(data)
            checked = verifier.verify(recovered/"storage.tar", storage/"before.json",
                                      storage/"after.json", PROJECT)
            require(checked["independent_hashes"] == 1 and not checked["restore_verified"])
            require(read(recovered/"database.dump") == expected["database.dump"])
            print("PASS: real synthetic Storage HTTPS, encryption and copy used one reviewed "
                  "plan; PostgreSQL TLS dump recovered byte-for-byte and Storage inventory reverified.")
        finally:
            for path in (keys, public):
                subprocess.run(["gpgconf", "--homedir", str(path), "--kill", "gpg-agent"],
                               env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=20, check=False)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Synthetic full-chain recovery failed.")
