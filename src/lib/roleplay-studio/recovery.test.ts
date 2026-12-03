import { describe, expect, it } from 'vitest';
import { createStudioRecovery, openStudioRecovery, updateRecoveryProduction, mergeProductionReceipts } from './recovery';

import { STUDIO_MAX_EDITOR_SEGMENTS } from './draft';

const hash = 'ab'.repeat(32);
const turns = Array.from({ length: 30 }, (_, i) => ({
  id: 'turn-' + i, title: 'Intervención ' + (i + 1), start: i * 3, end: i * 3 + 2,
  scriptPrompt: '', responseLimit: 120, speakerRole: 'doctor' as const, language: 'en' as const,
  sourceSpeakerGroup: 'speaker 1', caption: 'Private reference', audio: 'blob:secret',
}));
describe('local Studio recovery', () => {
  it('restores extended projects and confirmation indices without private references or source labels', () => {
    const raw = createStudioRecovery(300, hash, 120, turns, new Set(['turn-0','turn-28']), 'turn-29', 87);
    const restored = openStudioRecovery(raw, 300, hash, 120);
    expect(restored.segments).toHaveLength(30);
    expect([...restored.confirmed]).toEqual([0,28]);
    expect(restored.active).toBe(29);
    expect(restored.playhead).toBe(87);
    for (const privateValue of ['Private reference','sourceSpeakerGroup','blob:secret','turn-29']) {
      expect(raw).not.toContain(privateValue);
    }
  });
  it('restores 500 interventions without leaking private references or losing the last confirmed turn', () => {
    const expanded = Array.from({ length: STUDIO_MAX_EDITOR_SEGMENTS }, (_, i) => ({
      ...turns[0], id: 'expanded-' + i, start: i * 3, end: i * 3 + 2,
    }));
    const last = expanded[expanded.length - 1];
    const raw = createStudioRecovery(300, hash, 1600, expanded, new Set([last.id]), last.id, last.start);
    const restored = openStudioRecovery(raw, 300, hash, 1600);
    expect(restored.segments).toHaveLength(STUDIO_MAX_EDITOR_SEGMENTS);
    expect(restored.active).toBe(STUDIO_MAX_EDITOR_SEGMENTS - 1);
    expect([...restored.confirmed]).toEqual([STUDIO_MAX_EDITOR_SEGMENTS - 1]);
    expect(raw).not.toContain('Private reference');
  });
  it('refuses wrong recordings and malformed progress without silently resetting work', () => {
    const raw = createStudioRecovery(300, hash, 120, turns, new Set(), undefined, 0);
    expect(() => openStudioRecovery(raw, 301, hash, 120)).toThrow();
    expect(() => openStudioRecovery(raw, 300, 'cd'.repeat(32), 120)).toThrow();
    expect(() => openStudioRecovery(raw, 300, hash, 121)).toThrow();
    expect(() => openStudioRecovery(JSON.stringify({ ...JSON.parse(raw), confirmed: [30] }), 300, hash, 120)).toThrow();
    expect(() => openStudioRecovery(JSON.stringify({ ...JSON.parse(raw), active: 30 }), 300, hash, 120)).toThrow();
    expect(() => createStudioRecovery(300, hash, 120, [{ ...turns[0], title: '' }], new Set(), undefined, 0)).toThrow();
  });
  it('round-trips opaque durable receipts and never downgrades a confirmed creation', () => {
    const key = '12'.repeat(32);
    const raw = createStudioRecovery(300, hash, 120, turns, new Set(), undefined, 0);
    expect(openStudioRecovery(raw, 300, hash, 120).production).toEqual([]);
    const pending = updateRecoveryProduction(raw, {key,status:'unconfirmed'});
    const confirmed = updateRecoveryProduction(pending, {key,status:'created'});
    const repeated = updateRecoveryProduction(confirmed, {key,status:'unconfirmed'});
    expect(openStudioRecovery(repeated, 300, hash, 120).production).toEqual([{key,status:'created'}]);
    const strip = (value:string) => {const parsed=JSON.parse(value);delete parsed.production;return parsed;};
    expect(strip(repeated)).toEqual(strip(raw));
    expect(mergeProductionReceipts([{key,status:'created'}],[{key,status:'unconfirmed'}])).toEqual([{key,status:'created'}]);
  });
  it('rejects malformed, duplicate, transient and oversized production records', () => {
    const raw = createStudioRecovery(300, hash, 120, turns, new Set(), undefined, 0);
    const key='45'.repeat(32);
    for (const production of [
      [{key:'invalid',status:'created'}], [{key,status:'verified'}],
      [{key,status:'created'},{key,status:'unconfirmed'}],
      Array.from({length:STUDIO_MAX_EDITOR_SEGMENTS+1},(_,i)=>({key:i.toString(16).padStart(64,'0'),status:'created'})),
    ]) {
      expect(()=>openStudioRecovery(JSON.stringify({...JSON.parse(raw),production}),300,hash,120)).toThrow(/producción/);
    }
    const bounded=mergeProductionReceipts([],Array.from({length:STUDIO_MAX_EDITOR_SEGMENTS+1},(_,i)=>({key:i.toString(16).padStart(64,'0'),status:'created' as const})));
    expect(bounded).toHaveLength(STUDIO_MAX_EDITOR_SEGMENTS);
    expect(bounded[0].key).toBe('1'.padStart(64,'0'));
  });
  it('preserves allowlisted complete and partial editorial topics and legacy backups', () => {
    const build = (topic?: { topic: string; subtopic: string }) =>
      createStudioRecovery(300, hash, 120, turns, new Set(), undefined, 0, [], [], topic);
    for (const selection of [
      { topic: 'medical', subtopic: 'consultation' },
      { topic: 'medical', subtopic: '' },
    ]) {
      const raw = build(selection);
      expect(openStudioRecovery(raw, 300, hash, 120).editorialTopic).toEqual(selection);
      const updated = updateRecoveryProduction(raw, {key: '12'.repeat(32), status: 'created'});
      expect(openStudioRecovery(updated, 300, hash, 120).editorialTopic).toEqual(selection);
    }
    expect(openStudioRecovery(build(), 300, hash, 120).editorialTopic).toBeNull();
    expect(openStudioRecovery(build({topic: '', subtopic: ''}), 300, hash, 120).editorialTopic).toBeNull();
  });
  it('drops invalid taxonomy values without persisting arbitrary text or breaking valid cuts', () => {
    const raw = createStudioRecovery(300, hash, 120, turns, new Set(), undefined, 0, [], [],
      {topic: 'medical', subtopic: 'private patient name'});
    expect(raw).not.toContain('private patient name');
    for (const editorialTopic of [
      {topic: 'medical', subtopic: 'banking'},
      {topic: 'private patient name', subtopic: ''},
      {topic: 'medical', subtopic: null},
      'medical',
    ]) {
      const restored = openStudioRecovery(JSON.stringify({...JSON.parse(raw), editorialTopic}), 300, hash, 120);
      expect(restored.editorialTopic).toBeNull();
      expect(restored.segments).toHaveLength(30);
    }
  });
  it('supports empty projects and bounds playback position', () => {
    const raw = createStudioRecovery(300, hash, 120, [], new Set(), undefined, 200);
    expect(openStudioRecovery(raw, 300, hash, 120)).toMatchObject({ segments: [], active: -1, playhead: 120 });
  });
});
