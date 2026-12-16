#!/usr/bin/env python3
"""Synthetic test suite; no network or real credentials."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import time
import unittest

spec = importlib.util.spec_from_file_location("exporter", Path(__file__).with_name("export-storage-backup.py"))
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)
PROJECT = "a" * 20
PAYLOAD = b"synthetic data"
OBJ = {"bucket": "test", "name": "nested/hello #%.wav", "size": len(PAYLOAD)}
HASH = hashlib.sha256(PAYLOAD).hexdigest()


class Response(io.BytesIO):
    def __init__(self, data=PAYLOAD, status=200, headers=None):
        super().__init__(data)
        self.status = status
        self.headers = headers or {}

    def getheader(self, name, default=None):
        return self.headers.get(name, default)


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.old_umask = os.umask(0o077)
        self.tmp = tempfile.TemporaryDirectory()
        self.dest = Path(self.tmp.name)
        self.requests = []

    def tearDown(self):
        self.tmp.cleanup()
        os.umask(self.old_umask)

    def parse(self, objects):
        return exporter.parse_inventory(json.dumps({"project": PROJECT, "objects": objects}), PROJECT)

    def fetch(self, response, obj=OBJ):
        requests = self.requests

        class Connection:
            def __init__(self, host, timeout):
                requests.append((host, timeout))

            def request(self, method, path, headers):
                requests.append((method, path, headers))

            def getresponse(self):
                return response

            def close(self):
                pass

        return exporter.download(PROJECT, obj, "synthetic-key", "synthetic-token", io.BytesIO(),
                                 time.monotonic() + 10, connect=Connection)

    def test_inventory(self):
        self.assertEqual(self.parse([OBJ]), [OBJ])
        for objects in ([OBJ, OBJ], [{**OBJ, "name": "../secret"}], [{**OBJ, "size": True}],
                        [{**OBJ, "size": exporter.MAX_OBJECT + 1}], [{**OBJ, "bucket": "bad/path"}]):
            with self.subTest(objects=objects), self.assertRaises(ValueError):
                self.parse(objects)
        with self.assertRaises(ValueError):
            exporter.parse_inventory('{"project":"a","project":"b","objects":[]}', PROJECT)
        with self.assertRaises(ValueError):
            exporter.parse_inventory(json.dumps({"project": "b" * 20, "objects": []}), PROJECT)

    def test_request(self):
        self.assertEqual(self.fetch(Response(headers={"Content-Length": str(len(PAYLOAD))})), HASH)
        self.assertEqual(self.requests[0][0], PROJECT + ".supabase.co")
        method, path, headers = self.requests[1]
        self.assertEqual(method, "GET")
        self.assertEqual(path, "/storage/v1/object/authenticated/test/nested/hello%20%23%25.wav")
        self.assertEqual(headers["Authorization"], "Bearer synthetic-token")

    def test_bad_responses(self):
        for response in (Response(status=302), Response(status=403), Response(status=206),
                         Response(data=PAYLOAD[:-1]), Response(data=PAYLOAD + b"x"),
                         Response(headers={"Content-Encoding": "gzip"}),
                         Response(headers={"Content-Length": "1"}),
                         Response(headers={"Content-Range": "bytes 0-1/2"})):
            with self.subTest(response=response), self.assertRaises(ValueError):
                self.fetch(response)
        with self.assertRaises(ValueError):
            self.fetch(Response(), {**OBJ, "sha256": "0" * 64})

    def test_archive_and_no_overwrite(self):
        def mock(project, obj, key, token, output, deadline):
            output.write(PAYLOAD)
            return HASH

        path = exporter.export(self.dest, PROJECT, self.parse([OBJ]), "", "", fetch=mock)
        with tarfile.open(path) as archive:
            self.assertEqual(archive.getnames(), ["objects/00000000.bin", "manifest.json"])
            self.assertEqual(archive.extractfile("objects/00000000.bin").read(), PAYLOAD)
            manifest = json.load(archive.extractfile("manifest.json"))
            self.assertEqual(manifest["objects"][0]["name"], OBJ["name"])
            self.assertEqual(manifest["objects"][0]["sha256"], HASH)
            self.assertFalse(manifest["atomic_snapshot"])
        previous = path.read_bytes()
        with self.assertRaises(ValueError):
            exporter.export(self.dest, PROJECT, [OBJ], "", "", fetch=mock)
        self.assertEqual(path.read_bytes(), previous)
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_failed_download_does_not_publish(self):
        def broken(*args):
            args[4].write(b"incomplete")
            raise ValueError("synthetic failure")

        with self.assertRaises(ValueError):
            exporter.export(self.dest, PROJECT, [OBJ], "", "", fetch=broken)
        self.assertEqual(list(self.dest.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
