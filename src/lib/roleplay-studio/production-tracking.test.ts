// @vitest-environment node
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { studioProductionKey, productionStatus, trackProductionTransfer, advanceProductionTransfer, restoreProductionReceipts, productionReceipts, protectedProductionBackupMatches } from './production-tracking';
import { STUDIO_MAX_EDITOR_SEGMENTS } from './draft';
import { STUDIO_RECOVERY_CANDIDATE_KEY } from './recovery-migration-candidate';
import { STUDIO_RECOVERY_KEY, createStudioRecovery, openStudioRecovery } from './recovery';

beforeAll(()=>vi.stubGlobal('crypto',webcrypto));
afterAll(()=>vi.unstubAllGlobals());
const turn={title:'Consulta',start:0,end:1,scriptPrompt:'Interpreta',responseLimit:120,speakerRole:'doctor' as const,language:'en' as const};
const source=()=>new File(['synthetic audio'],'source.wav',{type:'audio/wav'});

describe('advisory same-tab production tracking',()=>{
  it('does not read a source without Web Crypto digest support',async()=>{
    const file=source();
    const read=vi.spyOn(file,'slice');
    vi.stubGlobal('crypto',{});
    try {
      await expect(studioProductionKey(file,[turn],'wav')).rejects.toThrow(/HTTPS/);
      expect(read).not.toHaveBeenCalled();
    } finally { vi.stubGlobal('crypto',webcrypto); }
  });
  it('uses stable editorial identities across reselected sources, independent of internal IDs',async()=>{
    const first={...turn,id:'one'};
    const second={...turn,id:'two'};
    const key=await studioProductionKey(source(),[first],'wav');
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(await studioProductionKey(source(),[second],'wav')).toBe(key);
    expect(await studioProductionKey(source(),[{...turn,end:2}],'wav')).not.toBe(key);
    expect(await studioProductionKey(source(),[turn],'mp3')).not.toBe(key);
    expect(await studioProductionKey(new File(['other'],'source.wav'),[turn],'wav')).not.toBe(key);
  });
  it('distinguishes transfer, verification, an uncertain attempt and confirmed creation',async()=>{
    const key=await studioProductionKey(source(),[{...turn,title:'Status fixture'}],'wav');
    trackProductionTransfer('a',key);
    expect(productionStatus(key)).toBe('transferred');
    advanceProductionTransfer('wrong','created');
    expect(productionStatus(key)).toBe('transferred');
    advanceProductionTransfer('a','verified');
    expect(productionStatus(key)).toBe('verified');
    advanceProductionTransfer('a','unconfirmed');
    expect(productionStatus(key)).toBe('unconfirmed');
    trackProductionTransfer('b',key);
    advanceProductionTransfer('b','verified');
    expect(productionStatus(key)).toBe('unconfirmed');
    advanceProductionTransfer('a','created');
    expect(productionStatus(key)).toBe('unconfirmed');
    advanceProductionTransfer('b','created');
    expect(productionStatus(key)).toBe('created');
    trackProductionTransfer('c',key);
    advanceProductionTransfer('c','verified');
    expect(productionStatus(key)).toBe('created');
  });
  it('persists only durable receipts on the exact consented backup, without recreating deleted backups',()=>{
    const hash='ab'.repeat(32), key='22'.repeat(32), second='33'.repeat(32);
    const raw=createStudioRecovery(300,hash,120,[{...turn,id:'a'}],new Set(),undefined,0);
    const storage=new Map([[STUDIO_RECOVERY_KEY,raw]]);
    const setItem=vi.fn((name:string,value:string)=>{storage.set(name,value);});
    vi.stubGlobal('localStorage',{getItem:(name:string)=>storage.get(name)??null,setItem});
    trackProductionTransfer('persistent',key,raw);
    advanceProductionTransfer('persistent','verified');
    expect(setItem).not.toHaveBeenCalled();
    expect(advanceProductionTransfer('persistent','unconfirmed')).toBe('saved');
    expect(openStudioRecovery(storage.get(STUDIO_RECOVERY_KEY)!,300,hash,120).production).toEqual([{key,status:'unconfirmed'}]);
    expect(advanceProductionTransfer('persistent','created')).toBe('saved');
    expect(openStudioRecovery(storage.get(STUDIO_RECOVERY_KEY)!,300,hash,120).production).toEqual([{key,status:'created'}]);
    trackProductionTransfer('deleted',second,storage.get(STUDIO_RECOVERY_KEY));
    storage.delete(STUDIO_RECOVERY_KEY);
    expect(advanceProductionTransfer('deleted','unconfirmed')).toBe('backup-changed');
    expect(advanceProductionTransfer('deleted','created')).toBe('backup-changed');
    expect(storage.has(STUDIO_RECOVERY_KEY)).toBe(false);
    expect(productionStatus(second)).toBe('created');
    expect(setItem).toHaveBeenCalledTimes(2);
    storage.set(STUDIO_RECOVERY_KEY,raw);
    trackProductionTransfer('no-consent','44'.repeat(32));
    advanceProductionTransfer('no-consent','created');
    expect(storage.get(STUDIO_RECOVERY_KEY)).toBe(raw);
    expect(setItem).toHaveBeenCalledTimes(2);
  });
  it('preserves a competing snapshot arriving before the production receipt commit',()=>{
    const hash='ab'.repeat(32), key='ab'.repeat(31)+'cd';
    const raw=createStudioRecovery(300,hash,120,[{...turn,id:'a'}],new Set(),undefined,0);
    const newer=createStudioRecovery(300,hash,120,[{...turn,id:'a',title:'Newer edit'}],new Set(),undefined,0);
    const getItem=vi.fn().mockReturnValueOnce(raw).mockReturnValue(newer);
    const setItem=vi.fn();
    vi.stubGlobal('localStorage',{getItem,setItem});
    trackProductionTransfer('competing-receipt',key,raw);
    expect(advanceProductionTransfer('competing-receipt','unconfirmed')).toBe('backup-changed');
    expect(getItem).toHaveBeenCalledTimes(2);
    expect(advanceProductionTransfer('competing-receipt','created')).toBe('backup-changed');
    expect(setItem).not.toHaveBeenCalled();
    expect(productionStatus(key)).toBe('created');
  });
  it('does not re-arm a changed backup or rebind an active production reference',()=>{
    const hash='ab'.repeat(32), key='88'.repeat(32), other='99'.repeat(32);
    const raw=createStudioRecovery(300,hash,120,[{...turn,id:'a'}],new Set(),undefined,0);
    const storage=new Map([[STUDIO_RECOVERY_KEY,raw]]);
    const setItem=vi.fn((name:string,value:string)=>{storage.set(name,value);});
    vi.stubGlobal('localStorage',{getItem:(name:string)=>storage.get(name)??null,setItem});
    trackProductionTransfer('repeat-reference',key,raw);
    storage.delete(STUDIO_RECOVERY_KEY);
    expect(advanceProductionTransfer('repeat-reference','unconfirmed')).toBe('backup-changed');
    storage.set(STUDIO_RECOVERY_KEY,raw);
    trackProductionTransfer('repeat-reference',key,raw);
    expect(()=>trackProductionTransfer('repeat-reference',other,raw)).toThrow(/referencia de producción/);
    expect(productionStatus(other)).toBeUndefined();
    expect(advanceProductionTransfer('repeat-reference','created')).toBe('backup-changed');
    expect(productionStatus(key)).toBe('created');
    expect(storage.get(STUDIO_RECOVERY_KEY)).toBe(raw);
    expect(setItem).not.toHaveBeenCalled();
  });
  it('persists durable receipts exclusively through the supplied writer', () => {
    const hash='ab'.repeat(32), key='d1'.repeat(32);
    const raw=createStudioRecovery(300,hash,120,[{...turn,id:'a'}],new Set(),undefined,0);
    let stored=raw;
    const setItem=vi.fn();
    vi.stubGlobal('localStorage',{getItem:()=>stored,setItem});
    const commit=vi.fn((expected: string | null, replacement: string | null)=>{
      expect(expected).toBe(stored);
      stored=replacement!;
      return {status:'saved' as const};
    });
    trackProductionTransfer('leased-receipt',key,raw,commit);
    advanceProductionTransfer('leased-receipt','verified');
    expect(commit).not.toHaveBeenCalled();
    expect(advanceProductionTransfer('leased-receipt','unconfirmed')).toBe('saved');
    expect(advanceProductionTransfer('leased-receipt','created')).toBe('saved');
    expect(openStudioRecovery(stored,300,hash,120).production).toEqual([{key,status:'created'}]);
    expect(commit).toHaveBeenCalledTimes(2);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('never falls back or re-arms a released writer for the same transfer', () => {
    const hash='ab'.repeat(32), key='d2'.repeat(32);
    const raw=createStudioRecovery(300,hash,120,[{...turn,id:'a'}],new Set(),undefined,0);
    const setItem=vi.fn();
    vi.stubGlobal('localStorage',{getItem:()=>raw,setItem});
    const expired=vi.fn(()=>({status:'released' as const}));
    const replacement=vi.fn(()=>({status:'saved' as const}));
    trackProductionTransfer('released-receipt',key,raw,expired);
    expect(advanceProductionTransfer('released-receipt','unconfirmed')).toBe('backup-changed');
    trackProductionTransfer('released-receipt',key,raw,replacement);
    expect(advanceProductionTransfer('released-receipt','created')).toBe('backup-changed');
    expect(productionStatus(key)).toBe('created');
    expect(expired).toHaveBeenCalledTimes(1);
    expect(replacement).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it('invalidates an observed protected backup conflict permanently, even if the original bytes return', () => {
    const hash='ab'.repeat(32), key='d8'.repeat(32);
    const raw=createStudioRecovery(300,hash,120,[{...turn,id:'a'}],new Set(),undefined,0);
    let stored: string | null=raw;
    const commit=vi.fn(()=>({status:'saved' as const}));
    vi.stubGlobal('localStorage',{getItem:()=>stored});
    trackProductionTransfer('observed-conflict',key,raw,commit);
    expect(protectedProductionBackupMatches('unrelated')).toBe(false);
    expect(protectedProductionBackupMatches('observed-conflict')).toBe(true);
    stored=null;
    expect(protectedProductionBackupMatches('observed-conflict')).toBe(false);
    stored=raw;
    expect(protectedProductionBackupMatches('observed-conflict')).toBe(false);
    expect(advanceProductionTransfer('observed-conflict','created')).toBe('backup-changed');
    expect(productionStatus(key)).toBe('created');
    expect(commit).not.toHaveBeenCalled();
  });

  it('checks the latest protected receipt snapshot rather than the initial one', () => {
    const hash='ab'.repeat(32), key='d9'.repeat(32);
    let stored=createStudioRecovery(300,hash,120,[{...turn,id:'a'}],new Set(),undefined,0);
    const commit=vi.fn((expected:string|null,replacement:string|null)=>{
      expect(expected).toBe(stored);
      stored=replacement!;
      return {status:'saved' as const};
    });
    vi.stubGlobal('localStorage',{getItem:()=>stored});
    trackProductionTransfer('latest-protected',key,stored,commit);
    expect(advanceProductionTransfer('latest-protected','unconfirmed')).toBe('saved');
    expect(protectedProductionBackupMatches('latest-protected')).toBe(true);
    expect(advanceProductionTransfer('latest-protected','created')).toBe('saved');
    expect(protectedProductionBackupMatches('latest-protected')).toBe(true);
  });

  it('binds candidate receipts to V2 without reading or writing V1 or falling back', () => {
    const hash='ab'.repeat(32), key='de'.repeat(32);
    const raw=createStudioRecovery(300,hash,120,[{...turn,id:'a'}],new Set(),undefined,0);
    let candidate=raw;
    const getItem=vi.fn((slot:string)=>slot===STUDIO_RECOVERY_CANDIDATE_KEY?candidate:'legacy');
    const setItem=vi.fn();
    vi.stubGlobal('localStorage',{getItem,setItem});
    const commit=vi.fn((expected:string|null,replacement:string|null)=>{
      expect(expected).toBe(candidate);
      candidate=replacement!;
      return {status:'saved' as const};
    });
    expect(()=>trackProductionTransfer('candidate-no-writer',key,raw,undefined,STUDIO_RECOVERY_CANDIDATE_KEY)).toThrow(/escritor exclusivo/);
    trackProductionTransfer('candidate-receipt',key,raw,commit,STUDIO_RECOVERY_CANDIDATE_KEY);
    expect(()=>trackProductionTransfer('candidate-receipt',key,raw,commit)).toThrow(/referencia de producción/);
    expect(protectedProductionBackupMatches('candidate-receipt')).toBe(true);
    expect(advanceProductionTransfer('candidate-receipt','unconfirmed')).toBe('saved');
    expect(advanceProductionTransfer('candidate-receipt','created')).toBe('saved');
    expect(openStudioRecovery(candidate,300,hash,120).production).toEqual([{key,status:'created'}]);
    expect(getItem.mock.calls.every(([slot])=>slot===STUDIO_RECOVERY_CANDIDATE_KEY)).toBe(true);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('retains durable receipts across the expanded editorial capacity', () => {
    const receipts = Array.from({ length: STUDIO_MAX_EDITOR_SEGMENTS }, (_, index) => ({
      key: (index + 10000).toString(16).padStart(64, '0'),
      status: 'created' as const,
    }));
    restoreProductionReceipts(receipts);
    expect(productionReceipts(receipts.map(item => item.key))).toEqual(receipts);
    const next = { key: 'fe'.repeat(32), status: 'created' as const };
    restoreProductionReceipts([next]);
    expect(productionStatus(receipts[0].key)).toBeUndefined();
    expect(productionStatus(receipts[1].key)).toBe('created');
    expect(productionStatus(next.key)).toBe('created');
  });
  it('restores durable receipts without importing transient states or downgrading confirmation',()=>{
    const key='55'.repeat(32), other='66'.repeat(32);
    restoreProductionReceipts([{key,status:'created'},{key:other,status:'unconfirmed'}]);
    restoreProductionReceipts([{key,status:'unconfirmed'}]);
    expect(productionReceipts([key,other,'77'.repeat(32)])).toEqual([{key,status:'created'},{key:other,status:'unconfirmed'}]);
  });

});
