import 'server-only';
import { resolveLegacyAudioObjectPair } from './legacy-audio-bound-evidence';
import { verifyRoleplayUploadByteStream } from './direct-upload-stream-verifier';

type Scope = Parameters<typeof resolveLegacyAudioObjectPair>[0];
type Pair = NonNullable<ReturnType<typeof resolveLegacyAudioObjectPair>>;
type Intent = Readonly<Pair & { requestId: string; actor: string; sha256: string }>;
type ObjectIdentity = Pair['source'];
type ReadPort = (object: ObjectIdentity, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
type Ports = Readonly<{
  read: ReadPort;
  // Must durably and atomically commit an exclusive destination claim before
  // returning WON. EXISTING means exact same persisted intent, never merely
  // a conflicting request ID. Unknown acknowledgement must reject.
  claim: (intent: Intent, signal: AbortSignal) => Promise<'WON' | 'EXISTING' | 'REJECTED'>;
  // Exactly one non-overwriting provider attempt; no internal retries.
  writeIfAbsent: (intent: Intent, bytes: Uint8Array, signal: AbortSignal) => Promise<void>;
}>;
type Status = 'INVALID_INTENT' | 'SOURCE_UNVERIFIED' | 'CLAIM_UNAVAILABLE' |
  'RECONCILIATION_REQUIRED' | 'MATCHED';
const result = (status: Status) => Object.freeze({ status, activationAuthorized: false as const });

async function verify(read: ReadPort, object: ObjectIdentity, intent: Intent, signal: AbortSignal,
  consume?: (chunk: Uint8Array) => Promise<void>) {
  if (signal.aborted) throw new Error();
  const stream = await read(object, signal);
  try {
    await verifyRoleplayUploadByteStream(stream, intent, signal, consume);
  } finally {
    if (!stream.locked) { try { await stream.cancel(); } catch { /* fixed failure */ } }
  }
  if (signal.aborted) throw new Error();
}

/**
 * Review-only orchestration for one previously authorized legacy migration.
 * Expected digest must come from trusted inventory, never a browser. Ports
 * must enforce identity, fresh signed reads, privacy, cancellation and durable
 * exclusive claim semantics. This is not a claim store or production adapter.
 * No database transaction spans network I/O; no source delete or activation.
 */
export async function rehearseLegacyAudioTransfer(
  scope: Scope & { requestId: string; actor: string; sha256: string },
  ports: Ports, requestSignal?: AbortSignal,
) {
  let intent: Intent;
  let read: ReadPort;
  let claim: Ports['claim'];
  let write: Ports['writeIfAbsent'];
  try {
    const pair = resolveLegacyAudioObjectPair(scope);
    const { requestId, actor, sha256 } = scope;
    ({ read, claim, writeIfAbsent: write } = ports);
    if (!pair || typeof requestId !== 'string' || requestId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId) ||
      typeof actor !== 'string' || actor.length < 1 || actor.length > 256 ||
      /[\x00-\x20\x7f]/.test(actor) || typeof sha256 !== 'string' || sha256.length !== 64 ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof read !== 'function' || typeof claim !== 'function' || typeof write !== 'function')
      return result('INVALID_INTENT');
    intent = Object.freeze({ ...pair, requestId, actor, sha256 });
  } catch { return result('INVALID_INTENT'); }
  const deadline = AbortSignal.timeout(60_000);
  const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline;
  // Only one bounded buffer. Do not use caller-owned bytes or provider
  // metadata as proof; validate actual source length and expected hash.
  let bytes: Uint8Array | undefined;
  try {
    if (signal.aborted) return result('SOURCE_UNVERIFIED');
    const buffer = new Uint8Array(intent.sizeBytes);
    bytes = buffer;
    let offset = 0;
    await verify(read, intent.source, intent, signal, async chunk => {
      buffer.set(chunk, offset);
      offset += chunk.byteLength;
    });
  } catch {
    bytes?.fill(0);
    return result('SOURCE_UNVERIFIED');
  }
  try {
    if (signal.aborted) return result('CLAIM_UNAVAILABLE');
    let decision: Awaited<ReturnType<Ports['claim']>>;
    try { decision = await claim(intent, signal); }
    catch { return result('CLAIM_UNAVAILABLE'); }
    if (decision !== 'WON' && decision !== 'EXISTING') return result('CLAIM_UNAVAILABLE');
    if (signal.aborted) return result('RECONCILIATION_REQUIRED');
    if (decision === 'WON') {
      try { await write(intent, bytes, signal); }
      catch { /* acknowledgement uncertain: verify only, never retry */ }
    }
    try {
      await verify(read, intent.destination, intent, signal);
      await verify(read, intent.source, intent, signal);
      return result('MATCHED');
    } catch { return result('RECONCILIATION_REQUIRED'); }
  } finally { bytes.fill(0); }
}
