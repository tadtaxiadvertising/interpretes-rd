#!/usr/bin/env python3
"""Read-only health review of synthetic rehearsal journals; never certify production."""
import argparse
from datetime import datetime, timedelta, timezone
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import stat

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("orchestrator", HERE / "rehearse-backup-pipeline.py")
o = importlib.util.module_from_spec(spec)
spec.loader.exec_module(o)
MAX_JOURNALS = 512
IDENTIFIER = r"[a-f0-9]{32}"
FALSE_FLAGS = ("production_backup_created", "restore_verified",
               "deletion_authorized", "deployment_authorized")


def require(condition):
    if not condition:
        raise ValueError("invalid synthetic rehearsal evidence")


def timestamp(value):
    require(isinstance(value, str) and re.fullmatch(
        r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00", value))
    return datetime.fromisoformat(value)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def read_record(path, now):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077 and info.st_nlink == 1
                and 0 < info.st_size <= o.MAX_JOURNAL)
        data = stream.read(o.MAX_JOURNAL + 1)
    require(len(data) <= o.MAX_JOURNAL)
    doc = json.loads(data, object_pairs_hook=unique)
    require(isinstance(doc, dict) and doc.get("mode") == "SYNTHETIC_ONLY"
            and all(doc.get(flag) is False for flag in FALSE_FLAGS))
    run = doc.get("run_id")
    require(isinstance(run, str) and re.fullmatch(IDENTIFIER, run)
            and path.name == "rehearsal-" + run + ".json")
    status = doc.get("status")
    require(status in ("RUNNING", "INCOMPLETE", "REHEARSAL_PASSED"))
    start = timestamp(doc.get("started_at"))
    require(start <= now)
    finished = None
    if status == "RUNNING":
        require("finished_at" not in doc)
    else:
        finished = timestamp(doc.get("finished_at"))
        require(start <= finished <= now)
    stages = doc.get("stages")
    require(isinstance(stages, list) and len(stages) == len(o.STAGES))
    states = []
    for stage, (name, _) in zip(stages, o.STAGES):
        require(isinstance(stage, dict) and set(stage) == {"name", "status"}
                and stage["name"] == name
                and stage["status"] in ("NOT_RUN", "RUNNING", "FAILED", "PASSED"))
        states.append(stage["status"])
    if status == "REHEARSAL_PASSED":
        require(all(s == "PASSED" for s in states))
    elif status == "INCOMPLETE":
        require(states.count("FAILED") == 1)
        index = states.index("FAILED")
        require(states[:index] == ["PASSED"] * index
                and states[index+1:] == ["NOT_RUN"] * (len(states)-index-1))
    else:
        # Persisted RUNNING may be observed between stage transitions.
        require(re.fullmatch(r"P*R?N*", "".join(
            {"PASSED": "P", "RUNNING": "R", "NOT_RUN": "N", "FAILED": "F"}[s]
            for s in states)))
    return {"run_id": run, "status": status, "started": start, "finished": finished}


def review(directory, as_of):
    now = timestamp(as_of)
    directory = Path(directory)
    info = directory.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and not info.st_mode & 0o077)
    # Use the existing lock without creating it. Never infer interruption
    # while a cooperating rehearsal owns the exclusive lock.
    fd = os.open(directory / o.LOCK, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077 and info.st_nlink == 1)
        try:
            fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            return report("BUSY", None, None, None, None)
        records = []
        with os.scandir(directory) as entries:
            for entry in entries:
                if entry.name.startswith("rehearsal-") and entry.name.endswith(".json"):
                    require(len(records) < MAX_JOURNALS)
                    records.append(read_record(directory / entry.name, now))
        successes = [r for r in records if r["status"] == "REHEARSAL_PASSED"]
        interrupted = sum(r["status"] == "RUNNING" for r in records)
        failures = sum(r["status"] == "INCOMPLETE" for r in records)
        last = max((r["finished"] for r in successes), default=None)
        latest = max(records, key=lambda r: (r["started"], r["run_id"]), default=None)
        if not records:
            status = "NO_EVIDENCE"
        elif interrupted or latest["status"] != "REHEARSAL_PASSED":
            status = "REVIEW_REQUIRED"
        elif last is None or now - last > timedelta(hours=24):
            status = "STALE"
        else:
            status = "RECENT_SYNTHETIC_SUCCESS"
        return report(status, len(records), failures, interrupted, last)
    finally:
        os.close(fd)


def report(status, count, failures, interrupted, last):
    return {"mode": "SYNTHETIC_ONLY", "status": status,
            "journal_count": count, "failed_runs": failures,
            "apparently_interrupted_runs": interrupted,
            "last_synthetic_success": last.isoformat() if last else None,
            "production_backup_status": "NOT_VERIFIED", "restore_verified": False,
            "deletion_authorized": False, "deployment_authorized": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lock-dir", required=True)
    parser.add_argument("--as-of", required=True, help="UTC ISO timestamp ending in +00:00")
    args = parser.parse_args()
    try:
        result = review(args.lock_dir, args.as_of)
    except Exception:
        parser.exit(2, "Synthetic rehearsal evidence unavailable or invalid.\n")
    print(json.dumps(result, indent=2))
    if result["status"] != "RECENT_SYNTHETIC_SUCCESS":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
