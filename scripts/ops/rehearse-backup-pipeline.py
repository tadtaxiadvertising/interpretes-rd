#!/usr/bin/env python3
"""Run the existing synthetic backup checks in order; no live backup mode."""
import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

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


def run_stage(command):
    # Fixed checked-in synthetic scripts only. Do not pass inherited credentials.
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"),
           "HOME": os.environ.get("HOME", "/tmp"),
           "LANG": "C.UTF-8", "PYTHONDONTWRITEBYTECODE": "1"}
    subprocess.run([command[0], str(HERE / command[1])], cwd=HERE, env=env,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=120, check=True)


def rehearse(lock_dir, runner=run_stage):
    stages = [{"name": name, "status": "NOT_RUN"} for name, _ in STAGES]
    result = {"mode": "SYNTHETIC_ONLY", "status": "INCOMPLETE", "stages": stages,
              "production_backup_created": False, "restore_verified": False,
              "deletion_authorized": False, "deployment_authorized": False}
    with exclusive_lock(lock_dir):
        for stage, (_, command) in zip(stages, STAGES):
            stage["status"] = "RUNNING"
            try:
                runner(command)
            except Exception:
                stage["status"] = "FAILED"
                return result
            stage["status"] = "PASSED"
        result["status"] = "REHEARSAL_PASSED"
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lock-dir", required=True)
    parser.add_argument("--confirm", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(args.confirm == "CONFIRMAR_ENSAYO_SINTETICO")
        report = rehearse(args.lock_dir)
        print(json.dumps(report, indent=2))
    except Exception:
        parser.exit(1, "Synthetic rehearsal blocked; no production operation attempted.\n")
    if report["status"] != "REHEARSAL_PASSED":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
