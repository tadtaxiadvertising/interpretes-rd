import { describe, expect, it, vi } from 'vitest';
import { commitRecoverySnapshot } from './recovery-storage';
import { STUDIO_RECOVERY_KEY } from './recovery';

function fixture(initial: string | null) {
  let value = initial;
  const storage = {
    getItem: vi.fn(() => value),
    setItem: vi.fn((_key: string, next: string) => { value = next; }),
    removeItem: vi.fn(() => { value = null; }),
  };
  return { storage, read: () => value };
}

describe('optimistic recovery snapshot guard', () => {
  it('creates, replaces and removes only the expected snapshot', () => {
    const { storage, read } = fixture(null);
    expect(commitRecoverySnapshot(null, 'first', storage)).toEqual({status:'saved'});
    expect(commitRecoverySnapshot('first', 'second', storage)).toEqual({status:'saved'});
    expect(read()).toBe('second');
    expect(commitRecoverySnapshot('second', null, storage)).toEqual({status:'saved'});
    expect(read()).toBeNull();
    expect(storage.setItem).toHaveBeenLastCalledWith(STUDIO_RECOVERY_KEY, 'second');
    expect(storage.removeItem).toHaveBeenCalledExactlyOnceWith(STUDIO_RECOVERY_KEY);
  });

  it.each(['replacement', null])('rejects a stale mutation (%s) without retrying', replacement => {
    const { storage, read } = fixture('newer');
    expect(commitRecoverySnapshot('older', replacement, storage)).toEqual({status:'changed',current:'newer'});
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(read()).toBe('newer');
  });

  it('does not recreate a deleted backup using an old snapshot', () => {
    const { storage } = fixture(null);
    expect(commitRecoverySnapshot('deleted', 'replacement', storage)).toEqual({status:'changed',current:null});
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('propagates storage errors rather than reporting a successful write', () => {
    const { storage, read } = fixture('previous');
    storage.setItem.mockImplementation(() => { throw new Error('quota'); });
    expect(() => commitRecoverySnapshot('previous', 'replacement', storage)).toThrow('quota');
    expect(read()).toBe('previous');
  });
});
