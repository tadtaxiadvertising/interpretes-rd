#!/usr/bin/env python3
"""Plan backup retention from an operator-reviewed catalog; never delete files."""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import stat

MAX_CATALOG = 4 * 1024**2
MAX_RECORDS = 10000
STAMP = r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"


def require(condition):
    if not condition:
        raise ValueError("invalid retention evidence")


def timestamp(value):
    require(isinstance(value, str) and re.fullmatch(STAMP, value))
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def read_catalog(path):
    fd = os.open(Path(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077 and info.st_size <= MAX_CATALOG)
        data = stream.read(MAX_CATALOG + 1)
    require(len(data) <= MAX_CATALOG)
    return json.loads(data, object_pairs_hook=unique)


def plan(catalog, as_of):
    now = timestamp(as_of)
    require(isinstance(catalog, dict) and set(catalog) == {"schema", "backups"}
            and type(catalog["schema"]) is int and catalog["schema"] == 1
            and isinstance(catalog["backups"], list) and len(catalog["backups"]) <= MAX_RECORDS)
    records, seen = [], set()
    for row in catalog["backups"]:
        require(isinstance(row, dict) and set(row) == {"sha256", "created_at", "state", "protected"})
        digest = row["sha256"]
        require(isinstance(digest, str) and re.fullmatch(r"[a-f0-9]{64}", digest) and digest not in seen)
        created = timestamp(row["created_at"])
        require(created <= now and row["state"] in ("copy_verified", "unverified", "incomplete")
                and type(row["protected"]) is bool)
        seen.add(digest)
        records.append((created, digest, row))
    records.sort(key=lambda entry: (entry[0], entry[1]), reverse=True)
    reasons = {digest: set() for _, digest, _ in records}
    verified = [(created, digest, row) for created, digest, row in records if row["state"] == "copy_verified"]
    # Current UTC calendar day/week/month is included. Keep the newest copy in
    # each nonempty period, and preserve the two newest distinct verified days.
    today = now.date()
    day_keys = {today - timedelta(days=i) for i in range(7)}
    monday = today - timedelta(days=today.weekday())
    week_keys = {monday - timedelta(weeks=i) for i in range(4)}
    month = now.year * 12 + now.month - 1
    month_keys = {month - i for i in range(3)}
    used_days, used_weeks, used_months, safety_days = set(), set(), set(), set()
    for created, digest, row in verified:
        day = created.date()
        week = day - timedelta(days=day.weekday())
        month_key = created.year * 12 + created.month - 1
        if day not in safety_days and len(safety_days) < 2:
            safety_days.add(day)
            reasons[digest].add("latest_distinct_day")
        for key, allowed, used, reason in ((day, day_keys, used_days, "daily"),
                                           (week, week_keys, used_weeks, "weekly"),
                                           (month_key, month_keys, used_months, "monthly")):
            if key in allowed and key not in used:
                used.add(key)
                reasons[digest].add(reason)
    # Missing recent evidence blocks all expiration suggestions. A catalog is
    # an assertion by the operator, not independent evidence of recoverability.
    coverage = len(used_days) >= 2 and today in used_days
    entries = []
    for _, digest, row in records:
        if row["protected"]:
            reasons[digest].add("operator_protected")
        if row["state"] != "copy_verified":
            reasons[digest].add("unverified_or_incomplete")
        if not coverage:
            reasons[digest].add("insufficient_recent_coverage")
        entries.append({"sha256": digest, "decision": "KEEP" if reasons[digest] else "REVIEW_EXPIRATION",
                        "reasons": sorted(reasons[digest])})
    return {"status": "REVIEW_ONLY", "as_of": as_of, "timezone": "UTC",
            "policy": {"daily": 7, "weekly": 4, "monthly": 3},
            "recent_coverage_declared": coverage, "catalog_verified": False,
            "restore_verified": False, "deletion_authorized": False, "entries": entries}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", required=True)
    parser.add_argument("--as-of", required=True)
    args = parser.parse_args()
    try:
        result = plan(read_catalog(args.catalog), args.as_of)
        print(json.dumps(result, indent=2))
    except Exception:
        parser.exit(1, "Retention evidence invalid; no expiration plan produced.\n")


if __name__ == "__main__":
    main()
