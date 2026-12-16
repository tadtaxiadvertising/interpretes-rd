#!/usr/bin/env python3
"""Operator-run, inventory-scoped Storage export. No upload or restore."""
import argparse
import base64
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import stat
import tarfile
import tempfile
import time
from urllib.parse import quote

MAX_OBJECTS = 10000
MAX_OBJECT = 256 * 1024**2
MAX_TOTAL = 2 * 1024**3
MAX_INVENTORY = 8 * 1024**2


def require(condition):
    if not condition:
        raise ValueError("export validation failed")


def private(path, directory=False):
    path = Path(path)
    info = path.lstat()
    require((stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
            and info.st_uid == os.geteuid() and not info.st_mode & 0o077)
    return path.resolve(strict=True)


def read_private(path, limit):
    with private(path).open("rb") as stream:
        data = stream.read(limit + 1)
    require(len(data) <= limit)
    return data


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def parse_inventory(data, project):
    require(re.fullmatch(r"[a-z0-9]{20}", project))
    doc = json.loads(data, object_pairs_hook=unique_keys)
    require(isinstance(doc, dict) and set(doc) == {"project", "objects"}
            and doc["project"] == project and isinstance(doc["objects"], list)
            and len(doc["objects"]) <= MAX_OBJECTS)
    seen, total = set(), 0
    for obj in doc["objects"]:
        require(isinstance(obj, dict) and set(obj) in (
            {"bucket", "name", "size"}, {"bucket", "name", "size", "sha256"}))
        bucket, name, size = obj["bucket"], obj["name"], obj["size"]
        require(isinstance(bucket, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,100}", bucket))
        require(isinstance(name, str) and 0 < len(name.encode("utf-8")) <= 1024
                and not any(ord(c) < 32 or ord(c) == 127 for c in name)
                and all(part not in ("", ".", "..") for part in name.split("/")))
        require(type(size) is int and 0 <= size <= MAX_OBJECT
                and (bucket, name) not in seen)
        if "sha256" in obj:
            require(isinstance(obj["sha256"], str) and re.fullmatch(r"[a-f0-9]{64}", obj["sha256"]))
        seen.add((bucket, name))
        total += size
        require(total <= MAX_TOTAL)
    return sorted(doc["objects"], key=lambda obj: (obj["bucket"], obj["name"]))


def download(project, obj, key, token, output, deadline, connect=http.client.HTTPSConnection):
    require(time.monotonic() < deadline)
    # Fixed host and authenticated endpoint; no redirect handling or proxy.
    path = "/storage/v1/object/authenticated/" + quote(obj["bucket"], safe="") + "/" + "/".join(
        quote(part, safe="") for part in obj["name"].split("/"))
    conn = connect(project + ".supabase.co", timeout=20)
    digest, count = hashlib.sha256(), 0
    try:
        conn.request("GET", path, headers={"apikey": key, "Authorization": "Bearer " + token,
                                           "Accept-Encoding": "identity", "Cache-Control": "no-cache"})
        response = conn.getresponse()
        require(response.status == 200 and response.getheader("Content-Range") is None
                and response.getheader("Content-Encoding", "identity").lower() == "identity")
        length = response.getheader("Content-Length")
        require(length is None or (length.isascii() and length.isdigit() and int(length) == obj["size"]))
        while True:
            require(time.monotonic() < deadline)
            chunk = response.read(min(65536, obj["size"] - count + 1))
            if not chunk:
                break
            count += len(chunk)
            require(count <= obj["size"])
            digest.update(chunk)
            output.write(chunk)
        require(count == obj["size"])
        checksum = digest.hexdigest()
        require("sha256" not in obj or obj["sha256"] == checksum)
        return checksum
    finally:
        conn.close()


def export(dest, project, objects, key, token, fetch=download):
    dest = private(dest, directory=True)
    target = dest / "storage.tar"
    require(not os.path.lexists(target))
    deadline = time.monotonic() + 900
    with tempfile.TemporaryDirectory(prefix=".storage-export-", dir=dest) as tmp:
        tmp = Path(tmp)
        archive = tmp / "storage.tar"
        records = []
        with tarfile.open(archive, "w", format=tarfile.PAX_FORMAT) as tar:
            for index, obj in enumerate(objects):
                member = f"objects/{index:08d}.bin"
                with tempfile.TemporaryFile(dir=tmp) as output:
                    checksum = fetch(project, obj, key, token, output, deadline)
                    require(output.tell() == obj["size"])
                    output.seek(0)
                    info = tarfile.TarInfo(member)
                    info.size, info.mode = obj["size"], 0o600
                    tar.addfile(info, output)
                records.append({**obj, "sha256": checksum, "member": member,
                                "source_sha256_supplied": "sha256" in obj})
            manifest = json.dumps({"schema": 1, "project": project, "objects": records,
                                   "scope": "provided-inventory-only",
                                   "atomic_snapshot": False}, ensure_ascii=True).encode("ascii")
            info = tarfile.TarInfo("manifest.json")
            info.size, info.mode = len(manifest), 0o600
            tar.addfile(info, io.BytesIO(manifest))
        # Re-read the archive, not just its directory listing.
        with tarfile.open(archive, "r:") as tar:
            require(tar.getnames() == [r["member"] for r in records] + ["manifest.json"])
            require(tar.extractfile("manifest.json").read() == manifest)
            for record in records:
                with tar.extractfile(record["member"]) as stream:
                    digest = hashlib.sha256()
                    while chunk := stream.read(65536):
                        digest.update(chunk)
                require(digest.hexdigest() == record["sha256"])
        require(time.monotonic() < deadline)
        os.link(archive, target)  # same filesystem; never replaces a prior copy
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("dest", "project", "inventory", "publishable-key-file", "access-token-file", "confirm"):
        parser.add_argument("--" + arg, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(args.confirm == "CONFIRMAR_EXPORTACION_LECTURA")
        objects = parse_inventory(read_private(args.inventory, MAX_INVENTORY), args.project)
        key = read_private(args.publishable_key_file, 4096).decode("ascii").strip()
        token = read_private(args.access_token_file, 16384).decode("ascii").strip()
        require(re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]+", key))
        require(re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", token))
        # Reject recognizable privileged JWTs; the server still validates the
        # signature and authorizes the dedicated account's SELECT requests.
        payload = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)),
                            object_pairs_hook=unique_keys)
        require(isinstance(claims, dict) and claims.get("role") == "authenticated")
        export(args.dest, args.project, objects, key, token)
        print("Inventory-scoped Storage archive created; no restore was attempted.")
    except Exception:
        # Never print object names, URLs, tokens or raw server errors.
        parser.exit(1, "Storage export failed; no completed archive was authorized.\n")


if __name__ == "__main__":
    main()
