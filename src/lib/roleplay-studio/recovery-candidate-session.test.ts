// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STUDIO_RECOVERY_KEY } from './recovery';
import { STUDIO_RECOVERY_CANDIDATE_KEY, STUDIO_RECOVERY_CANDIDATE_LOCK } from './recovery-migration-candidate';
import { createRecoveryCandidateSession, readRecoveryCandidate } from './recovery-candidate-session';

function mockLocks() {
  const request=vi.fn((_name:string,_options:LockOptions,callback:(lock:Lock)=>void|Promise<void>)=>
    Promise.resolve().then(()=>callback({name:STUDIO_RECOVERY_CANDIDATE_LOCK,mode:'exclusive'} as Lock)));
  return {manager:{request} as unknown as LockManager,request};
}
afterEach(()=>localStorage.clear());

describe('isolated recovery candidate session',()=>{
  it('writes and deletes only the isolated slot under its own lock',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_KEY,'legacy');
    const l=mockLocks();
    const session=createRecoveryCandidateSession(l.manager);
    expect(await session.begin()).toBe('acquired');
    try {
      expect(l.request).toHaveBeenCalledWith(STUDIO_RECOVERY_CANDIDATE_LOCK,{mode:'exclusive',ifAvailable:true},expect.any(Function));
      expect(session.commit(null,'candidate')).toEqual({status:'saved'});
      expect(readRecoveryCandidate()).toBe('candidate');
      expect(session.commit(null,'stale')).toEqual({status:'changed',current:'candidate'});
      expect(session.commit('candidate',null)).toEqual({status:'saved'});
      expect(readRecoveryCandidate()).toBeNull();
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe('legacy');
    } finally {await session.stop();}
  });

  it('transfers the isolated writer without allowing the original editor to mutate it',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_KEY,'legacy');
    localStorage.setItem(STUDIO_RECOVERY_CANDIDATE_KEY,'candidate');
    const session=createRecoveryCandidateSession(mockLocks().manager);
    expect(await session.begin()).toBe('acquired');
    const previous=session.captureCommit()!;
    const recipient=session.handoff()!;
    try {
      expect(previous('candidate','stale')).toEqual({status:'released'});
      await session.stop();
      expect(recipient.commit('candidate','receipt')).toEqual({status:'saved'});
      expect(readRecoveryCandidate()).toBe('receipt');
    } finally {await recipient.release();}
    expect(recipient.commit('receipt',null)).toEqual({status:'released'});
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe('legacy');
  });

  it('does not fall back to the old slot when locks are unavailable',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_KEY,'legacy');
    const session=createRecoveryCandidateSession(null);
    expect(await session.begin()).toBe('unsupported');
    expect(session.commit(null,'new')).toEqual({status:'released'});
    expect(readRecoveryCandidate()).toBeNull();
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe('legacy');
  });
});
