#!/usr/bin/env python3
"""Offline capacity review; no reservation, export or production authorization."""
import argparse
import json
import os
from pathlib import Path
import shutil
import stat

MIB = 1024**2
GIB = 1024**3
TOOLS = ("bash", "pg_dump", "pg_restore", "gpg", "tar", "sha256sum",
         "timeout", "mktemp", "stat", "realpath", "awk", "prlimit")
MIN_RESERVE = 256 * MIB
MIN_INODES = 32


def require(condition):
    if not condition:
        raise ValueError("invalid capacity review context")


def probe(path):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and not info.st_mode & 0o077 and info.st_mode & 0o300 == 0o300)
    fs = os.statvfs(path)
    require(fs.f_frsize > 0 and fs.f_bavail >= 0 and fs.f_favail >= 0)
    return {"device": info.st_dev, "available": fs.f_bavail * fs.f_frsize,
            "inodes": fs.f_favail, "block": fs.f_frsize,
            "readonly": bool(fs.f_flag & os.ST_RDONLY)}


def review(workspace, package, external, database_bytes, storage_bytes,
           object_bytes, package_bytes, reserve_bytes, inspect=probe,
           locate=shutil.which):
    # Declared upper budgets, not observed export sizes or enforced limits.
    for value in (database_bytes, storage_bytes, object_bytes, package_bytes, reserve_bytes):
        require(type(value) is int and 0 <= value <= 64 * GIB)
    require(database_bytes > 0 and 0 < storage_bytes <= 2 * GIB + 64 * MIB
            and object_bytes <= min(storage_bytes, 256 * MIB)
            and database_bytes + storage_bytes < package_bytes <= 8 * GIB
            and reserve_bytes >= MIN_RESERVE)
    original = [Path(p) for p in (workspace, package, external)]
    # Reject a symlink at each final directory before resolving ancestors.
    for path in original:
        require(stat.S_ISDIR(path.lstat().st_mode))
    paths = [p.resolve(strict=True) for p in original]
    for i, p in enumerate(paths):
        for q in paths[i+1:]:
            require(p != q and p not in q.parents and q not in p.parents)
    # PostgreSQL publication uses a hard link in the same workspace.
    # Storage holds its archive plus one temporary object's payload.
    # Round each file independently; add metadata slack per location.
    allocations = (
        ("workspace", (database_bytes, storage_bytes, object_bytes)),
        ("package", (package_bytes,)),
        ("external", (package_bytes,)),
    )
    groups = {}
    devices = {}
    for path, (role, files) in zip(paths, allocations):
        sample = inspect(path)
        device = sample["device"]
        block = sample["block"]
        require(type(block) is int and block > 0)
        needed = sum(((n + block - 1) // block) * block for n in files) + MIB
        devices[role] = device
        if device not in groups:
            groups[device] = {"locations": [], "required_bytes": reserve_bytes,
                              "available_bytes": sample["available"],
                              "available_inodes": sample["inodes"],
                              "readonly": False}
        group = groups[device]
        group["locations"].append(role)
        group["required_bytes"] += needed
        group["available_bytes"] = min(group["available_bytes"], sample["available"])
        group["available_inodes"] = min(group["available_inodes"], sample["inodes"])
        group["readonly"] |= sample["readonly"]
    for group in groups.values():
        group["required_inodes"] = MIN_INODES * len(group["locations"])
        group["sufficient"] = (not group["readonly"]
                               and group["available_bytes"] >= group["required_bytes"]
                               and group["available_inodes"] >= group["required_inodes"])
    separate = devices["external"] not in (devices["workspace"], devices["package"])
    missing = [name for name in TOOLS if not locate(name)]
    ready = separate and not missing and all(g["sufficient"] for g in groups.values())
    return {"mode": "REVIEW_ONLY",
            "status": "CAPACITY_ESTIMATE_SUFFICIENT" if ready else "BLOCKED",
            "declared_byte_budgets": {"database": database_bytes, "storage_tar": storage_bytes,
                                      "storage_object": object_bytes, "encrypted_package": package_bytes,
                                      "external_ciphertext": package_bytes, "reserve_per_device": reserve_bytes},
            "filesystems": list(groups.values()), "missing_tools": missing,
            "destination_separate_device": separate,
            "physical_independence_verified": False, "quota_verified": False,
            "tool_versions_verified": False, "capacity_reserved": False,
            "production_backup_authorized": False, "restore_verified": False,
            "deletion_authorized": False, "deployment_authorized": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("workspace", "package", "external"):
        parser.add_argument("--" + arg, required=True)
    for arg in ("database-bytes", "storage-bytes", "object-bytes", "package-bytes", "reserve-bytes"):
        parser.add_argument("--" + arg, required=True, type=int)
    args = parser.parse_args()
    try:
        result = review(**vars(args))
    except Exception:
        parser.exit(2, "Capacity review invalid or unavailable.\n")
    print(json.dumps(result, indent=2))
    if result["status"] != "CAPACITY_ESTIMATE_SUFFICIENT":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
