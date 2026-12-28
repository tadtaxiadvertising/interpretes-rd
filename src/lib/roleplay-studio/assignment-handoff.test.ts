// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stageStudioHandoff, peekStudioHandoff, clearStudioHandoff, stageLocalWavHandoff, peekLocalWavHandoff, peekStudioHandoffTopic, attachStudioRecoveryLease, claimStudioRecoveryLease, captureStudioRecoveryDiscard, captureStudioRecoveryClaim, captureStudioHandoffConsumption } from './assignment-handoff';
const file = () => new File(['x'.repeat(22)], 'roleplay-studio.zip', { type: 'application/zip' });
afterEach(() => { clearStudioHandoff(); vi.useRealTimers(); });
describe('ephemeral Studio handoff', () => {
  it('rejects a captured claim after expiry, even before its timer runs', () => {
    vi.useFakeTimers();
    const lease={commit:vi.fn(()=>({status:'saved' as const})),release:vi.fn(async()=>{})};
    stageStudioHandoff('expires',file());
    expect(attachStudioRecoveryLease('expires',lease)).toBe(true);
    const claim=captureStudioRecoveryClaim('expires')!;
    vi.setSystemTime(Date.now()+300001);
    expect(claim()).toBeNull();
    expect(lease.release).toHaveBeenCalledTimes(1);
    expect(peekStudioHandoff('expires')).toBeNull();
  });

  it('rejects stale claims without touching a replacement with the same token', () => {
    const first={commit:vi.fn(()=>({status:'saved' as const})),release:vi.fn(async()=>{})};
    const second={commit:vi.fn(()=>({status:'saved' as const})),release:vi.fn(async()=>{})};
    stageStudioHandoff('same',file());
    expect(attachStudioRecoveryLease('same',first)).toBe(true);
    const claim=captureStudioRecoveryClaim('same')!;
    clearStudioHandoff('same');
    stageStudioHandoff('same',file());
    expect(attachStudioRecoveryLease('same',second)).toBe(true);
    expect(claim()).toBeNull();
    expect(second.release).not.toHaveBeenCalled();
    const next=captureStudioRecoveryClaim('same')!;
    expect(next()).toBe(second);
    expect(next()).toBeNull();
    clearStudioHandoff('same');
    expect(second.release).not.toHaveBeenCalled();
  });

  it('discards an exact unclaimed reservation once without touching a later staging', () => {
    const first={commit:vi.fn(()=>({status:'saved' as const})),release:vi.fn(async()=>{})};
    const second={commit:vi.fn(()=>({status:'saved' as const})),release:vi.fn(async()=>{})};
    stageStudioHandoff('same-token',file());
    expect(attachStudioRecoveryLease('same-token',first)).toBe(true);
    const stale=captureStudioRecoveryDiscard('same-token')!;
    expect(stale()).toBe(true);
    expect(first.release).toHaveBeenCalledTimes(1);
    stageStudioHandoff('same-token',file());
    expect(attachStudioRecoveryLease('same-token',second)).toBe(true);
    expect(stale()).toBe(false);
    expect(second.release).not.toHaveBeenCalled();
    expect(claimStudioRecoveryLease('same-token')).toBe(second);
  });

  it('does not discard a claimed reservation or an ordinary retryable package', () => {
    const lease={commit:vi.fn(()=>({status:'saved' as const})),release:vi.fn(async()=>{})};
    stageStudioHandoff('ordinary',file());
    expect(captureStudioRecoveryDiscard('ordinary')).toBeNull();
    expect(peekStudioHandoff('ordinary')).not.toBeNull();
    stageStudioHandoff('leased',file());
    expect(attachStudioRecoveryLease('leased',lease)).toBe(true);
    const discard=captureStudioRecoveryDiscard('leased')!;
    expect(claimStudioRecoveryLease('leased')).toBe(lease);
    expect(discard()).toBe(false);
    expect(lease.release).not.toHaveBeenCalled();
  });

  it('releases an unclaimed lease at expiry or replacement', () => {
    vi.useFakeTimers();
    const lease = {commit: vi.fn(() => ({status:'saved' as const})), release: vi.fn(async () => {})};
    stageStudioHandoff('leased', file());
    expect(attachStudioRecoveryLease('other',lease)).toBe(false);
    expect(attachStudioRecoveryLease('leased',lease)).toBe(true);
    expect(attachStudioRecoveryLease('leased',lease)).toBe(false);
    vi.advanceTimersByTime(300001);
    expect(lease.release).toHaveBeenCalledTimes(1);
    expect(claimStudioRecoveryLease('leased')).toBeNull();
    stageStudioHandoff('replace',file());
    expect(attachStudioRecoveryLease('replace',lease)).toBe(true);
    stageStudioHandoff('new',file());
    expect(lease.release).toHaveBeenCalledTimes(2);
  });

  it('claims only the exact token once and does not release it on package consumption', () => {
    const lease = {commit: vi.fn(() => ({status:'saved' as const})), release: vi.fn(async () => {})};
    stageStudioHandoff('leased',file());
    expect(attachStudioRecoveryLease('leased',lease)).toBe(true);
    expect(claimStudioRecoveryLease('wrong')).toBeNull();
    expect(claimStudioRecoveryLease('leased')).toBe(lease);
    expect(claimStudioRecoveryLease('leased')).toBeNull();
    clearStudioHandoff('leased');
    window.dispatchEvent(new Event('pagehide'));
    expect(lease.release).not.toHaveBeenCalled();
  });

  it('releases an unclaimed lease when the document is leaving', () => {
    const lease = {commit: vi.fn(() => ({status:'saved' as const})), release: vi.fn(async () => {})};
    stageStudioHandoff('leased',file());
    expect(attachStudioRecoveryLease('leased',lease)).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(lease.release).toHaveBeenCalledTimes(1);
    expect(peekStudioHandoff('leased')).toBeNull();
  });

  it('matches only the supplied token, clears on consumption, and replaces older transfers', () => {
    const a = file(), b = file();
    stageStudioHandoff('first', a);
    expect(peekStudioHandoff('first')).toBe(a);
    expect(peekStudioHandoff('other')).toBeNull();
    stageStudioHandoff('second', b);
    clearStudioHandoff('first');
    expect(peekStudioHandoff('first')).toBeNull();
    expect(peekStudioHandoff('second')).toBe(b);
    clearStudioHandoff('second');
    expect(peekStudioHandoff('second')).toBeNull();
  });
  it('does not extend the original expiry when staging the same ZIP again', () => {
    vi.useFakeTimers();
    const prepared = file();
    stageStudioHandoff('same', prepared, { topic: 'medical', subtopic: 'pharmacy' });
    vi.advanceTimersByTime(240000);
    stageStudioHandoff('same', prepared, { topic: 'finance', subtopic: 'banking' });
    expect(peekStudioHandoff('same')).toBe(prepared);
    expect(peekStudioHandoffTopic('same')).toEqual({ topic: 'finance', subtopic: 'banking' });
    expect(() => stageStudioHandoff('same', file())).toThrow(/referencia temporal/);
    expect(peekStudioHandoff('same')).toBe(prepared);
    vi.advanceTimersByTime(60001);
    expect(peekStudioHandoff('same')).toBeNull();
    expect(peekStudioHandoffTopic('same')).toBeNull();
  });
  it('preserves WAV references and expiry across repeated staging', () => {
    vi.useFakeTimers();
    const files = [new File(['{}'], 'manifest.json'), new File(['x'.repeat(45)], 'segment-01.wav', { type: 'audio/wav' })];
    stageLocalWavHandoff('wav-same', files);
    vi.advanceTimersByTime(299000);
    stageLocalWavHandoff('wav-same', [...files]);
    expect(peekLocalWavHandoff('wav-same')?.[1]).toBe(files[1]);
    expect(() => stageStudioHandoff('wav-same', file())).toThrow(/referencia temporal/);
    expect(peekLocalWavHandoff('wav-same')?.[0]).toBe(files[0]);
    vi.advanceTimersByTime(1001);
    expect(peekLocalWavHandoff('wav-same')).toBeNull();
  });
  it('keeps a validated topic scoped to the same token, consumption and expiry', () => {
    vi.useFakeTimers();
    const selection = { topic: 'medical', subtopic: 'pharmacy' };
    stageStudioHandoff('topic', file(), selection);
    expect(peekStudioHandoffTopic('topic')).toEqual(selection);
    expect(peekStudioHandoffTopic('other')).toBeNull();
    selection.subtopic = 'consultation';
    expect(peekStudioHandoffTopic('topic')?.subtopic).toBe('pharmacy');
    const peeked = peekStudioHandoffTopic('topic')!;
    peeked.subtopic = 'consultation';
    expect(peekStudioHandoffTopic('topic')?.subtopic).toBe('pharmacy');
    stageStudioHandoff('next', file(), { topic: 'medical', subtopic: 'claims' });
    expect(peekStudioHandoffTopic('topic')).toBeNull();
    expect(peekStudioHandoffTopic('next')).toBeNull();
    stageStudioHandoff('expiry', file(), selection);
    vi.advanceTimersByTime(300001);
    expect(peekStudioHandoffTopic('expiry')).toBeNull();
  });
  it('also transfers a topic with local WAV files and clears it on consumption', () => {
    const files = [new File(['{}'], 'manifest.json'), new File(['x'.repeat(45)], 'segment-01.wav', { type: 'audio/wav' })];
    stageLocalWavHandoff('wav', files, { topic: 'finance', subtopic: 'banking' });
    expect(peekStudioHandoffTopic('wav')).toEqual({ topic: 'finance', subtopic: 'banking' });
    clearStudioHandoff('wav');
    expect(peekStudioHandoffTopic('wav')).toBeNull();
  });
  it('expires and rejects malformed transfer metadata', () => {
    vi.useFakeTimers();
    stageStudioHandoff('temporary', file());
    vi.advanceTimersByTime(300001);
    expect(peekStudioHandoff('temporary')).toBeNull();
    expect(() => stageStudioHandoff('invalid/token', file())).toThrow();
    expect(() => stageStudioHandoff('valid', new File(['x'], 'roleplay-studio.zip'))).toThrow();
  });
});

