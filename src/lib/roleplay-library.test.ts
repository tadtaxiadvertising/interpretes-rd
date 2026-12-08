import { describe, expect, it } from 'vitest';
import { getReusableBaseAudioPath, getReusableRoleplayAudio, getRoleplaySnapshotHash } from './roleplay-library';

const origin = 'https://project.supabase.co';
const url = (path: string) =>
  `${origin}/storage/v1/object/public/roleplay-audio/${path}`;

describe('getReusableBaseAudioPath', () => {
  it('recognizes legacy flat base paths created by getBaseAudioPath', () => {
    expect(getReusableBaseAudioPath(url('base/cksession123.mp3'), origin))
      .toBe('base/cksession123.mp3');
    expect(getReusableBaseAudioPath(url('base/cksession123.webm'), origin))
      .toBe('base/cksession123.webm');
  });

  it('continues recognizing modern nested Studio upload paths', () => {
    expect(getReusableBaseAudioPath(url('base/session-x/upload-123/0.wav'), origin))
      .toBe('base/session-x/upload-123/0.wav');
  });

  it('rejects encoded traversal, relative segments, empty keys and double slashes', () => {
    for (const key of [
      'base/%2e%2e/private.mp3',
      'base/../private.mp3',
      'base/./private.mp3',
      'base/..' + String.fromCharCode(92) + 'private.mp3',
      'base/.' + String.fromCharCode(92) + 'private.mp3',
      'base/',

      'base//private.mp3',
    ]) {
      expect(getReusableBaseAudioPath(url(key), origin)).toBeNull();
    }
  });

  it('rejects other Storage buckets, response objects and external projects', () => {
    expect(getReusableBaseAudioPath(
      `${origin}/storage/v1/object/public/another-bucket/base/session.mp3`, origin,
    )).toBeNull();
    expect(getReusableBaseAudioPath(url('responses/session/recording.mp3'), origin)).toBeNull();
    expect(getReusableBaseAudioPath(
      'https://external.supabase.co/storage/v1/object/public/roleplay-audio/base/cksession123.mp3',
      origin,
    )).toBeNull();
  });

  it('never accepts pre-signed links, query strings, fragments or object keys with escaping', () => {
    for (const value of [
      `${url('base/cksession123.mp3')}?token=PRIVATE_TOKEN`,
      `${url('base/cksession123.mp3')}#fragment`,
      `${url('base/session%2Fother.mp3')}`,
      `${url('base/cksession123.mp3')}?download=1`,
    ]) {
      expect(getReusableBaseAudioPath(value, origin)).toBeNull();
    }
  });
});

describe('reusable snapshot storage isolation', () => {
  const ref = 'private-base/123e4567-e89b-42d3-a456-426614174000/0.mp3';
  const clip = (baseAudioUrl: string) => ({ baseAudioUrl });
  it('accepts private references without changing the legacy parser', () => {
    expect(getReusableRoleplayAudio([clip(ref)], origin)).toEqual({ kind: 'private', paths: ['base/123e4567-e89b-42d3-a456-426614174000/0.mp3'] });
    expect(getReusableBaseAudioPath(ref, origin)).toBeNull();
    expect(getReusableRoleplayAudio([clip(url('base/legacy.mp3'))], origin)).toEqual({ kind: 'legacy', paths: ['base/legacy.mp3'] });
  });
  it('rejects mixed, malformed, empty and oversized snapshots', () => {
    for (const clips of [[], [clip(ref), clip(url('base/legacy.mp3'))], [clip(ref+'?token=secret')], [clip(ref.replace('/0.mp3','/25.mp3'))], Array.from({length:26},()=>clip(ref))]) {
      expect(getReusableRoleplayAudio(clips, origin)).toBeNull();
    }
  });
});

describe('legacy to private storage migration identity rehearsal', () => {
  const old = [0, 1].map(order => ({
    order, title: 'Synthetic scenario ' + order,
    baseAudioUrl: url('base/synthetic/' + order + '.mp3'),
    durationLimitSec: 30, scriptPrompt: 'Synthetic exercise',
    studioTurn: order + 1, studioSpeaker: 'speaker_1', studioLanguage: 'es',
    sourceStartSec: order * 10, sourceEndSec: (order + 1) * 10,
    expectedKeys: ['synthetic'],
  }));
  const next = old.map(s => ({
    ...s, baseAudioUrl: 'private-base/123e4567-e89b-42d3-a456-426614174000/' + s.order + '.mp3',
  }));
  it('changes the catalog identity even if only the storage reference changes', () => {
    expect(getReusableRoleplayAudio(old, origin)?.kind).toBe('legacy');
    expect(getReusableRoleplayAudio(next, origin)?.kind).toBe('private');
    expect(getRoleplaySnapshotHash(old)).not.toBe(getRoleplaySnapshotHash(next));
    expect(getRoleplaySnapshotHash([...next].reverse())).toBe(getRoleplaySnapshotHash(next));
  });
  it('cannot resolve an intermediate mixed snapshot as reusable', () => {
    expect(getReusableRoleplayAudio([next[0], old[1]], origin)).toBeNull();
    expect(getReusableRoleplayAudio([old[0], next[1]], origin)).toBeNull();
  });
  it('illustrates why fingerprint-keyed archive and editorial state need explicit reconciliation', () => {
    const previous = getRoleplaySnapshotHash(old);
    const replacement = getRoleplaySnapshotHash(next);
    const archived = new Map([[previous, true]]);
    const editorial = new Map([[previous, { topic: 'medical', subtopic: 'consultation' }]]);
    expect(archived.get(replacement)).toBeUndefined();
    expect(editorial.get(replacement)).toBeUndefined();
    expect(archived.get(previous)).toBe(true);
    expect(editorial.get(previous)).toEqual({ topic: 'medical', subtopic: 'consultation' });
  });
});
