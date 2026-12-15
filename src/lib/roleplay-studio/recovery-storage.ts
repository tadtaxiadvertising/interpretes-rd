import { STUDIO_RECOVERY_KEY } from './recovery';

type RecoveryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type RecoveryMutationResult = { status: 'saved' } | { status: 'changed'; current: string | null };

/**
 * Shared synchronous optimistic guard for the local recovery slot.
 * Callers must prepare/validate the replacement before invoking it.
 * This narrows the compare/write window, but localStorage has no atomic CAS:
 * it does not guarantee exclusion across tabs. Never retry over a conflict.
 */
export function commitRecoverySnapshot(
  expected: string | null,
  replacement: string | null,
  storage: RecoveryStorage = localStorage,
): RecoveryMutationResult {
  return commitRecoverySlot(STUDIO_RECOVERY_KEY, expected, replacement, storage);
}

/** Internal compare/write primitive, never a cross-tab atomic CAS. */
export function commitRecoverySlot(
  key: string,
  expected: string | null,
  replacement: string | null,
  storage: RecoveryStorage = localStorage,
): RecoveryMutationResult {
  const current = storage.getItem(key);
  if (current !== expected) return { status: 'changed', current };
  if (replacement === null) storage.removeItem(key);
  else storage.setItem(key, replacement);
  return { status: 'saved' };
}
