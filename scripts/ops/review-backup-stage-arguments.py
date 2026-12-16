#!/usr/bin/env python3
"""Compare a proposed backup invocation with a private reviewed plan; never run it."""
import argparse
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import re
import stat

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("plan", HERE / "review-backup-plan.py")
plan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plan)
STAGES = ("postgres", "storage", "package", "external_copy")


def require(condition):
    if not condition:
        raise ValueError("proposed backup invocation invalid")


def private_path(value, directory=False):
    require(isinstance(value, str) and 0 < len(value) <= 4096
            and not any(ord(ch) < 32 or ord(ch) == 127 for ch in value))
    path = Path(value)
    require(path.is_absolute() and str(path.resolve(strict=True)) == value)
    info = path.lstat()
    require(info.st_uid == os.geteuid() and not info.st_mode & 0o077)
    if directory:
        require(stat.S_ISDIR(info.st_mode))
    else:
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size > 0)
    return path


def verify(doc, project, source_sha, expected_plan_sha, stage, argv, now,
           review_plan=plan.review):
    require(stage in STAGES and isinstance(argv, list) and len(argv) <= 32
            and all(isinstance(arg, str) and 0 < len(arg) <= 4096
                    and not any(ord(ch) < 32 or ord(ch) == 127 for ch in arg)
                    for arg in argv))
    require(isinstance(expected_plan_sha, str)
            and re.fullmatch(r"[a-f0-9]{64}", expected_plan_sha))
    report = review_plan(doc, project, source_sha, now)
    require(report["plan_sha256"] == expected_plan_sha)
    result = {
        "mode": "REVIEW_ONLY", "status": "BLOCKED", "stage": stage,
        "plan_sha256": expected_plan_sha, "plan_expires_at": report["plan_expires_at"],
        "proposed_arguments_match": False, "execution_arguments_verified": False,
        "credential_scope_verified": False, "capacity_reserved": False,
        "production_backup_created": False, "production_backup_authorized": False,
        "restore_verified": False, "deletion_authorized": False,
        "deployment_authorized": False,
    }
    if report["status"] != "CAPACITY_ESTIMATE_SUFFICIENT":
        return result
    dirs = doc["directories"]
    budgets = report["stage_budget_arguments"]
    workspace, package, external = (dirs[key] for key in ("workspace", "package", "external"))
    if stage == "postgres":
        require(len(argv) == 8 and argv[:3] == [
            "bash", "scripts/ops/export-postgres-backup.sh", workspace])
        private_path(argv[3])
        private_path(argv[4])
        require(re.fullmatch(r"[A-Za-z0-9_-]{1,64}", argv[5])
                and argv[6:] == budgets["postgres"] + ["CONFIRMAR_EXPORTACION_LECTURA"])
    elif stage == "storage":
        require(len(argv) == 20 and argv[:6] == [
            "python3", "scripts/ops/export-storage-backup.py", "--dest", workspace,
            "--project", project])
        require(argv[6] == "--inventory" and argv[8] == "--publishable-key-file"
                and argv[10] == "--access-token-file")
        for i in (7, 9, 11):
            private_path(argv[i])
        require(argv[12:] == budgets["storage"] + ["--confirm", "CONFIRMAR_EXPORTACION_LECTURA"])
    elif stage == "package":
        require(len(argv) == 7 and argv[:4] == [
            "bash", "scripts/ops/package-encrypted-backup.sh", workspace, package])
        home = private_path(argv[4], directory=True)
        require(all(home != Path(d) and home not in Path(d).parents
                    and Path(d) not in home.parents for d in dirs.values()))
        require(re.fullmatch(r"[0-9A-F]{40}", argv[5])
                and argv[6:] == budgets["package"])
    else:
        require(len(argv) == 12 and argv[:3] == [
            "python3", "scripts/ops/copy-encrypted-backup.py", "--source"])
        bundle = private_path(argv[3], directory=True)
        require(bundle.parent == Path(package)
                and re.fullmatch(r"backup-[A-Za-z0-9]{12}", bundle.name))
        require(argv[4:7] == ["--dest", external, "--expected-sha256"]
                and re.fullmatch(r"[a-f0-9]{64}", argv[7])
                and argv[8:] == budgets["external_copy"] + ["--confirm", "CONFIRMAR_COPIA_CIFRADA_EXTERNA"])
    result["status"] = "PROPOSED_ARGUMENTS_MATCH"
    result["proposed_arguments_match"] = True
    # Do not echo argv, paths, credential file names, fingerprints or digests
    # of source backups. A successful comparison is not an execution receipt.
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("plan", "project", "source-sha", "expected-plan-sha"):
        parser.add_argument("--" + arg, required=True)
    parser.add_argument("--stage", required=True, choices=STAGES)
    parser.add_argument("argv", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    try:
        require(args.argv and args.argv[0] == "--")
        result = verify(plan.readiness.read_private(args.plan), args.project,
                        args.source_sha, args.expected_plan_sha, args.stage,
                        args.argv[1:], datetime.now(timezone.utc))
    except Exception:
        parser.exit(2, "Proposed backup invocation invalid or unavailable.\n")
    print(json.dumps(result, indent=2))
    if result["status"] != "PROPOSED_ARGUMENTS_MATCH":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
