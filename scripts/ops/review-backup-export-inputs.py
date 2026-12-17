#!/usr/bin/env python3
"""Offline review of approved export inputs; no connection or execution."""
import argparse
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat

HERE = Path(__file__).resolve().parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


stage = load("stage", "review-backup-stage-arguments.py")
storage = load("storage", "export-storage-backup.py")


def require(condition):
    if not condition:
        raise ValueError("export input review failed")


def approved_bytes(path, limit, expected_sha):
    require(isinstance(expected_sha, str) and re.fullmatch(r"[a-f0-9]{64}", expected_sha))
    path = stage.private_path(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077 and info.st_nlink == 1
                and 0 < info.st_size <= limit)
        data = stream.read(limit + 1)
    require(len(data) == info.st_size and hashlib.sha256(data).hexdigest() == expected_sha)
    return data


def postgres_profile(data, project, service):
    # Intentionally narrower than libpq's grammar: one direct service, no
    # aliases, interpolation, duplicate sections, passwords or fallback hosts.
    require(re.fullmatch(r"[a-z0-9]{20}", project)
            and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", service))
    lines = data.decode("ascii").split("\n")
    require(lines[0] == "[" + service + "]")
    fields = {}
    for line in lines[1:]:
        if line == "":
            continue
        match = re.fullmatch(r"([a-z]+)=([A-Za-z0-9_./-]+)", line)
        require(match is not None)
        key, value = match.groups()
        require(key not in fields)
        fields[key] = value
    require(set(fields) == {"host", "port", "dbname", "user", "sslmode", "sslrootcert"})
    require(fields["host"] == "db." + project + ".supabase.co"
            and fields["port"] == "5432" and fields["dbname"] == "postgres"
            and fields["sslmode"] == "verify-full")
    require(re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", fields["user"]))
    return fields["sslrootcert"]


def verify(doc, project, source_sha, plan_sha, name, argv, input_sha, ca_sha, now,
           compare=stage.verify):
    require(name in ("postgres", "storage"))
    report = compare(doc, project, source_sha, plan_sha, name, argv, now)
    result = {
        "mode": "REVIEW_ONLY", "status": "BLOCKED", "stage": name,
        "plan_sha256": plan_sha, "proposed_arguments_match": False,
        "approved_input_bytes_match": False, "configured_target_matches_project": False,
        "credential_scope_verified": False, "tls_connection_verified": False,
        "inventory_completeness_verified": False, "execution_arguments_verified": False,
        "production_backup_authorized": False, "production_backup_created": False,
        "restore_verified": False, "deletion_authorized": False, "deployment_authorized": False,
    }
    if report["status"] != "PROPOSED_ARGUMENTS_MATCH":
        return result
    if name == "postgres":
        service = approved_bytes(argv[3], 16*1024, input_sha)
        ca_path = postgres_profile(service, project, argv[5])
        approved_bytes(ca_path, 1024*1024, ca_sha)
    else:
        require(ca_sha is None)
        raw = approved_bytes(argv[7], storage.MAX_INVENTORY, input_sha)
        objects = storage.parse_inventory(raw, project)
        result["expected_storage_archive_bytes"] = storage.budget(
            project, objects, int(argv[13]), int(argv[15]), int(argv[17]))
        result["inventory_objects"] = len(objects)
    result.update(status="EXPORT_INPUTS_MATCH", proposed_arguments_match=True,
                  approved_input_bytes_match=True, configured_target_matches_project=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for arg in ("plan", "project", "source-sha", "expected-plan-sha", "expected-input-sha"):
        parser.add_argument("--" + arg, required=True)
    parser.add_argument("--expected-ca-sha")
    parser.add_argument("--stage", choices=("postgres", "storage"), required=True)
    parser.add_argument("argv", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    try:
        require(args.argv and args.argv[0] == "--")
        result = verify(stage.plan.readiness.read_private(args.plan), args.project,
                        args.source_sha, args.expected_plan_sha, args.stage, args.argv[1:],
                        args.expected_input_sha, args.expected_ca_sha, datetime.now(timezone.utc))
    except Exception:
        parser.exit(2, "Export inputs invalid or unavailable; no connection attempted.\n")
    print(json.dumps(result, indent=2))
    if result["status"] != "EXPORT_INPUTS_MATCH":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
