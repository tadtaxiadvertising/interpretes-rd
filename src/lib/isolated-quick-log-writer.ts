import {
  classifyQuickLogReplay,
  fingerprintQuickLogSubmission,
  normalizeQuickLogRequestKey,
  type ExistingQuickLogKey,
  type QuickLogSubmission,
} from './call-submission-idempotency';

export interface QuickLogIdempotencyTransaction {
  findMapping(interpreterId: number, requestKey: string): Promise<ExistingQuickLogKey | null>;
  /** Must create the call, production log and ledger entry using this transaction. */
  createAccountingBundle(payload: QuickLogSubmission): Promise<{ callSessionId: number }>;
  /** Must insert into call_submission_keys using this same transaction. */
  insertMapping(mapping: ExistingQuickLogKey): Promise<void>;
}

export interface QuickLogIdempotencyAdapter {
  transactionSerializable<T>(work: (tx: QuickLogIdempotencyTransaction) => Promise<T>): Promise<T>;
  /** Called only after the failed serializable transaction has fully rolled back. */
  findMappingAfterRollback(interpreterId: number, requestKey: string): Promise<ExistingQuickLogKey | null>;
}

export class QuickLogIdempotencyConflictError extends Error {
  constructor() {
    super('Quick Log request key conflicts with an existing submission');
    this.name = 'QuickLogIdempotencyConflictError';
  }
}

export class QuickLogIdempotencyRetryableError extends Error {
  constructor() {
    super('Quick Log submission could not be confirmed; retry with the same request key');
    this.name = 'QuickLogIdempotencyRetryableError';
  }
}

function databaseCode(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

/**
 * Isolated staged writer. No live route imports this module. The adapter must
 * keep all accounting writes and mapping insertion in one SERIALIZABLE tx.
 */
export async function writeQuickLogIdempotently(
  adapter: QuickLogIdempotencyAdapter,
  rawRequestKey: unknown,
  payload: QuickLogSubmission,
): Promise<{ kind: 'CREATED' | 'REPLAY'; callSessionId: number }> {
  const requestKey = normalizeQuickLogRequestKey(rawRequestKey);
  if (!requestKey) throw new QuickLogIdempotencyConflictError();
  const payloadSha256 = fingerprintQuickLogSubmission(payload);

  try {
    return await adapter.transactionSerializable(async (tx) => {
      const existing = await tx.findMapping(payload.interpreterId, requestKey);
      const decision = classifyQuickLogReplay(existing, requestKey, payload);
      if (decision.kind === 'REPLAY') return { kind: 'REPLAY', callSessionId: decision.callSessionId };
      if (decision.kind === 'CONFLICT') throw new QuickLogIdempotencyConflictError();

      const { callSessionId } = await tx.createAccountingBundle(payload);
      if (!Number.isSafeInteger(callSessionId) || callSessionId <= 0) {
        throw new Error('Quick Log adapter returned an invalid session identifier');
      }
      await tx.insertMapping({
        interpreterId: payload.interpreterId,
        requestKey,
        source: payload.source,
        payloadSha256,
        callSessionId,
      });
      return { kind: 'CREATED', callSessionId };
    });
  } catch (error) {
    if (error instanceof QuickLogIdempotencyConflictError) throw error;
    const code = databaseCode(error);
    if (code !== 'P2002' && code !== 'P2034') throw error;

    // Never read the contested mapping until the attempted accounting tx rolled back.
    const committed = await adapter.findMappingAfterRollback(payload.interpreterId, requestKey);
    const decision = classifyQuickLogReplay(committed, requestKey, payload);
    if (decision.kind === 'REPLAY') return { kind: 'REPLAY', callSessionId: decision.callSessionId };
    if (decision.kind === 'CONFLICT') throw new QuickLogIdempotencyConflictError();
    if (code === 'P2034') throw new QuickLogIdempotencyRetryableError();
    // A P2002 without this key mapping may be another constraint violation.
    throw error;
  }
}
