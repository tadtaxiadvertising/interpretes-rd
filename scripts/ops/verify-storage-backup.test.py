#!/usr/bin/env python3
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('verifier', Path(__file__).with_name('verify-storage-backup.py'))
v = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
PROJECT = 'a' * 20
PAYLOAD = b'synthetic content'
HASH = hashlib.sha256(PAYLOAD).hexdigest()
OBJ = {'bucket': 'test', 'name': 'nested/file.wav', 'size': len(PAYLOAD), 'sha256': HASH}


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.old = os.umask(0o077)
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.before = self.root / 'before.json'
        self.after = self.root / 'after.json'
        self.archive = self.root / 'storage.tar'
        self.write_inventory(self.before, [OBJ])
        self.write_inventory(self.after, [OBJ])
        self.make_archive(OBJ)

    def tearDown(self):
        self.tmp.cleanup()
        os.umask(self.old)

    def write_inventory(self, path, objects):
        path.write_text(json.dumps({'project': PROJECT, 'objects': objects}))

    def make_archive(self, obj, payload=PAYLOAD, name='objects/00000000.bin', extra=False, manifest_hash=None, record_overrides=None):
        record = {**obj, 'member': name, 'sha256': manifest_hash or hashlib.sha256(payload).hexdigest(),
                  'source_sha256_supplied': 'sha256' in obj}
        record.update(record_overrides or {})
        manifest = {'schema': 1, 'project': PROJECT, 'objects': [record],
                    'scope': 'provided-inventory-only', 'atomic_snapshot': False}
        with tarfile.open(self.archive, 'w') as tar:
            for member, data in [(name, payload), ('manifest.json', json.dumps(manifest).encode())]:
                info = tarfile.TarInfo(member)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
            if extra:
                tar.addfile(tarfile.TarInfo('unexpected'))

    def verify(self):
        return v.verify(self.archive, self.before, self.after, PROJECT)

    def test_verified_hash(self):
        result = self.verify()
        self.assertEqual(result['status'], 'REVIEW_ONLY')
        self.assertEqual(result['independent_hashes'], 1)
        self.assertFalse(result['restore_verified'])

    def test_metadata_only(self):
        obj = {k: x for k, x in OBJ.items() if k != 'sha256'}
        self.write_inventory(self.before, [obj]); self.write_inventory(self.after, [obj]); self.make_archive(obj)
        result = self.verify()
        self.assertEqual(result['independent_hashes'], 0)
        self.assertFalse(result['atomic_snapshot_verified'])

    def test_inventory_changed(self):
        self.write_inventory(self.after, [{**OBJ, 'name': 'different.wav'}])
        with self.assertRaises(ValueError): self.verify()

    def test_substituted_content_and_manifest(self):
        self.make_archive(OBJ, payload=b'x' * len(PAYLOAD))
        with self.assertRaises(ValueError): self.verify()

    def test_bad_manifest(self):
        self.make_archive(OBJ, manifest_hash='0' * 64)
        with self.assertRaises(ValueError): self.verify()

    def test_manifest_types_are_strict(self):
        for override in ({'size': float(len(PAYLOAD))}, {'source_sha256_supplied': 1}):
            with self.subTest(override=override):
                self.make_archive(OBJ, record_overrides=override)
                with self.assertRaises(ValueError): self.verify()
        obj = {k: x for k, x in OBJ.items() if k != 'sha256'}
        self.write_inventory(self.before, [obj])
        self.write_inventory(self.after, [obj])
        self.make_archive(obj, record_overrides={'source_sha256_supplied': 0})
        with self.assertRaises(ValueError): self.verify()

    def test_bad_member_and_extra_member(self):
        for options in ({'name': '../escape'}, {'extra': True}):
            self.make_archive(OBJ, **options)
            with self.assertRaises(ValueError): self.verify()

    def test_same_inventory_and_permissions(self):
        with self.assertRaises(ValueError): v.verify(self.archive, self.before, self.before, PROJECT)
        self.after.chmod(0o644)
        with self.assertRaises(ValueError): self.verify()

    def test_duplicate_inventory(self):
        self.write_inventory(self.before, [OBJ, OBJ])
        with self.assertRaises(ValueError): self.verify()


if __name__ == '__main__':
    unittest.main()
