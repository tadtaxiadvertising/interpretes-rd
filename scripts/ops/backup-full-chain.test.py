#!/usr/bin/env python3
"""Combine only CI-produced synthetic exports, copy and recover verified bytes."""
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
PROJECT = "a"*20
LIMIT = 8*1024**2


def require(condition):
    if not condition:
        raise ValueError("synthetic recovery check failed")


def private_dir(value):
    path = Path(value)
    require(path.is_absolute() and path.resolve(strict=True) == path)
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_mode & 0o777 == 0o700)
    return path


def read(path, limit=LIMIT):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_nlink == 1 and info.st_mode & 0o077 == 0
            and 0 < info.st_size <= limit)
    data = path.read_bytes()
    require(len(data) == info.st_size)
    return data


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    require(os.environ.get("CI") == "true" and os.environ.get("CI_SYNTHETIC_CHAIN") == "true"
            and os.geteuid() != 0 and len(sys.argv) == 4)
    os.umask(0o077)
    pg, storage, recovered = map(private_dir, sys.argv[1:])
    require(len({pg, storage, recovered}) == 3
            and pg.parent == storage.parent == recovered.parent
            and {p.name for p in pg.iterdir()} == {"database.dump"}
            and {p.name for p in storage.iterdir()} == {"storage.tar", "before.json", "after.json"}
            and not list(recovered.iterdir()))
    expected = {"database.dump": read(pg/"database.dump"),
                "storage.tar": read(storage/"storage.tar")}
    require(expected["database.dump"].startswith(b"PGDMP"))
    spec = importlib.util.spec_from_file_location("verifier", HERE/"verify-storage-backup.py")
    verifier = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verifier)
    report = verifier.verify(storage/"storage.tar", storage/"before.json", storage/"after.json", PROJECT)
    require(report["independent_hashes"] == 1 and not report["restore_verified"])
    with tempfile.TemporaryDirectory(prefix="chain-", dir=pg.parent) as tmp, \
         tempfile.TemporaryDirectory(prefix="chain-copy-", dir="/dev/shm") as second:
        root, external = Path(tmp), Path(second)
        require(root.stat().st_dev != external.stat().st_dev)
        workspace, package, keys, public, home = (
            root/name for name in ("workspace", "package", "keys", "public", "home"))
        for path in (workspace, package, keys, public, home):
            path.mkdir(mode=0o700)
        for name, data in expected.items():
            (workspace/name).write_bytes(data)
        env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "LANG": "C.UTF-8"}

        def run(command, input_data=None):
            return subprocess.run(command, input=input_data, env=env, check=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=90).stdout

        def gpg(path):
            return ["gpg", "--no-options", "--homedir", str(path), "--batch", "--no-tty",
                    "--no-auto-key-locate", "--auto-key-locate", "local", "--no-auto-key-retrieve"]

        try:
            run(gpg(keys)+["--passphrase", "", "--quick-gen-key",
                           "Synthetic Full Chain <test@example.invalid>", "rsa2048", "encr", "1d"])
            fingerprint = next(line.split(":")[9] for line in
                               run(gpg(keys)+["--with-colons", "--list-keys"]).decode().splitlines()
                               if line.startswith("fpr:"))
            require(re.fullmatch(r"[0-9A-F]{40}", fingerprint))
            run(gpg(public)+["--import"], run(gpg(keys)+["--export", fingerprint]))
            bundle = Path(run(["bash", str(HERE/"package-encrypted-backup.sh"),
                               str(workspace), str(package), str(public), fingerprint,
                               str(LIMIT)]).decode().strip())
            require(bundle.parent == package)
            digest = sha(read(bundle/"backup.tar.gpg"))
            run(["python3", str(HERE/"copy-encrypted-backup.py"), "--source", str(bundle),
                 "--dest", str(external), "--expected-sha256", digest, "--max-bytes", str(LIMIT),
                 "--confirm", "CONFIRMAR_COPIA_CIFRADA_EXTERNA"])
            target = external/("backup-"+digest)
            require({p.name for p in target.iterdir()} == {"backup.tar.gpg", "SHA256SUMS", "COMPLETE"})
            require(read(target/"COMPLETE") == b"encrypted-backup-v1\n"
                    and sha(read(target/"backup.tar.gpg")) == digest
                    and read(target/"SHA256SUMS") == (digest+"  backup.tar.gpg\n").encode())
            denied = subprocess.run(gpg(public)+["--decrypt", str(target/"backup.tar.gpg")],
                                    env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    timeout=60)
            require(denied.returncode != 0)
            plaintext = run(gpg(keys)+["--decrypt", str(target/"backup.tar.gpg")])
            # Never extract arbitrary paths. Match exact regular members and
            # bytes before publishing the recovered synthetic fixtures.
            with tarfile.open(fileobj=io.BytesIO(plaintext), mode="r:") as archive:
                require(archive.getnames() == list(expected))
                for member in archive.getmembers():
                    require(member.isfile() and member.size == len(expected[member.name]))
                    data = archive.extractfile(member).read()
                    require(data == expected[member.name])
                    with (recovered/member.name).open("xb") as stream:
                        stream.write(data)
            checked = verifier.verify(recovered/"storage.tar", storage/"before.json",
                                      storage/"after.json", PROJECT)
            require(checked["independent_hashes"] == 1 and not checked["restore_verified"])
            require(read(recovered/"database.dump") == expected["database.dump"])
            print("PASS: real TLS/HTTPS synthetic exports packaged, copied to distinct device, "
                  "decrypted and recovered byte-for-byte; Storage inventory reverified.")
        finally:
            for path in (keys, public):
                subprocess.run(["gpgconf", "--homedir", str(path), "--kill", "gpg-agent"],
                               env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=20, check=False)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Synthetic full-chain recovery failed.")
