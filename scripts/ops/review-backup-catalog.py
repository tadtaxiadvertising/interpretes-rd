#!/usr/bin/env python3
"""Review retention only after reconciling a private catalog with mounted copies."""
import argparse
import importlib.util
import json
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent
MAX_REVIEW_BYTES = 16 * 1024**3


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


planner = load("retention_planner", "plan-backup-retention.py")
copier = load("backup_copier", "copy-encrypted-backup.py")


def require(condition):
    if not condition:
        raise ValueError("backup catalog reconciliation failed")


def review(catalog, as_of, dest):
    # Validate all fields before using digests as filesystem names.
    plan = planner.plan(catalog, as_of)
    dest = copier.private_dir(dest)
    expected = {"backup-" + row["sha256"]: row for row in catalog["backups"]}
    # Exact set of directories is required. Unknown/incomplete evidence cannot
    # silently disappear from the retention review. Use a dedicated mount dir.
    actual = set()
    with os.scandir(dest) as entries:
        for entry in entries:
            require(entry.name in expected and entry.is_dir(follow_symlinks=False))
            actual.add(entry.name)
    require(actual == set(expected))
    remaining = MAX_REVIEW_BYTES
    verified = 0
    for name, row in sorted(expected.items()):
        folder = copier.private_dir(dest / name)
        require(folder.parent == dest)
        if row["state"] != "copy_verified":
            # Never upgrade unverified or incomplete records.
            continue
        sha = row["sha256"]
        manifest = (sha + "  backup.tar.gpg\n").encode("ascii")
        # Limit iteration even if a directory has unexpected entries.
        actual_files = set()
        with os.scandir(folder) as entries:
            for entry in entries:
                require(entry.name in copier.NAMES and entry.is_file(follow_symlinks=False))
                actual_files.add(entry.name)
        require(actual_files == copier.NAMES)
        require(copier.read_small(folder / "COMPLETE", 64) == copier.MARKER)
        require(copier.read_small(folder / "SHA256SUMS", 128) == manifest)
        with copier.private_reader(folder / "backup.tar.gpg", min(remaining, copier.MAX_BYTES)) as stream:
            size = os.fstat(stream.fileno()).st_size
            require(0 < size <= remaining)
            # Bound actual bytes read, including a growing file.
            import hashlib
            checksum, count = hashlib.sha256(), 0
            while chunk := stream.read(1024 * 1024):
                count += len(chunk)
                require(count <= size)
                checksum.update(chunk)
            require(count == size and checksum.hexdigest() == sha)
        remaining -= count
        verified += 1
    # These assertions are scoped to one quiescent, trusted mounted directory;
    # catalog dates, protection flags, provenance and independence are not authenticated.
    plan["destination_reconciled"] = True
    plan["ciphertext_copies_checked"] = verified
    plan["catalog_verified"] = False
    plan["restore_verified"] = False
    plan["deletion_authorized"] = False
    return plan


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("catalog", "as-of", "dest"):
        parser.add_argument("--" + arg, required=True)
    args = parser.parse_args()
    try:
        result = review(planner.read_catalog(args.catalog), args.as_of, args.dest)
        print(json.dumps(result, indent=2))
    except Exception:
        parser.exit(1, "Backup destination or catalog not reconciled; no expiration plan produced.\n")


if __name__ == "__main__":
    main()
