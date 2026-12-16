#!/usr/bin/env python3
"""Synthetic exporter -> verifier -> OpenPGP package roundtrip. No live services."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
PROJECT = "a" * 20


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


exporter = load("storage_exporter", "export-storage-backup.py")
verifier = load("storage_verifier", "verify-storage-backup.py")


class BackupRoundtrip(unittest.TestCase):
    def test_export_verify_encrypt_decrypt(self):
        old_umask = os.umask(0o077)
        try:
            with tempfile.TemporaryDirectory(prefix="synthetic-backup-") as tmp:
                root = Path(tmp)
                source, dest, keys, public = (root / name for name in ("source", "dest", "keys", "public"))
                for directory in (source, dest, keys, public):
                    directory.mkdir(mode=0o700)
                payloads = {("audio", "nested/clip.wav"): b"synthetic audio",
                            ("audio", "empty.bin"): b""}
                records = [{"bucket": bucket, "name": name, "size": len(data),
                            "sha256": hashlib.sha256(data).hexdigest()}
                           for (bucket, name), data in payloads.items()]
                before, after = root / "before.json", root / "after.json"
                before.write_text(json.dumps({"project": PROJECT, "objects": records}))
                after.write_text(json.dumps({"project": PROJECT, "objects": records[::-1]}))
                objects = exporter.parse_inventory(before.read_bytes(), PROJECT)
                requests = []

                def fetch(project, obj, key, token, output, deadline):
                    self.assertEqual(project, PROJECT)
                    identity = (obj["bucket"], obj["name"])
                    requests.append(identity)
                    data = payloads[identity]
                    output.write(data)
                    return hashlib.sha256(data).hexdigest()

                archive = exporter.export(source, PROJECT, objects, "", "", fetch=fetch,
                                          max_archive_bytes=10240, max_object_bytes=1024,
                                          timeout_seconds=10)
                self.assertEqual(requests, sorted(payloads))
                evidence = verifier.verify(archive, before, after, PROJECT)
                self.assertEqual(evidence["status"], "REVIEW_ONLY")
                self.assertEqual(evidence["objects"], 2)
                self.assertEqual(evidence["independent_hashes"], 2)
                self.assertFalse(evidence["restore_verified"])
                # A divergent inventory must not be accepted.
                after.write_text(json.dumps({"project": PROJECT, "objects": records[:1]}))
                with self.assertRaises(ValueError):
                    verifier.verify(archive, before, after, PROJECT)
                self.assertEqual(list(dest.iterdir()), [])
                after.write_text(json.dumps({"project": PROJECT, "objects": records}))
                verifier.verify(archive, before, after, PROJECT)

                # This is deliberately a dummy database file; PostgreSQL restoration
                # is exercised by the separate isolated cluster rehearsal.
                database = source / "database.dump"
                database.write_bytes(b"synthetic database fixture, not a PostgreSQL dump")
                expected = {"database.dump": database.read_bytes(),
                            "storage.tar": archive.read_bytes()}
                gpg = ["gpg", "--no-options", "--homedir", str(keys), "--batch", "--no-tty"]

                def run(command, input_data=None):
                    return subprocess.run(command, input=input_data, check=True, stdout=subprocess.PIPE,
                                          stderr=subprocess.PIPE, timeout=60).stdout

                try:
                    run(gpg + ["--passphrase", "", "--quick-gen-key",
                               "Synthetic Backup <test@example.invalid>", "rsa2048", "encr", "1d"])
                    key_lines = run(gpg + ["--with-colons", "--list-keys"]).decode().splitlines()
                    fingerprint = next(line.split(":")[9] for line in key_lines
                                       if line.startswith("fpr:"))
                    public_gpg = ["gpg", "--no-options", "--homedir", str(public), "--batch", "--no-tty"]
                    run(public_gpg + ["--import"], run(gpg + ["--export", fingerprint]))
                    bundle = Path(run(["bash", str(HERE / "package-encrypted-backup.sh"),
                                       str(source), str(dest), str(public), fingerprint, "1048576"]).decode().strip())
                    self.assertEqual(bundle.parent, dest)
                    self.assertEqual((bundle / "COMPLETE").read_text(), "encrypted-backup-v1\n")
                    encrypted = bundle / "backup.tar.gpg"
                    self.assertEqual((bundle / "SHA256SUMS").read_text(),
                                     hashlib.sha256(encrypted.read_bytes()).hexdigest() + "  backup.tar.gpg\n")
                    plaintext = run(gpg + ["--decrypt", str(encrypted)])
                    with tarfile.open(fileobj=io.BytesIO(plaintext), mode="r:") as tar:
                        self.assertEqual(tar.getnames(), ["database.dump", "storage.tar"])
                        for name, data in expected.items():
                            self.assertEqual(tar.extractfile(name).read(), data)
                    self.assertEqual(database.read_bytes(), expected["database.dump"])
                    self.assertEqual(archive.read_bytes(), expected["storage.tar"])
                finally:
                    for home in (keys, public):
                        subprocess.run(["gpgconf", "--homedir", str(home), "--kill", "gpg-agent"],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                       timeout=20, check=False)
        finally:
            os.umask(old_umask)


if __name__ == "__main__":
    unittest.main()
