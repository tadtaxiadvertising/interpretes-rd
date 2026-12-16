#!/usr/bin/env python3
"""Run the existing synthetic backup checks in order; no live backup mode."""
import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import stat
import signal
import time
import subprocess
import sys
import tempfile
import uuid
from datetime import datetime, timezone

HERE = Path(__file__).resolve().parent
STAGES = (
    ("postgres_export_contract", ("bash", "export-postgres-backup.test.sh")),
    ("storage_export_contract", (sys.executable, "export-storage-backup.test.py")),
    ("storage_inventory_verification", (sys.executable, "verify-storage-backup.test.py")),
    ("encrypted_package", ("bash", "package-encrypted-backup.test.sh")),
    ("synthetic_roundtrip", (sys.executable, "backup-roundtrip.test.py")),
    ("external_copy_contract", (sys.executable, "copy-encrypted-backup.test.py")),
    ("retention_review", (sys.executable, "plan-backup-retention.test.py")),
    ("catalog_reconciliation", (sys.executable, "review-backup-catalog.test.py")),
)
LOCK = ".synthetic-backup-rehearsal.lock"
MAX_JOURNAL = 64 * 1024


def require(condition):
    if not condition:
        raise ValueError("invalid rehearsal context")


@contextmanager
def exclusive_lock(directory):
    directory = Path(directory)
    info = directory.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and not info.st_mode & 0o077)
    fd = os.open(directory / LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077 and info.st_nlink == 1)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)
    # Keep the lock inode: unlinking it could create two independent locks.


def run_group(argv, env, timeout=120):
    # Linux: observe termination without reaping the leader. Its PID stays
    # reserved until group cleanup has finished, avoiding a reused PGID.
    process = subprocess.Popen(argv, cwd=HERE, env=env, start_new_session=True,
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL)
    owns_group = True
    deadline = time.monotonic() + timeout
    try:
        while True:
            try:
                event = os.waitid(os.P_PID, process.pid,
                                  os.WEXITED | os.WNOHANG | os.WNOWAIT)
            except ChildProcessError:
                # An unexpected external reaper invalidates PID ownership.
                owns_group = False
                raise
            if event is not None:
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(argv, timeout)
            time.sleep(min(0.05, remaining))
    finally:
        if owns_group:
            # The suite is disposable. On every exit, terminate any remaining
            # members of this newly-created group, before reaping its leader.
            # Detached sessions, SIGKILL of the controller and uninterruptible
            # kernel waits are outside this mechanism's guarantees.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait(timeout=5)
    if process.returncode:
        raise subprocess.CalledProcessError(process.returncode, argv)


def run_stage(command):
    # Fixed checked-in synthetic scripts only. Do not pass inherited credentials.
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"),
           "HOME": os.environ.get("HOME", "/tmp"),
           "LANG": "C.UTF-8", "PYTHONDONTWRITEBYTECODE": "1"}
    run_group([command[0], str(HERE / command[1])], env, timeout=120)


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def persist(directory, filename, report):
    # Publish a complete JSON document atomically in the private run directory.
    data = (json.dumps(report, indent=2) + "\n").encode("utf-8")
    require(len(data) <= MAX_JOURNAL)
    fd, temporary = tempfile.mkstemp(prefix=".journal-", dir=directory)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, directory / filename)
        parent = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        if os.path.lexists(temporary):
            os.unlink(temporary)


def inspect_previous(directory):
    # Caller holds the same exclusive lock. No auto-resume, rewrite or deletion.
    interrupted = []
    for path in sorted(directory.glob("rehearsal-*.json")):
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                    and not info.st_mode & 0o077 and info.st_nlink == 1
                    and info.st_size <= MAX_JOURNAL)
            data = stream.read(MAX_JOURNAL + 1)
        require(len(data) <= MAX_JOURNAL)
        report = json.loads(data)
        require(isinstance(report, dict) and report.get("mode") == "SYNTHETIC_ONLY"
                and path.name == "rehearsal-" + str(report.get("run_id")) + ".json"
                and report.get("status") in ("RUNNING", "INCOMPLETE", "REHEARSAL_PASSED")
                and all(report.get(key) is False for key in (
                    "production_backup_created", "restore_verified",
                    "deletion_authorized", "deployment_authorized")))
        if report["status"] == "RUNNING":
            interrupted.append(report["run_id"])
    return interrupted


def rehearse(lock_dir, runner=run_stage):
    stages = [{"name": name, "status": "NOT_RUN"} for name, _ in STAGES]
    result = {"mode": "SYNTHETIC_ONLY", "status": "INCOMPLETE", "stages": stages,
              "production_backup_created": False, "restore_verified": False,
              "deletion_authorized": False, "deployment_authorized": False}
    with exclusive_lock(lock_dir):
        directory = Path(lock_dir).resolve(strict=True)
        # A new attempt always starts from stage one; preserve old evidence.
        result["previous_interrupted_runs"] = inspect_previous(directory)
        result["run_id"] = uuid.uuid4().hex
        result["started_at"] = utc_now()
        result["status"] = "RUNNING"
        filename = "rehearsal-" + result["run_id"] + ".json"
        require(not os.path.lexists(directory / filename))
        persist(directory, filename, result)
        for stage, (_, command) in zip(stages, STAGES):
            stage["status"] = "RUNNING"
            persist(directory, filename, result)
            try:
                runner(command)
            except Exception:
                stage["status"] = "FAILED"
                result["status"] = "INCOMPLETE"
                result["finished_at"] = utc_now()
                persist(directory, filename, result)
                return result
            stage["status"] = "PASSED"
            persist(directory, filename, result)
        result["status"] = "REHEARSAL_PASSED"
        result["finished_at"] = utc_now()
        persist(directory, filename, result)
    return result


def interrupted_by_signal(signum, frame):
    raise KeyboardInterrupt()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lock-dir", required=True)
    parser.add_argument("--confirm", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    previous_handler = signal.signal(signal.SIGTERM, interrupted_by_signal)
    try:
        require(args.confirm == "CONFIRMAR_ENSAYO_SINTETICO")
        report = rehearse(args.lock_dir)
        print(json.dumps(report, indent=2))
    except KeyboardInterrupt:
        parser.exit(130, "Synthetic rehearsal interrupted; inspect the private journal.\n")
    except Exception:
        parser.exit(1, "Synthetic rehearsal blocked; no production operation attempted.\n")
    finally:
        signal.signal(signal.SIGTERM, previous_handler)
    if report["status"] != "REHEARSAL_PASSED":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
