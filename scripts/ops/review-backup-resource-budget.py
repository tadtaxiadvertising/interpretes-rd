#!/usr/bin/env python3
"""Conservative offline disk-budget review; not a reservation or authorization."""
import argparse
import json
import os
from pathlib import Path
import stat

MIB = 1024**2
GIB = 1024**3
RESERVE = 512 * MIB


def require(condition):
    if not condition:
        raise ValueError("invalid backup resource context")


def inspect(directory):
    p = Path(directory)
    fd = os.open(p, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        st = os.fstat(fd)
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid()
                and not st.st_mode & 0o077)
        fs = os.fstatvfs(fd)
        require(fs.f_frsize > 0 and fs.f_bavail >= 0 and fs.f_favail >= 0)
        require(not fs.f_flag & os.ST_RDONLY)
        return st.st_dev, st.st_ino, fs.f_bavail * fs.f_frsize, fs.f_favail
    finally:
        os.close(fd)


def review(export_dir, package_dir, external_dir, database_bytes,
           storage_bytes, largest_object_bytes, object_count, probe=inspect):
    values = (database_bytes, storage_bytes, largest_object_bytes, object_count)
    require(all(type(v) is int and v >= 0 for v in values))
    require(0 < database_bytes <= 4 * GIB and storage_bytes <= 2 * GIB
            and largest_object_bytes <= min(storage_bytes, 256 * MIB)
            and object_count <= 10000)
    require(storage_bytes <= largest_object_bytes * object_count)
    require((object_count > 0 or storage_bytes == 0)
            and (storage_bytes == 0 or largest_object_bytes > 0))

    # Database size is not a dump bound. These are conservative planning
    # allowances only; enforce operational limits independently during export.
    dump_budget = 2 * database_bytes + 64 * MIB
    tar_budget = storage_bytes + 4096 * object_count + 64 * MIB
    package_budget = dump_budget + tar_budget + 64 * MIB
    require(package_budget <= 8 * GIB)
    roles = (("export", export_dir, dump_budget + tar_budget + largest_object_bytes, 32),
             ("package", package_dir, package_budget, 16),
             ("external", external_dir, package_budget, 16))
    devices = {}
    identities = set()
    role_devices = {}
    for role, path, needed, inodes in roles:
        device, inode, free, free_inodes = probe(path)
        require((device, inode) not in identities)
        identities.add((device, inode))
        role_devices[role] = device
        group = devices.setdefault(device, {"roles": [], "free_bytes": free,
                                            "free_inodes": free_inodes,
                                            "required_bytes": RESERVE,
                                            "required_inodes": 64})
        group["roles"].append(role)
        group["free_bytes"] = min(group["free_bytes"], free)
        group["free_inodes"] = min(group["free_inodes"], free_inodes)
        group["required_bytes"] += needed
        group["required_inodes"] += inodes
    require(role_devices["external"] not in
            (role_devices["export"], role_devices["package"]))
    groups = list(devices.values())
    for group in groups:
        group["sufficient"] = (group["free_bytes"] >= group["required_bytes"]
                               and group["free_inodes"] >= group["required_inodes"])
    return {"mode": "REVIEW_ONLY",
            "status": "CAPACITY_ESTIMATE_SUFFICIENT" if all(g["sufficient"] for g in groups) else "BLOCKED",
            "groups": groups, "estimated_dump_bytes": dump_budget,
            "estimated_storage_tar_bytes": tar_budget,
            "estimated_package_bytes": package_budget,
            "capacity_reserved": False, "external_independence_verified": False,
            "production_backup_authorized": False, "restore_verified": False,
            "deployment_authorized": False, "deletion_authorized": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("export-dir", "package-dir", "external-dir"):
        parser.add_argument("--" + arg, required=True)
    for arg in ("database-bytes", "storage-bytes", "largest-object-bytes", "object-count"):
        parser.add_argument("--" + arg, required=True, type=int)
    args = parser.parse_args()
    try:
        result = review(args.export_dir, args.package_dir, args.external_dir,
                        args.database_bytes, args.storage_bytes,
                        args.largest_object_bytes, args.object_count)
    except Exception:
        parser.exit(2, "Backup capacity review unavailable or invalid.\n")
    print(json.dumps(result, indent=2))
    if result["status"] != "CAPACITY_ESTIMATE_SUFFICIENT":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
