#!/usr/bin/env python3
"""Review one private backup plan and derive budget arguments; never execute it."""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


capacity = load("backup_capacity", "review-backup-capacity.py")
readiness = load("backup_readiness", "review-first-backup-readiness.py")


def require(condition):
    if not condition:
        raise ValueError("invalid backup plan")


def review(doc, project, source_sha, now, check_capacity=capacity.review):
    require(isinstance(project, str) and re.fullmatch(r"[a-z0-9]{20}", project))
    require(isinstance(source_sha, str) and re.fullmatch(r"[a-f0-9]{40}", source_sha))
    require(isinstance(doc, dict) and set(doc) == {
        "schema", "project", "source_sha", "created_at", "expires_at",
        "directories", "budgets", "storage_timeout_seconds"})
    require(type(doc["schema"]) is int and doc["schema"] == 1
            and doc["project"] == project and doc["source_sha"] == source_sha)
    created = readiness.timestamp(doc["created_at"])
    expires = readiness.timestamp(doc["expires_at"])
    require(now.tzinfo is not None and created <= now < expires
            and timedelta(0) < expires - created <= timedelta(hours=24))
    dirs = doc["directories"]
    require(isinstance(dirs, dict) and set(dirs) == {"workspace", "package", "external"})
    for value in dirs.values():
        require(isinstance(value, str) and 0 < len(value) <= 4096
                and not any(ord(ch) < 32 or ord(ch) == 127 for ch in value))
        path = Path(value)
        require(path.is_absolute() and str(path.resolve(strict=True)) == value)
    budgets = doc["budgets"]
    require(isinstance(budgets, dict) and set(budgets) == {
        "database_bytes", "storage_bytes", "object_bytes", "package_bytes", "reserve_bytes"})
    timeout = doc["storage_timeout_seconds"]
    require(type(timeout) is int and 1 <= timeout <= 900)
    # The existing reviewer checks strict integers, ranges, directory ownership,
    # nesting, device grouping, available bytes/inodes and required tools.
    report = check_capacity(**dirs, **budgets)
    canonical = json.dumps(doc, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    report["plan_sha256"] = hashlib.sha256(canonical.encode("ascii")).hexdigest()
    report["plan_expires_at"] = doc["expires_at"]
    report["storage_timeout_seconds"] = timeout
    report["stage_arguments_generated"] = False
    report["execution_arguments_verified"] = False
    report["production_backup_created"] = False
    if report["status"] == "CAPACITY_ESTIMATE_SUFFICIENT":
        # Only budget fragments, not complete commands or credentials. Copy and
        # encryption use the same integer from the same validated plan.
        package = str(budgets["package_bytes"])
        report["stage_budget_arguments"] = {
            "postgres": [str(budgets["database_bytes"])],
            "storage": ["--max-archive-bytes", str(budgets["storage_bytes"]),
                        "--max-object-bytes", str(budgets["object_bytes"]),
                        "--timeout-seconds", str(timeout)],
            "package": [package],
            "external_copy": ["--max-bytes", package],
        }
        report["stage_arguments_generated"] = True
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("plan", "project", "source-sha"):
        parser.add_argument("--" + arg, required=True)
    args = parser.parse_args()
    try:
        result = review(readiness.read_private(args.plan), args.project,
                        args.source_sha, datetime.now(timezone.utc))
    except Exception:
        parser.exit(2, "Backup plan invalid, expired or unavailable.\n")
    print(json.dumps(result, indent=2))
    if result["status"] != "CAPACITY_ESTIMATE_SUFFICIENT":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
