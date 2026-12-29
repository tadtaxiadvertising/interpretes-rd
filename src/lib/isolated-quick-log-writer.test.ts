import { describe, expect, it } from 'vitest';
import {
  fingerprintQuickLogSubmission,
  type ExistingQuickLogKey,
  type QuickLogSubmission,
} from './call-submission-idempotency';
import {
  QuickLogIdempotencyConflictError,
  QuickLogIdempotencyRetryableError,
  writeQuickLogIdempotently,
  type QuickLogIdempotencyAdapter,
  type QuickLogIdempotencyTransaction,
} from './isolated-quick-log-writer';

const key = '8de42759-4957-48bf-9f94-3c610215adaa';
const payload: QuickLogSubmission = {
  interpreterId: 7, source: 'quick_log_action', durationSeconds: 200,
};

function mapping(callSessionId: number, overrides: Partial<ExistingQuickLogKey> = {}): ExistingQuickLogKey {
  return {
    interpreterId: payload.interpreterId,
    requestKey: key,
    source: payload.source,
    payloadSha256: fingerprintQuickLogSubmission(payload),
    callSessionId,
    ...overrides,
  };
}

function adapter(options: {
  initial?: ExistingQuickLogKey;
  insertError?: { code: string };
  afterRollback?: ExistingQuickLogKey | null;
} = {}) {
  let committed = options.initial ?? null;
  let bundleWrites = 0;
  const db: QuickLogIdempotencyAdapter = {
    async transactionSerializable<T>(work: (tx: QuickLogIdempotencyTransaction) => Promise<T>): Promise<T> {
      const pending: { mapping?: ExistingQuickLogKey } = {};
      const tx: QuickLogIdempotencyTransaction = {
        async findMapping(interpreterId, requestKey) {
          return committed?.interpreterId === interpreterId && committed.requestKey === requestKey
            ? committed : null;
        },
        async createAccountingBundle() {
          bundleWrites += 1;
          return { callSessionId: 90 + bundleWrites };
        },
        async insertMapping(value) {
          if (options.insertError) throw options.insertError;
          pending.mapping = value;
        },
      };
      const result = await work(tx);
      if (pending.mapping) committed = pending.mapping;
      return result;
    },
    async findMappingAfterRollback(interpreterId, requestKey) {
      const found = options.afterRollback === undefined ? committed : options.afterRollback;
      return found?.interpreterId === interpreterId && found.requestKey === requestKey ? found : null;
    },
  };
  return { db, getBundleWrites: () => bundleWrites };
}

describe('isolated Quick Log idempotency writer', () => {
  it('commits one accounting bundle and its mapping through the serializable adapter', async () => {
    const store = adapter();
    await expect(writeQuickLogIdempotently(store.db, key, payload)).resolves.toEqual({
      kind: 'CREATED', callSessionId: 91,
    });
    expect(store.getBundleWrites()).toBe(1);
  });

  it('returns the original session on replay without another accounting write', async () => {
    const store = adapter({ initial: mapping(41) });
    await expect(writeQuickLogIdempotently(store.db, key, payload)).resolves.toEqual({
      kind: 'REPLAY', callSessionId: 41,
    });
    expect(store.getBundleWrites()).toBe(0);
  });

  it('rejects a changed payload before creating accounting rows', async () => {
    const store = adapter({ initial: mapping(41) });
    await expect(writeQuickLogIdempotently(store.db, key, { ...payload, durationSeconds: 201 }))
      .rejects.toBeInstanceOf(QuickLogIdempotencyConflictError);
    expect(store.getBundleWrites()).toBe(0);
  });

  it('resolves a unique-key race only from the committed mapping after rollback', async () => {
    const store = adapter({ insertError: { code: 'P2002' }, afterRollback: mapping(41) });
    await expect(writeQuickLogIdempotently(store.db, key, payload)).resolves.toEqual({
      kind: 'REPLAY', callSessionId: 41,
    });
    expect(store.getBundleWrites()).toBe(1);
  });

  it('does not disguise a serialization failure without a committed mapping as success', async () => {
    const store = adapter({ insertError: { code: 'P2034' }, afterRollback: null });
    await expect(writeQuickLogIdempotently(store.db, key, payload))
      .rejects.toBeInstanceOf(QuickLogIdempotencyRetryableError);
  });

  it('does not reinterpret unrelated unique violations as a replay', async () => {
    const unrelated = { code: 'P2002' };
    const store = adapter({ insertError: unrelated, afterRollback: null });
    await expect(writeQuickLogIdempotently(store.db, key, payload)).rejects.toBe(unrelated);
  });
});
