import { describe, expect, it } from 'vitest';
import {
  fingerprintQuickLogSubmission,
  type ExistingQuickLogKey,
  type QuickLogSubmission,
} from './call-submission-idempotency';
import {
  QuickLogIdempotencyConflictError,
  QuickLogIdempotencyIntegrityError,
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
  serializationFailures?: number;
  stageFailure?: 'after_call' | 'after_production_update' | 'before_mapping';
  missingReplaySession?: boolean;
} = {}) {
  let committed = options.initial ?? null;
  let bundleAttempts = 0;
  let committedBundles = 0;
  let transactions = 0;
  const db: QuickLogIdempotencyAdapter = {
    async transactionSerializable<T>(work: (tx: QuickLogIdempotencyTransaction) => Promise<T>): Promise<T> {
      transactions += 1;
      if (options.serializationFailures && transactions <= options.serializationFailures) {
        throw { code: 'P2034' };
      }
      const pending: { mapping?: ExistingQuickLogKey } = {};
      const tx: QuickLogIdempotencyTransaction = {
        async findMapping(interpreterId, requestKey) {
          return committed?.interpreterId === interpreterId && committed.requestKey === requestKey
            ? committed : null;
        },
        async hasExpectedCallSession(callSessionId, interpreterId) {
          return !options.missingReplaySession && committed?.callSessionId === callSessionId &&
            committed.interpreterId === interpreterId;
        },
        async createAccountingBundle() {
          bundleAttempts += 1;
          if (options.stageFailure === 'after_call' || options.stageFailure === 'after_production_update') {
            throw new Error('synthetic transaction stage failure');
          }
          return { callSessionId: 90 + bundleAttempts };
        },
        async insertMapping(value) {
          if (options.insertError) throw options.insertError;
          if (options.stageFailure === 'before_mapping') throw new Error('synthetic mapping stage failure');
          pending.mapping = value;
        },
      };
      const result = await work(tx);
      if (pending.mapping) {
        committed = pending.mapping;
        committedBundles += 1;
      }
      return result;
    },
    async findMappingAfterRollback(interpreterId, requestKey) {
      const found = options.afterRollback === undefined ? committed : options.afterRollback;
      return found?.interpreterId === interpreterId && found.requestKey === requestKey ? found : null;
    },
    async hasExpectedCallSessionAfterRollback(callSessionId, interpreterId) {
      const found = options.afterRollback === undefined ? committed : options.afterRollback;
      return !options.missingReplaySession && found?.callSessionId === callSessionId &&
        found.interpreterId === interpreterId;
    },
  };
  return {
    db,
    getBundleAttempts: () => bundleAttempts,
    getCommittedBundles: () => committedBundles,
    getTransactions: () => transactions,
  };
}

