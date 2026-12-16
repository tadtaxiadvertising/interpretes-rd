#!/usr/bin/env python3
"""Copy an already encrypted backup to an operator-approved mounted destination."""
import argparse
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import re
import stat

MAX_BYTES = 8 * 1024**3
NAMES = {"backup.tar.gpg", "SHA256SUMS", "COMPLETE"}
MARKER = b"encrypted-backup-v1\n"


def require(condition):
    if not condition:
        raise ValueError("backup copy validation failed")


def private_dir(path):
    path = Path(path)
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and not info.st_mode & 0o077)
    return path.resolve(strict=True)


@contextmanager
def private_reader(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077 and info.st_size <= limit)
        yield stream


def read_small(path, limit):
    with private_reader(path, limit) as stream:
        result = stream.read(limit + 1)
    require(len(result) <= limit)
    return result


def new_file(path):
    return os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                            0o600), "wb")


def write_sync(path, data):
    with new_file(path) as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def digest(stream, limit, target=None):
    checksum, count = hashlib.sha256(), 0
    while chunk := stream.read(1024 * 1024):
        count += len(chunk)
        require(count <= limit)
        checksum.update(chunk)
        if target is not None:
            require(target.write(chunk) == len(chunk))
    require(count > 0)
    return checksum.hexdigest()


def separate_filesystems(source, dest):
    return source.stat().st_dev != dest.stat().st_dev


def copy_bundle(source, dest, expected, max_bytes):
    require(type(max_bytes) is int and 1 <= max_bytes <= MAX_BYTES)
    require(isinstance(expected, str) and re.fullmatch(r"[0-9a-f]{64}", expected))
    source, dest = private_dir(source), private_dir(dest)
    require(source != dest and source not in dest.parents and dest not in source.parents)
    require(separate_filesystems(source, dest))
    require({p.name for p in source.iterdir()} == NAMES)
    manifest = (expected + "  backup.tar.gpg\n").encode("ascii")
    require(read_small(source / "COMPLETE", 64) == MARKER)
    require(read_small(source / "SHA256SUMS", 128) == manifest)
    # Check the source before reserving a destination. Same-user concurrent
    # modification is outside the trust model; the copy is hashed again below.
    with private_reader(source / "backup.tar.gpg", max_bytes) as stream:
        require(digest(stream, max_bytes) == expected)
    target = dest / ("backup-" + expected)
    target.mkdir(mode=0o700)  # exclusive; never overwrite an existing backup
    # Failure leaves a reserved incomplete directory for manual review. Never
    # remove or retry it automatically. Consumers must require COMPLETE.
    with private_reader(source / "backup.tar.gpg", max_bytes) as incoming:
        with new_file(target / "backup.tar.gpg") as outgoing:
            require(digest(incoming, max_bytes, outgoing) == expected)
            outgoing.flush()
            os.fsync(outgoing.fileno())
    write_sync(target / "SHA256SUMS", manifest)
    with private_reader(target / "backup.tar.gpg", max_bytes) as stream:
        require(digest(stream, max_bytes) == expected)
    require(read_small(target / "SHA256SUMS", 128) == manifest)
    sync_dir(target)
    sync_dir(dest)
    marker_created = False
    try:
        with new_file(target / "COMPLETE") as marker:
            marker_created = True
            marker.write(MARKER)
            marker.flush()
            os.fsync(marker.fileno())
        sync_dir(target)
        sync_dir(dest)
    except Exception:
        if marker_created:
            (target / "COMPLETE").unlink()
        raise
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("source", "dest", "expected-sha256", "confirm"):
        parser.add_argument("--" + arg, required=True)
    parser.add_argument("--max-bytes", required=True, type=int,
                        help="same ciphertext byte budget as the encrypted packager")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(args.confirm == "CONFIRMAR_COPIA_CIFRADA_EXTERNA")
        copy_bundle(args.source, args.dest, args.expected_sha256, args.max_bytes)
    except Exception:
        parser.exit(1, "Backup copy not confirmed; inspect destination privately before retrying.\n")
    print("Encrypted backup copied and read-back hash verified; restore not verified.")


if __name__ == "__main__":
    main()
