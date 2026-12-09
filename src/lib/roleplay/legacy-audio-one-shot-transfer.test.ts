// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { rehearseLegacyAudioTransfer as transfer } from './legacy-audio-one-shot-transfer';

const origin = 'https://fixture.example.invalid';
const sourceBytes = new TextEncoder().encode('synthetic audio');
const digest = createHash('sha256').update(sourceBytes).digest('hex');
const scope = () => ({ projectUrl: origin, sourceUrl: origin + '/storage/v1/object/public/roleplay-audio/base/example.mp3',
  destinationReference: 'private-base/123e4567-e89b-42d3-a456-426614174000/0.mp3', mime: 'audio/mpeg',
  sizeBytes: sourceBytes.length, sha256: digest, requestId: '123e4567-e89b-42d3-a456-426614174001', actor: 'fixture-admin' });
type Ports = Parameters<typeof transfer>[1];
type Intent = Parameters<Ports['claim']>[0];
type ObjectIdentity = Parameters<Ports['read']>[0];
function stream(bytes: Uint8Array) {
  return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes.slice()); c.close(); } });
}
function fixture() {
  let committed: Intent | undefined;
  let destination: Uint8Array | undefined;
  const events: string[] = [];
  const read = vi.fn<Ports['read']>(async (object: ObjectIdentity) => {
    events.push(object.bucket);
    const bytes = object.bucket === 'roleplay-audio' ? sourceBytes : destination;
    if (!bytes) throw new Error('synthetic missing');
    return stream(bytes);
  });
  const claim = vi.fn<Ports['claim']>(async intent => {
    events.push('claim');
    if (committed) return JSON.stringify(committed) === JSON.stringify(intent) ? 'EXISTING' : 'REJECTED';
    committed = intent;
    return 'WON';
  });
  const writeIfAbsent = vi.fn<Ports['writeIfAbsent']>(async (_intent, bytes) => {
    events.push('write');
    if (destination) throw new Error('synthetic occupied');
    destination = bytes.slice();
  });
  return { ports: { read, claim, writeIfAbsent }, events,
    setDestination: (bytes: Uint8Array) => { destination = bytes.slice(); } };
}

describe('isolated one-shot legacy transfer rehearsal', () => {
  it('verifies source before claim and writes once; exact replay only verifies', async () => {
    const { ports, events } = fixture();
    expect(await transfer(scope(), ports)).toEqual({ status: 'MATCHED', activationAuthorized: false });
    expect(events).toEqual(['roleplay-audio','claim','write','roleplay-audio-private','roleplay-audio']);
    expect(await transfer(scope(), ports)).toEqual({ status: 'MATCHED', activationAuthorized: false });
    expect(ports.writeIfAbsent).toHaveBeenCalledOnce();
    expect(Object.isFrozen(ports.claim.mock.calls[0][0])).toBe(true);
  });
  it('recovers lost acknowledgement without another write', async () => {
    const f = fixture();
    f.ports.writeIfAbsent.mockImplementationOnce(async (_intent, bytes) => {
      f.setDestination(bytes); throw new Error('synthetic lost acknowledgement');
    });
    expect((await transfer(scope(), f.ports)).status).toBe('MATCHED');
    expect((await transfer(scope(), f.ports)).status).toBe('MATCHED');
    expect(f.ports.writeIfAbsent).toHaveBeenCalledOnce();
  });
  it('keeps an absent destination unresolved after a failed attempt', async () => {
    const { ports } = fixture();
    ports.writeIfAbsent.mockRejectedValueOnce(new Error('synthetic interrupted'));
    expect((await transfer(scope(), ports)).status).toBe('RECONCILIATION_REQUIRED');
    expect((await transfer(scope(), ports)).status).toBe('RECONCILIATION_REQUIRED');
    expect(ports.writeIfAbsent).toHaveBeenCalledOnce();
  });
  it('does not overwrite a conflicting destination or claim', async () => {
    const f = fixture();
    f.setDestination(new Uint8Array(sourceBytes.length));
    expect((await transfer(scope(), f.ports)).status).toBe('RECONCILIATION_REQUIRED');
    expect((await transfer({ ...scope(), actor: 'other-admin' }, f.ports)).status).toBe('CLAIM_UNAVAILABLE');
    expect(f.ports.writeIfAbsent).toHaveBeenCalledOnce();
  });
  it('rejects invalid source or unknown claim acknowledgement before writing', async () => {
    const { ports } = fixture();
    expect((await transfer({ ...scope(), sha256: 'a'.repeat(64) }, ports)).status).toBe('SOURCE_UNVERIFIED');
    expect(ports.claim).not.toHaveBeenCalled();
    ports.claim.mockRejectedValueOnce(new Error('synthetic claim acknowledgement unknown'));
    expect((await transfer(scope(), ports)).status).toBe('CLAIM_UNAVAILABLE');
    expect(ports.writeIfAbsent).not.toHaveBeenCalled();
  });
  it('rechecks source after destination match and rejects a changed source', async () => {
    const { ports } = fixture();
    ports.read.mockImplementationOnce(async () => stream(sourceBytes))
      .mockImplementationOnce(async () => stream(sourceBytes))
      .mockImplementationOnce(async () => stream(new Uint8Array(sourceBytes.length)));
    expect((await transfer(scope(), ports)).status).toBe('RECONCILIATION_REQUIRED');
  });
  it('rejects cancellation and malformed intent without claim or write', async () => {
    const { ports } = fixture();
    const abort = new AbortController(); abort.abort();
    expect((await transfer(scope(), ports, abort.signal)).status).toBe('SOURCE_UNVERIFIED');
    expect((await transfer({ ...scope(), requestId: 'invalid' }, ports)).status).toBe('INVALID_INTENT');
    expect(ports.claim).not.toHaveBeenCalled();
    expect(ports.writeIfAbsent).not.toHaveBeenCalled();
  });
});