describe('exact verified handoff consumption', () => {
  it('checks token, package kind, File identity and file order before capturing', () => {
    const manifest = new File(['{}'], 'manifest.json', { type: 'application/json' });
    const segment = new File(['x'.repeat(48)], 'segment-01.wav', { type: 'audio/wav' });
    const files = [manifest, segment];
    stageLocalWavHandoff('exact-wav', files, { topic: 'medical', subtopic: 'pharmacy' });

    expect(captureStudioHandoffConsumption('wrong-token', files, 'wav')).toBeNull();
    expect(captureStudioHandoffConsumption('exact-wav', files, 'zip')).toBeNull();
    expect(captureStudioHandoffConsumption('exact-wav', [...files].reverse(), 'wav')).toBeNull();
    expect(captureStudioHandoffConsumption('exact-wav', [manifest, new File(['x'.repeat(48)], 'segment-01.wav', { type: 'audio/wav' })], 'wav')).toBeNull();

    const consume = captureStudioHandoffConsumption('exact-wav', files, 'wav')!;
    expect(consume()).toEqual({ lease: null, topic: { topic: 'medical', subtopic: 'pharmacy' } });
    expect(consume()).toBeNull();
    expect(peekLocalWavHandoff('exact-wav')).toBeNull();
  });

  it('does not consume a replacement package that reuses the same token', () => {
    const original = file();
    const replacement = file();
    stageStudioHandoff('reused', original);
    const consumeOld = captureStudioHandoffConsumption('reused', [original], 'zip')!;
    clearStudioHandoff('reused');
    stageStudioHandoff('reused', replacement);

    expect(consumeOld()).toBeNull();
    expect(peekStudioHandoff('reused')).toBe(replacement);
    const consumeNew = captureStudioHandoffConsumption('reused', [replacement], 'zip')!;
    expect(consumeNew()).toEqual({ lease: null, topic: null });
  });

  it('rejects changed editorial metadata and expiry during verification', () => {
    vi.useFakeTimers();
    const prepared = file();
    stageStudioHandoff('topic', prepared, { topic: 'medical', subtopic: 'pharmacy' });
    const staleTopic = captureStudioHandoffConsumption('topic', [prepared], 'zip')!;
    stageStudioHandoff('topic', prepared, { topic: 'finance', subtopic: 'banking' });
    expect(staleTopic()).toBeNull();
    expect(peekStudioHandoffTopic('topic')).toEqual({ topic: 'finance', subtopic: 'banking' });

    const consume = captureStudioHandoffConsumption('topic', [prepared], 'zip')!;
    vi.setSystemTime(Date.now() + 300001);
    expect(consume()).toBeNull();
    expect(peekStudioHandoff('topic')).toBeNull();
  });

  it('transfers the exact recovery lease once without releasing it', () => {
    const prepared = file();
    const lease = { commit: vi.fn(() => ({ status: 'saved' as const })), release: vi.fn(async () => {}) };
    stageStudioHandoff('protected', prepared, { topic: 'medical', subtopic: 'pharmacy' });
    expect(attachStudioRecoveryLease('protected', lease)).toBe(true);
    const consume = captureStudioHandoffConsumption('protected', [prepared], 'zip')!;
    const staleDiscard = captureStudioRecoveryDiscard('protected')!;

    expect(consume()).toEqual({ lease, topic: { topic: 'medical', subtopic: 'pharmacy' } });
    expect(consume()).toBeNull();
    expect(staleDiscard()).toBe(false);
    window.dispatchEvent(new Event('pagehide'));
    expect(lease.release).not.toHaveBeenCalled();
  });
});