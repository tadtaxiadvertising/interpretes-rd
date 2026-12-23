// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStudioRecovery, STUDIO_RECOVERY_KEY } from './recovery';
import { STUDIO_RECOVERY_CANDIDATE_KEY, STUDIO_RECOVERY_CANDIDATE_LOCK } from './recovery-migration-candidate';
import { removeReviewedRecoveryCandidate, removeRecoveryCandidateForPrivacy, restoreRecoveryArchive } from './recovery-archive';
const source={size:300,fingerprint:'ab'.repeat(32),duration:10};
const turn={id:'a',title:'Consulta',start:0,end:1,scriptPrompt:'Interpreta',responseLimit:120,speakerRole:'doctor' as const,language:'en' as const};
const raw=createStudioRecovery(source.size,source.fingerprint,source.duration,[turn],new Set(['a']),'a',0,[],[{key:'fa'.repeat(32),status:'created'}]);
const other=createStudioRecovery(source.size,source.fingerprint,source.duration,[{...turn,title:'Otro'}],new Set(['a']),'a',0);
function locks(available=true){
  const request=vi.fn(async(_name:string,_options:LockOptions,callback:(lock:Lock|null)=>unknown)=>callback(available?{name:STUDIO_RECOVERY_CANDIDATE_LOCK,mode:'exclusive'} as Lock:null));
  return {manager:{request} as unknown as LockManager,request};
}
afterEach(()=>localStorage.clear());
describe('portable isolated recovery archive',()=>{
  it('removes only the reviewed V2 and restores its validated contents to an empty slot',async()=>{
    const l=locks();
    localStorage.setItem(STUDIO_RECOVERY_KEY,'legacy');
    localStorage.setItem(STUDIO_RECOVERY_CANDIDATE_KEY,raw);
    expect(await removeReviewedRecoveryCandidate(raw,source,raw,()=>true,l.manager)).toBe('saved');
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBeNull();
    expect(await restoreRecoveryArchive(raw,source,()=>true,l.manager)).toBe('saved');
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBe(raw);
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe('legacy');
    expect(l.request).toHaveBeenCalledWith(STUDIO_RECOVERY_CANDIDATE_LOCK,{mode:'exclusive',ifAvailable:true},expect.any(Function));
  });
  it('rejects a mismatching archive and preserves an externally replaced candidate',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_CANDIDATE_KEY,other);
    const l=locks();
    expect(await removeReviewedRecoveryCandidate(raw,source,other,()=>true,l.manager)).toBe('invalid');
    expect(await removeReviewedRecoveryCandidate(raw,source,raw,()=>true,l.manager)).toBe('changed');
    expect(await restoreRecoveryArchive(raw,source,()=>true,l.manager)).toBe('occupied');
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBe(other);
  });
  it('does not mutate on unsupported locks, contention, stale consent or incompatible source',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_CANDIDATE_KEY,raw);
    expect(await removeReviewedRecoveryCandidate(raw,source,raw,()=>true,null)).toBe('unsupported');
    expect(await removeReviewedRecoveryCandidate(raw,source,raw,()=>true,locks(false).manager)).toBe('busy');
    expect(await removeReviewedRecoveryCandidate(raw,source,raw,()=>false,locks().manager)).toBe('cancelled');
    expect(await restoreRecoveryArchive(raw,{...source,fingerprint:'cd'.repeat(32)},()=>true,locks().manager)).toBe('invalid');
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBe(raw);
  });
});

describe('exceptional privacy removal',()=>{
  it('removes malformed or empty data without parsing it or requiring audio, preserving V1',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_KEY,'legacy');
    for(const raw of ['{damaged','']){
      localStorage.setItem(STUDIO_RECOVERY_CANDIDATE_KEY,raw);
      expect(await removeRecoveryCandidateForPrivacy(raw,()=>true,locks().manager)).toBe('saved');
      expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBeNull();
      expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe('legacy');
    }
  });
  it('rejects a replaced snapshot, stale consent, contention and unsupported locks',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_CANDIDATE_KEY,other);
    expect(await removeRecoveryCandidateForPrivacy(raw,()=>true,locks().manager)).toBe('changed');
    expect(await removeRecoveryCandidateForPrivacy(other,()=>false,locks().manager)).toBe('cancelled');
    expect(await removeRecoveryCandidateForPrivacy(other,()=>true,locks(false).manager)).toBe('busy');
    expect(await removeRecoveryCandidateForPrivacy(other,()=>true,null)).toBe('unsupported');
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBe(other);
  });
});
