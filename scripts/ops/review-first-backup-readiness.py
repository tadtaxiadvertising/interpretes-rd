#!/usr/bin/env python3
"""Review operator declarations before a first real backup; never authorize it."""
import argparse
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re
import stat

MAX_BYTES = 64 * 1024
# Evidence is an operator-reviewed reference, not a credential, URL or proof
# automatically authenticated by this program.
CHECKS = {
    "operator_and_window": 24,
    "approved_project_and_data_scope": 24,
    "postgres_read_role_and_tls": 24,
    "storage_read_scope_and_inventory": 24,
    "consistent_export_window": 24,
    "private_encrypted_workspace": 24,
    "independent_destination_and_access": 24,
    "recovery_key_custody_and_trial": 168,
    "synthetic_rehearsal": 24,
    "isolated_restore_target": 24,
    "resource_budget_and_abort_plan": 24,
    "incident_freeze_and_external_deploy_containment": 24,
}


def require(condition):
    if not condition:
        raise ValueError("invalid readiness evidence")


def timestamp(value):
    require(isinstance(value, str) and re.fullmatch(
        r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\+00:00", value))
    return datetime.fromisoformat(value)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def read_private(path):
    fd = os.open(Path(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077 and info.st_nlink == 1
                and 0 < info.st_size <= MAX_BYTES)
        data = stream.read(MAX_BYTES + 1)
    require(len(data) <= MAX_BYTES)
    return json.loads(data, object_pairs_hook=unique)


def review(doc, project, source_sha, as_of):
    now = timestamp(as_of)
    require(isinstance(project, str) and re.fullmatch(r"[a-z0-9]{20}", project))
    require(isinstance(source_sha, str) and re.fullmatch(r"[a-f0-9]{40}", source_sha))
    require(isinstance(doc, dict) and set(doc) == {"schema", "project", "source_sha", "checks"}
            and type(doc["schema"]) is int and doc["schema"] == 1
            and doc["project"] == project and doc["source_sha"] == source_sha
            and isinstance(doc["checks"], dict)
            and set(doc["checks"]) <= set(CHECKS))
    entries = []
    for name, max_hours in CHECKS.items():
        row = doc["checks"].get(name)
        if name not in doc["checks"]:
            status = "MISSING"
        else:
            require(isinstance(row, dict) and set(row) == {"state", "checked_at", "evidence_ref"}
                    and row["state"] in ("confirmed", "blocked"))
            checked = timestamp(row["checked_at"])
            require(checked <= now)
            # Opaque local evidence IDs only. Never echo them or accept links.
            require(isinstance(row["evidence_ref"], str)
                    and re.fullmatch(r"EV-[A-Z0-9-]{1,48}", row["evidence_ref"]))
            if row["state"] == "blocked":
                status = "BLOCKED"
            elif now - checked > timedelta(hours=max_hours):
                status = "STALE"
            else:
                status = "DECLARED_CURRENT"
        entries.append({"check": name, "status": status, "max_age_hours": max_hours})
    ready = all(row["status"] == "DECLARED_CURRENT" for row in entries)
    return {"mode": "REVIEW_ONLY", "status": "DECLARATIONS_COMPLETE" if ready else "BLOCKED",
            "checks": entries, "evidence_authenticated": False,
            "production_backup_created": False, "production_backup_authorized": False,
            "restore_verified": False, "deletion_authorized": False,
            "deployment_authorized": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("evidence", "project", "source-sha", "as-of"):
        parser.add_argument("--" + arg, required=True)
    args = parser.parse_args()
    try:
        result = review(read_private(args.evidence), args.project, args.source_sha, args.as_of)
    except Exception:
        parser.exit(2, "Backup readiness evidence invalid or unavailable.\n")
    print(json.dumps(result, indent=2))
    if result["status"] != "DECLARATIONS_COMPLETE":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
