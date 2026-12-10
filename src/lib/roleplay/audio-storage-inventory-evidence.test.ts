import { describe, expect, it } from 'vitest';
import { inspectAudioStorageInventory } from './audio-storage-inventory-evidence';

type Input = Parameters<typeof inspectAudioStorageInventory>[0];
const scopeId = 'a'.repeat(64);
const projectOrigin = 'https://synthetic.example.invalid';
const candidatePath = 'ci/response.old.mp3';
const publishedPath = 'ci/response.winner.mp3';
const sourcePath = 'ci/response.webm';

function fixture(): Input {
  const objects = { scopeId, snapshotId: 'b'.repeat(64), expectedCount: 3 };
  const references = { scopeId, snapshotId: 'c'.repeat(64), expectedCount: 3 };
  return {
    projectOrigin, candidatePath, sourcePath, publishedPath, objects, references,
    objectPages: [
      { ...objects, after: null, nextCursor: candidatePath, rows: [{ path: candidatePath }] },
      { ...objects, after: candidatePath, nextCursor: null, rows: [{ path: publishedPath }, { path: sourcePath }].sort((a,b) => a.path < b.path ? -1 : 1) },
    ],
    referencePages: [
      { ...references, after: null, nextCursor: 'row-1', rows: [{ rowKey: 'row-1', kind: 'path', value: candidatePath }] },
      { ...references, after: 'row-1', nextCursor: null, rows: [
        { rowKey: 'row-2', kind: 'url', value: projectOrigin + '/storage/v1/object/sign/roleplay-audio/' + candidatePath + '?token=synthetic-private-token' },
        { rowKey: 'row-3', kind: 'url', value: projectOrigin + '/storage/v1/object/public/roleplay-audio/' + publishedPath },
      ] },
    ],
  };
}
const blocked = { status: 'UNRESOLVED', deletionAuthorized: false, mutationAuthorized: false };
function reject(input: Input) {
  expect(inspectAudioStorageInventory(input)).toEqual(blocked);
}

describe('supplied audio storage inventory evidence', () => {
  it('checks ordered pages and counts direct and signed references without exposing identifiers', () => {
    const result = inspectAudioStorageInventory(fixture());
    expect(result).toEqual({
      status: 'CONSISTENT', objectCount: 3, referenceRows: 3,
      candidatePresent: true, sourcePresent: true, publishedPresent: true, referenceCount: 2,
      deletionAuthorized: false, mutationAuthorized: false,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/synthetic|response|token|ci\//);
  });

  it('accepts an explicitly empty reference batch, not an omitted batch', () => {
    const input = fixture();
    const references = { ...input.references, expectedCount: 0 };
    expect(inspectAudioStorageInventory({ ...input, references,
      referencePages: [{ ...references, after: null, nextCursor: null, rows: [] }],
    })).toMatchObject({ status: 'CONSISTENT', referenceCount: 0 });
    reject({ ...input, references, referencePages: [] });
  });

  it('reports absence only within the supplied counted objects', () => {
    const input = fixture();
    const objects = { ...input.objects, expectedCount: 2 };
    // ASCII order: response.webm precedes response.winner.mp3.
    const ordered = [{ path: sourcePath }, { path: publishedPath }];
    expect(sourcePath < publishedPath).toBe(true);
    expect(inspectAudioStorageInventory({ ...input, objects,
      objectPages: [{ ...objects, after: null, nextCursor: null, rows: ordered }],
    })).toMatchObject({ status: 'CONSISTENT', candidatePresent: false, referenceCount: 2 });
    // A correct count cannot compensate for invalid ordering.
    reject({ ...input, objects,
      objectPages: [{ ...objects, after: null, nextCursor: null, rows: [...ordered].reverse() }],
    });
  });

  it.each(['missing','early-end','duplicate','out-of-order','wrong-cursor','wrong-snapshot','wrong-scope','wrong-count','extra-page'] as const)
  ('rejects inconsistent object pagination: %s', mode => {
    const input = fixture();
    const [first, second] = input.objectPages;
    switch (mode) {
      case 'missing': return reject({ ...input, objectPages: [first] });
      case 'early-end': return reject({ ...input, objectPages: [{ ...first, nextCursor: null }, second] });
      case 'duplicate': return reject({ ...input, objectPages: [first, { ...second, rows: [{ path: candidatePath }, { path: sourcePath }] }] });
      case 'out-of-order': return reject({ ...input, objectPages: [first, { ...second, rows: [...second.rows].reverse() }] });
      case 'wrong-cursor': return reject({ ...input, objectPages: [first, { ...second, after: 'other' }] });
      case 'wrong-snapshot': return reject({ ...input, objectPages: [first, { ...second, snapshotId: 'd'.repeat(64) }] });
      case 'wrong-scope': return reject({ ...input, objectPages: [first, { ...second, scopeId: 'd'.repeat(64) }] });
      case 'wrong-count': return reject({ ...input, objects: { ...input.objects, expectedCount: 4 } });
      case 'extra-page': return reject({ ...input, objectPages: [...input.objectPages, second] });
    }
  });

  it('rejects duplicate reference row keys even when the objects differ', () => {
    const input = fixture();
    const [first, second] = input.referencePages;
    reject({ ...input, referencePages: [first, { ...second, rows: [
      { rowKey: 'row-1', kind: 'path', value: publishedPath }, second.rows[1],
    ] }] });
  });

  it.each([
    'https://other.example.invalid/storage/v1/object/public/roleplay-audio/' + candidatePath,
    projectOrigin + '/storage/v1/object/public/roleplay-audio-private/' + candidatePath,
    projectOrigin + '/storage/v1/object/public/roleplay-audio/ci/../' + candidatePath,
    projectOrigin + '/storage/v1/object/public/roleplay-audio/ci%2Fresponse.old.mp3',
    projectOrigin + '/storage/v1/object/sign/roleplay-audio/' + candidatePath,
    projectOrigin + '/storage/v1/object/sign/roleplay-audio/' + candidatePath + '?token=a&token=b',
    projectOrigin + '/storage/v1/object/public/roleplay-audio/' + candidatePath + '?token=a',
    projectOrigin + '/storage/v1/object/public/roleplay-audio/' + candidatePath + '#fragment',
    projectOrigin + '/storage/v1/object/sign/roleplay-audio/' + candidatePath + '?token=a&other=b',
  ])('does not treat ambiguous historical references as absence', value => {
    const input = fixture();
    const [first, second] = input.referencePages;
    reject({ ...input, referencePages: [first, { ...second, rows: [{ ...second.rows[0], value }, second.rows[1]] }] });
  });

  it('supports canonical authenticated historical URLs and rejects unbound manifests', () => {
    const input = fixture();
    const [first, second] = input.referencePages;
    expect(inspectAudioStorageInventory({ ...input, referencePages: [first, { ...second, rows: [
      { ...second.rows[0], value: projectOrigin + '/storage/v1/object/authenticated/roleplay-audio/' + candidatePath }, second.rows[1],
    ] }] })).toMatchObject({ status: 'CONSISTENT', referenceCount: 2 });
    reject({ ...input, references: { ...input.references, scopeId: 'd'.repeat(64) } });
    reject({ ...input, projectOrigin: projectOrigin + '/' });
    reject({ ...input, candidatePath: publishedPath });
    reject({ ...input, objects: { ...input.objects, expectedCount: 100001 } });
  });
});
