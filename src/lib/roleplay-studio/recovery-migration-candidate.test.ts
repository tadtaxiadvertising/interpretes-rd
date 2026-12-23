// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STUDIO_RECOVERY_KEY, createStudioRecovery, openStudioRecovery } from './recovery';
import { STUDIO_RECOVERY_CANDIDATE_KEY, STUDIO_RECOVERY_CANDIDATE_LOCK, importLegacyRecoveryCandidate } from './recovery-migration-candidate';

const source={size:300,fingerprint:'ab'.repeat(32),duration:10};
const turn={id:'first',title:'Consulta',start:0,end:1,scriptPrompt:'Interpreta',responseLimit:120,speakerRole:'doctor' as const,language:'en' as const};
const receipt={key:'da'.repeat(32),status:'created' as const};
const raw=createStudioRecovery(source.size,source.fingerprint,source.duration,[turn],new Set([turn.id]),turn.id,0.5,[],[receipt]);
function locks(available=true) {
  const request=vi.fn(async (_name:string,_options:LockOptions,callback:(lock:Lock|null)=>unknown)=>callback(available?{name:STUDIO_RECOVERY_CANDIDATE_LOCK,mode:'exclusive'} as Lock:null));
  return {manager:{request} as unknown as LockManager,request};
}
afterEach(()=>localStorage.clear());

describe('isolated recovery migration candidate',()=>{
  it('copies only reviewed validated fields, preserves receipts and leaves legacy untouched',async()=>{
    const legacy=JSON.stringify({...JSON.parse(raw),unknownPrivateField:'not part of the schema'});
    localStorage.setItem(STUDIO_RECOVERY_KEY,legacy);
    const l=locks();
    expect(await importLegacyRecoveryCandidate(legacy,source,l.manager)).toEqual({status:'copied'});
    expect(l.request).toHaveBeenCalledWith(STUDIO_RECOVERY_CANDIDATE_LOCK,{mode:'exclusive',ifAvailable:true},expect.any(Function));
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe(legacy);
    const candidate=localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)!;
    expect(candidate).not.toContain('unknownPrivateField');
    expect(openStudioRecovery(candidate,source.size,source.fingerprint,source.duration)).toEqual(openStudioRecovery(raw,source.size,source.fingerprint,source.duration));
    localStorage.removeItem(STUDIO_RECOVERY_KEY);
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBe(candidate);
  });
  it('rejects wrong source and changes to the reviewed legacy bytes',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_KEY,raw);
    const l=locks();
    expect(await importLegacyRecoveryCandidate(raw,{...source,fingerprint:'cd'.repeat(32)},l.manager)).toEqual({status:'invalid'});
    expect(l.request).not.toHaveBeenCalled();
    localStorage.setItem(STUDIO_RECOVERY_KEY,raw+' ');
    expect(await importLegacyRecoveryCandidate(raw,source,l.manager)).toEqual({status:'legacy-changed'});
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBeNull();
  });
  it('never overwrites an occupied candidate or falls back without a lock',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_KEY,raw);
    const l=locks();
    expect(await importLegacyRecoveryCandidate(raw,source,null)).toEqual({status:'unsupported'});
    expect(await importLegacyRecoveryCandidate(raw,source,locks(false).manager)).toEqual({status:'busy'});
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBeNull();
    localStorage.setItem(STUDIO_RECOVERY_CANDIDATE_KEY,'existing');
    expect(await importLegacyRecoveryCandidate(raw,source,l.manager)).toEqual({status:'occupied'});
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBe('existing');
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe(raw);
  });
  it('does not copy when editor consent expires before the lock callback',async()=>{
    localStorage.setItem(STUDIO_RECOVERY_KEY,raw);
    let current=true;
    const request=vi.fn(async (_name:string,_options:LockOptions,callback:(lock:Lock|null)=>unknown)=>{
      current=false;
      return callback({name:STUDIO_RECOVERY_CANDIDATE_LOCK,mode:'exclusive'} as Lock);
    });
    const manager={request} as unknown as LockManager;
    const storage={getItem:vi.fn((key:string)=>localStorage.getItem(key)),setItem:vi.fn()};
    expect(await importLegacyRecoveryCandidate(raw,source,manager,storage,()=>current)).toEqual({status:'cancelled'});
    expect(request).toHaveBeenCalledTimes(1);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem(STUDIO_RECOVERY_KEY)).toBe(raw);
    expect(localStorage.getItem(STUDIO_RECOVERY_CANDIDATE_KEY)).toBeNull();
  });
  it('preserves the original on candidate quota failure',async()=>{
    const storage={getItem:(key:string)=>key===STUDIO_RECOVERY_KEY?raw:null,
      setItem:vi.fn(()=>{throw new DOMException('Synthetic quota failure','QuotaExceededError');})};
    await expect(importLegacyRecoveryCandidate(raw,source,locks().manager,storage)).rejects.toThrow('Synthetic quota failure');
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(storage.setItem.mock.calls[0]).toEqual([STUDIO_RECOVERY_CANDIDATE_KEY,expect.any(String)]);
    expect(storage.getItem(STUDIO_RECOVERY_KEY)).toBe(raw);
  });
});