describe('isolated Quick Log idempotency writer', () => {
  it('commits one accounting bundle and its mapping through the serializable adapter', async () => {
    const store = adapter();
    await expect(writeQuickLogIdempotently(store.db, key, payload)).resolves.toEqual({
      kind: 'CREATED', callSessionId: 91,
    });
    expect(store.getCommittedBundles()).toBe(1);
  });

  it('returns the original session on replay without another accounting write', async () => {
    const store = adapter({ initial: mapping(41) });
    await expect(writeQuickLogIdempotently(store.db, key, payload)).resolves.toEqual({
      kind: 'REPLAY', callSessionId: 41,
    });
    expect(store.getCommittedBundles()).toBe(0);
  });

  it('rejects a changed payload before creating accounting rows', async () => {
    const store = adapter({ initial: mapping(41) });
    await expect(writeQuickLogIdempotently(store.db, key, { ...payload, durationSeconds: 201 }))
      .rejects.toBeInstanceOf(QuickLogIdempotencyConflictError);
    expect(store.getCommittedBundles()).toBe(0);
  });

  it('resolves a unique-key race only from the committed mapping after rollback', async () => {
    const store = adapter({ insertError: { code: 'P2002' }, afterRollback: mapping(41) });
    await expect(writeQuickLogIdempotently(store.db, key, payload)).resolves.toEqual({
      kind: 'REPLAY', callSessionId: 41,
    });
    expect(store.getBundleAttempts()).toBe(1);
    expect(store.getCommittedBundles()).toBe(0);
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

  it('allows distinct keys and identities to produce distinct intents', async () => {
    const store = adapter();
    const otherKey = '9de42759-4957-48bf-9f94-3c610215adaa';
    const first = await writeQuickLogIdempotently(store.db, key, payload);
    const second = await writeQuickLogIdempotently(store.db, otherKey, payload);
    const otherInterpreter = await writeQuickLogIdempotently(store.db, key, { ...payload, interpreterId: 8 });
    expect([first.callSessionId, second.callSessionId, otherInterpreter.callSessionId]).toEqual([91, 92, 93]);
    expect(store.getCommittedBundles()).toBe(3);
  });

  it.each(['after_call', 'after_production_update', 'before_mapping'] as const)(
    'keeps the attempted accounting work uncommitted when failure occurs at %s', async (stageFailure) => {
      const store = adapter({ stageFailure });
      await expect(writeQuickLogIdempotently(store.db, key, payload)).rejects.toThrow();
      expect(store.getCommittedBundles()).toBe(0);
    },
  );

  it('recovers a response lost after commit by replaying the same key', async () => {
    const store = adapter();
    const committed = await writeQuickLogIdempotently(store.db, key, payload);
    // Simulates the client's retry after the successful commit response was lost.
    const recovered = await writeQuickLogIdempotently(store.db, key, payload);
    expect(committed).toEqual({ kind: 'CREATED', callSessionId: 91 });
    expect(recovered).toEqual({ kind: 'REPLAY', callSessionId: 91 });
    expect(store.getCommittedBundles()).toBe(1);
  });

  it('serializes concurrent same-key retries into one create and one replay', async () => {
    const store = adapter();
    let queue = Promise.resolve();
    const concurrentAdapter: QuickLogIdempotencyAdapter = {
      transactionSerializable(work) {
        const result = queue.then(() => store.db.transactionSerializable(work));
        queue = result.then(() => undefined, () => undefined);
        return result;
      },
      findMappingAfterRollback: (interpreterId, requestKey) =>
        store.db.findMappingAfterRollback(interpreterId, requestKey),
      hasExpectedCallSessionAfterRollback: (callSessionId, interpreterId) =>
        store.db.hasExpectedCallSessionAfterRollback(callSessionId, interpreterId),
    };
    const results = await Promise.all([
      writeQuickLogIdempotently(concurrentAdapter, key, payload),
      writeQuickLogIdempotently(concurrentAdapter, key, payload),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(['CREATED', 'REPLAY']);
    expect(new Set(results.map((result) => result.callSessionId)).size).toBe(1);
    expect(store.getCommittedBundles()).toBe(1);
  });

  it('retries serialization failures a bounded number of times with the same request', async () => {
    const succeedsAfterOneRetry = adapter({ serializationFailures: 1 });
    await expect(writeQuickLogIdempotently(succeedsAfterOneRetry.db, key, payload)).resolves.toMatchObject({
      kind: 'CREATED',
    });
    expect(succeedsAfterOneRetry.getTransactions()).toBe(2);

    const remainsBusy = adapter({ serializationFailures: 3 });
    await expect(writeQuickLogIdempotently(remainsBusy.db, key, payload))
      .rejects.toBeInstanceOf(QuickLogIdempotencyRetryableError);
    expect(remainsBusy.getTransactions()).toBe(3);
    expect(remainsBusy.getCommittedBundles()).toBe(0);
  });

  it('rejects a matching mapping when the owned result session is absent', async () => {
    const store = adapter({ initial: mapping(41), missingReplaySession: true });
    await expect(writeQuickLogIdempotently(store.db, key, payload))
      .rejects.toBeInstanceOf(QuickLogIdempotencyIntegrityError);
  });

  it('rejects a matching collision mapping when its result session is absent', async () => {
    const store = adapter({
      insertError: { code: 'P2002' }, afterRollback: mapping(41), missingReplaySession: true,
    });
    await expect(writeQuickLogIdempotently(store.db, key, payload))
      .rejects.toBeInstanceOf(QuickLogIdempotencyIntegrityError);
  });
});
