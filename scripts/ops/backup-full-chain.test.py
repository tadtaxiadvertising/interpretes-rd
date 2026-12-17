#!/usr/bin/env python3
"""Combine only CI-produced synthetic exports, copy and recover verified bytes."""
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import json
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
           "review-backup-export-inputs.py", "export-storage-backup.py",
           "export-postgres-backup.sh")
IMAGE = "public.ecr.aws/docker/library/postgres@sha256:a58e0deb74f7f4e9241cabc21dc18b9ba9d1e6d311fe099edbfd52fc8692c811"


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


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def context(workspace, external, preparing):
    root = workspace.parent
    package, keys, public, home, checkout, inputs_dir = (
        root/name for name in ("package", "keys", "public", "home", "checkout", "pg-inputs"))
    scripts = checkout/"scripts"/"ops"
    env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "LANG": "C.UTF-8",
           "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
           "GIT_OPTIONAL_LOCKS": "0"}

    def git(*args):
        return subprocess.check_output(["/usr/bin/git", *args], cwd=checkout,
                                       env=env, stderr=subprocess.DEVNULL, timeout=30)

    if preparing:
        for directory in (package, keys, public, home, checkout, inputs_dir):
            directory.mkdir(mode=0o700)
        scripts.mkdir(parents=True, mode=0o700)
        for name in SCRIPTS:
            shutil.copyfile(HERE/name, scripts/name)
        git("init", "-q")
        git("add", "--", "scripts")
        git("-c", "user.name=Synthetic", "-c", "user.email=test@example.invalid",
            "commit", "-q", "--no-gpg-sign", "-m", "Synthetic full-chain fixture")
    else:
        for directory in (package, keys, public, home, checkout, inputs_dir):
            private_dir(str(directory))
    source_sha = git("rev-parse", "HEAD").decode().strip()
    guard = load("guard", scripts/"run-reviewed-offline-backup-stage.py")
    online = load("online", scripts/"run-reviewed-backup-export-stage.py")
    now = datetime.now(timezone.utc).replace(microsecond=0)

    def capacity(**kwargs):
        # PG clients execute inside the pinned network-none container, not
        # on the runner. All filesystem and other tool checks are real.
        def locate(name):
            if name in ("pg_dump", "pg_restore"):
                return "/synthetic/container-client"
            return shutil.which(name, path=env["PATH"])
        return guard.stage_review.plan.capacity.review(**kwargs, locate=locate)

    def review_plan(*args):
        return guard.stage_review.plan.review(*args, check_capacity=capacity)

    def stamp(dt):
        return dt.strftime("%Y-%m-%dT%H:%M:%S+00:00")

    reader = guard.stage_review.plan.readiness.read_private
    if preparing:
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
        plan = review_plan(doc, PROJECT, source_sha, now)
        require(plan["status"] == "CAPACITY_ESTIMATE_SUFFICIENT")
        plan_sha = plan["plan_sha256"]
        for filename, value in (("plan.json", doc), ("evidence.json", evidence)):
            with (root/filename).open("x") as stream:
                json.dump(value, stream)
        with (root/"plan.sha256").open("x") as stream:
            stream.write(plan_sha)
    else:
        doc = reader(str(root/"plan.json"))
        evidence = reader(str(root/"evidence.json"))
        plan_sha = read(root/"plan.sha256", 64).decode("ascii")
        plan = review_plan(doc, PROJECT, source_sha, now)
        require(plan["status"] == "CAPACITY_ESTIMATE_SUFFICIENT"
                and plan["plan_sha256"] == plan_sha
                and doc["directories"] == {"workspace": str(workspace), "package": str(package),
                                           "external": str(external)})
    guard.check_checkout(source_sha, env)

    def verify(*args):
        return guard.stage_review.verify(*args, review_plan=review_plan)

    def compare(*args):
        return online.inputs.stage.verify(*args, review_plan=review_plan)

    def verify_export(*args):
        return online.inputs.verify(*args, compare=compare)

    return (package, keys, public, home, checkout, scripts, inputs_dir, env,
            source_sha, guard, online, doc, evidence, plan_sha, verify, verify_export)


