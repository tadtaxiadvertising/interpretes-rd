#!/usr/bin/env python3
"""Read-only verification of a Storage TAR against two independent inventories."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tarfile

MAX_OBJECTS = 10_000
MAX_OBJECT = 256 * 1024**2
MAX_TOTAL = 2 * 1024**3
MAX_JSON = 16 * 1024**2


def check(condition):
    if not condition:
        raise ValueError('invalid backup evidence')


def private_file(path, limit):
    info = Path(path).lstat()
    check(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
          and not info.st_mode & 0o077 and info.st_size <= limit)
    return Path(path)


def unique(pairs):
    result = {}
    for key, value in pairs:
        check(key not in result)
        result[key] = value
    return result


def load_json(data):
    check(len(data) <= MAX_JSON)
    return json.loads(data, object_pairs_hook=unique)


def identity(obj):
    check(isinstance(obj, dict) and set(obj) in (
        {'bucket', 'name', 'size'}, {'bucket', 'name', 'size', 'sha256'}))
    bucket, name, size = obj['bucket'], obj['name'], obj['size']
    check(isinstance(bucket, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,100}', bucket))
    check(isinstance(name, str) and 0 < len(name.encode('utf-8')) <= 1024
          and not any(ord(c) < 32 or ord(c) == 127 for c in name)
          and all(part not in ('', '.', '..') for part in name.split('/')))
    check(type(size) is int and 0 <= size <= MAX_OBJECT)
    if 'sha256' in obj:
        check(isinstance(obj['sha256'], str) and re.fullmatch(r'[a-f0-9]{64}', obj['sha256']))
    return bucket, name


def inventory(path, project):
    with private_file(path, MAX_JSON).open('rb') as stream:
        doc = load_json(stream.read(MAX_JSON + 1))
    check(isinstance(doc, dict) and set(doc) == {'project', 'objects'}
          and doc['project'] == project and isinstance(doc['objects'], list)
          and len(doc['objects']) <= MAX_OBJECTS)
    result = {}
    for obj in doc['objects']:
        key = identity(obj)
        check(key not in result)
        result[key] = obj
    check(sum(obj['size'] for obj in result.values()) <= MAX_TOTAL)
    return result


def verify(archive, before, after, project):
    check(re.fullmatch(r'[a-z0-9]{20}', project))
    before = private_file(before, MAX_JSON)
    after = private_file(after, MAX_JSON)
    check(not os.path.samefile(before, after))
    expected = inventory(before, project)
    check(expected == inventory(after, project))
    records = []
    # Iterate with a strict member count; never extract to the filesystem.
    with tarfile.open(private_file(archive, MAX_TOTAL + 64 * 1024**2), 'r:') as tar:
        for index, (key, obj) in enumerate(sorted(expected.items())):
            entry = tar.next()
            name = f'objects/{index:08d}.bin'
            check(entry is not None and entry.name == name and entry.type == tarfile.REGTYPE
                  and entry.sparse is None and entry.size == obj['size'])
            digest = hashlib.sha256()
            count = 0
            with tar.extractfile(entry) as stream:
                while chunk := stream.read(65536):
                    count += len(chunk)
                    digest.update(chunk)
            checksum = digest.hexdigest()
            check(count == obj['size'] and ('sha256' not in obj or obj['sha256'] == checksum))
            records.append({**obj, 'sha256': checksum, 'member': name,
                            'source_sha256_supplied': 'sha256' in obj})
        entry = tar.next()
        check(entry is not None and entry.name == 'manifest.json' and entry.type == tarfile.REGTYPE
              and entry.sparse is None and entry.size <= MAX_JSON)
        with tar.extractfile(entry) as stream:
            manifest = load_json(stream.read(MAX_JSON + 1))
        check(tar.next() is None)
    check(isinstance(manifest, dict) and type(manifest.get('schema')) is int
          and manifest.get('atomic_snapshot') is False
          and isinstance(manifest.get('objects'), list)
          and all(isinstance(record, dict) and type(record.get('size')) is int
                  and type(record.get('source_sha256_supplied')) is bool
                  for record in manifest['objects'])
          and manifest == {'schema': 1, 'project': project, 'objects': records,
                           'scope': 'provided-inventory-only', 'atomic_snapshot': False})
    return {'status': 'REVIEW_ONLY', 'objects': len(records),
            'independent_hashes': sum('sha256' in obj for obj in expected.values()),
            'atomic_snapshot_verified': False, 'inventory_completeness_verified': False,
            'restore_verified': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('archive', 'before', 'after', 'project'):
        parser.add_argument('--' + arg, required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.archive, args.before, args.after, args.project)))
    except Exception:
        parser.exit(1, 'Storage backup evidence could not be verified.\n')


if __name__ == '__main__':
    main()
