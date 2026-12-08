import 'server-only';
import { createHash } from 'node:crypto';
import { ROLEPLAY_DIRECT_UPLOAD_MAX_FILE_BYTES } from './direct-upload-contract';
import { verifyRoleplayUploadByteStream } from './direct-upload-stream-verifier';

type ReadPort = (signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
type Status = 'INVALID_EXPECTATION' | 'CANCELLED' | 'SOURCE_UNVERIFIED' |
  'DESTINATION_UNVERIFIED' | 'SOURCE_RECHECK_FAILED';
type Result = Readonly<{ status: Status; activationAuthorized: false }> |
  Readonly<{ status: 'MATCHED'; sizeBytes: number; sha256: string; activationAuthorized: false }>;

const fail = (status: Status): Result => Object.freeze({ status, activationAuthorized: false });

async function observeSource(port: ReadPort, sizeBytes: number, signal: AbortSignal): Promise<string> {
  const stream = await port(signal);
  const reader = stream.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  let total = 0;
  const hash = createHash('sha256');
  let finished = false;
  try {
    while (true) {
      if (signal.aborted) throw new Error();
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error();
      if (done) break;
      if (!ArrayBuffer.isView(value) || Object.prototype.toString.call(value) !== '[object Uint8Array]' ||
          value.byteLength > sizeBytes - total) throw new Error();
      total += value.byteLength;
      hash.update(value);
    }
    if (total !== sizeBytes) throw new Error();
    const digest = hash.digest('hex');
    finished = true;
    return digest;
  } finally {
    signal.removeEventListener('abort', abort);
    if (!finished) { try { await reader.cancel(); } catch { /* fixed failure */ } }
    reader.releaseLock();
  }
}

async function verifyRead(port: ReadPort, expected: { sizeBytes: number; sha256: string }, signal: AbortSignal) {
  const stream = await port(signal);
  try {
    await verifyRoleplayUploadByteStream(stream, expected, signal);
  } finally {
    // The verifier may reject before acquiring a reader, e.g. on cancellation.
    if (!stream.locked) { try { await stream.cancel(); } catch { /* fixed failure */ } }
  }
}

/**
 * Review-only byte equivalence for ONE already-authorized source/destination
 * pair. Ports must return fresh independently opened byte streams, honor the
 * signal and enforce trusted object identity, transport and access checks.
 * This helper does not choose paths, copy data, prove immutability, decode
 * audio, authorize activation, or provide a durable migration receipt.
 */
export async function inspectLegacyAudioByteEquivalence(
  expectedSize: number, readSource: ReadPort, readDestination: ReadPort, requestSignal?: AbortSignal,
): Promise<Result> {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 1 ||
      expectedSize > ROLEPLAY_DIRECT_UPLOAD_MAX_FILE_BYTES ||
      typeof readSource !== 'function' || typeof readDestination !== 'function' ||
      readSource === readDestination) return fail('INVALID_EXPECTATION');
  const deadline = AbortSignal.timeout(60_000);
  const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline;
  let stage: Status = 'SOURCE_UNVERIFIED';
  try {
    if (signal.aborted) return fail('CANCELLED');
    const sha256 = await observeSource(readSource, expectedSize, signal);
    if (signal.aborted) return fail('CANCELLED');
    const expected = { sizeBytes: expectedSize, sha256 };
    stage = 'DESTINATION_UNVERIFIED';
    await verifyRead(readDestination, expected, signal);
    if (signal.aborted) return fail('CANCELLED');
    stage = 'SOURCE_RECHECK_FAILED';
    await verifyRead(readSource, expected, signal);
    if (signal.aborted) return fail('CANCELLED');
    return Object.freeze({ status: 'MATCHED', ...expected, activationAuthorized: false });
  } catch {
    return fail(signal.aborted ? 'CANCELLED' : stage);
  }
}