def prepare_postgres(workspace, external):
    (package, keys, public, home, checkout, scripts, inputs_dir, env,
     source_sha, guard, online, doc, evidence, plan_sha, verify, verify_export) = context(
        workspace, external, True)
    ca, ca_key = inputs_dir/"ca.pem", inputs_dir/"ca.key"
    subprocess.run(["/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048",
                    "-nodes", "-sha256", "-days", "1", "-subj", "/CN=Synthetic Chain CA",
                    "-addext", "basicConstraints=critical,CA:TRUE",
                    "-addext", "keyUsage=critical,keyCertSign,cRLSign",
                    "-keyout", str(ca_key), "-out", str(ca)], env=env, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
    ca.chmod(0o600)
    ca_key.chmod(0o600)
    service, password = inputs_dir/"service", inputs_dir/"pass"
    service.write_text("[backup]\nhost=db."+PROJECT+".supabase.co\nport=5432\n"
                       "dbname=postgres\nuser=ci_backup_reader\nsslmode=verify-full\n"
                       "sslrootcert="+str(ca)+"\n")
    password.write_text("*:5432:postgres:ci_backup_reader:synthetic-tls-only\n")
    argv = ["bash", "scripts/ops/export-postgres-backup.sh", str(workspace),
            str(service), str(password), "backup", str(DATABASE_LIMIT),
            "CONFIRMAR_EXPORTACION_LECTURA"]
    calls = []
    expected_command = ["/bin/bash", str(scripts/argv[1].split("/")[-1]), *argv[2:]]

    def child(command, **kwargs):
        require(command == expected_command
                and kwargs == {"cwd": checkout, "env": env, "check": False})
        calls.append(command)
        # The real reviewed command is forwarded unchanged into a disposable
        # container. Only its workspace is writable; input and script mounts
        # retain the exact absolute paths checked by the host guard.
        docker = ["docker", "run", "--rm", "--pull=never", "--platform", "linux/amd64",
                  "--network", "none", "-i", "--entrypoint", "bash",
                  "--add-host", "db."+PROJECT+".supabase.co:127.0.0.1",
                  "--add-host", "wrong-host.example.invalid:127.0.0.1",
                  "-e", "CI=true", "-e", "CI_ISOLATED_EXPORT_TLS=true",
                  "-e", "CI_SYNTHETIC_REVIEWED_PG=true",
                  "-e", "HANDOFF_UID="+str(os.geteuid()), "-e", "HANDOFF_GID="+str(os.getegid()),
                  "--mount", "type=bind,source="+str(workspace)+",target="+str(workspace),
                  "--mount", "type=bind,source="+str(inputs_dir)+",target="+str(inputs_dir)+",readonly",
                  "--mount", "type=bind,source="+command[1]+",target="+command[1]+",readonly",
                  "--mount", "type=bind,source="+command[1]+",target=/export-postgres-backup.sh,readonly",
                  IMAGE, "-s", "--", *command]
        fixture = HERE.parent/"ci"/"verify-postgres-export-tls-isolated.sh"
        return subprocess.run(docker, input=fixture.read_bytes(), env=env,
                              cwd=checkout, timeout=120, check=False)

    def invoke(service_sha, ca_sha):
        online.run_stage(doc, PROJECT, source_sha, plan_sha, "postgres", argv,
                         service_sha, ca_sha, evidence, online.CONFIRM, env=env,
                         verify=verify_export, run=child)

    service_sha, ca_sha = sha(read(service)), sha(read(ca))
    for wrong_service, wrong_ca in (("0"*64, ca_sha), (service_sha, "0"*64)):
        try:
            invoke(wrong_service, wrong_ca)
        except ValueError:
            require(not calls and not list(workspace.iterdir()))
        else:
            raise ValueError("unexpected PostgreSQL input digest acceptance")
    invoke(service_sha, ca_sha)
    require(len(calls) == 1 and {p.name for p in workspace.iterdir()} == {"database.dump"})
    dump = read(workspace/"database.dump", DATABASE_LIMIT)
    require(dump.startswith(b"PGDMP"))
    with (workspace.parent/"postgres.sha256").open("x") as stream:
        stream.write(sha(dump))
    print("PASS: PostgreSQL TLS export used the shared reviewed plan before container invocation.")


def main():
    require(os.environ.get("CI") == "true" and os.environ.get("CI_SYNTHETIC_CHAIN") == "true"
            and os.geteuid() != 0 and len(sys.argv) == 6
            and sys.argv[1] in ("prepare-postgres", "recover"))
    os.umask(0o077)
    pg, storage, recovered, external = map(private_dir, sys.argv[2:])
    require(len({pg, storage, recovered, external}) == 4
            and pg.parent == storage.parent == recovered.parent
            and external.parent == Path("/dev/shm")
            and pg.stat().st_dev != external.stat().st_dev
            and not list(storage.iterdir()) and not list(recovered.iterdir())
            and not list(external.iterdir()))
    if sys.argv[1] == "prepare-postgres":
        require(not list(pg.iterdir()))
        prepare_postgres(pg, external)
        return
    require({p.name for p in pg.iterdir()} == {"database.dump"})
    expected = {"database.dump": read(pg/"database.dump", DATABASE_LIMIT)}
    require(expected["database.dump"].startswith(b"PGDMP")
            and sha(expected["database.dump"]) == read(pg.parent/"postgres.sha256", 64).decode("ascii"))
    fixture = load("https_fixture", HERE/"export-storage-backup.https.test.py")
    fixture.assert_isolated()
    verifier = load("verifier", HERE/"verify-storage-backup.py")
    workspace = pg
    (package, keys, public, home, checkout, scripts, inputs_dir, env,
     source_sha, guard, online, doc, evidence, plan_sha, verify, verify_export) = context(
        workspace, external, False)
    require(not list(package.iterdir()) and not list(keys.iterdir()) and not list(public.iterdir()))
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
    exporter = load("storage_exporter", scripts/"export-storage-backup.py")
    storage_calls = []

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
        print("PASS: all four real synthetic stages used one reviewed plan; "
              "PostgreSQL dump and Storage archive recovered byte-for-byte.")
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
