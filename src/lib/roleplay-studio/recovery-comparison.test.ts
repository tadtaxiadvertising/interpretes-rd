import { describe, expect, it } from 'vitest';
import { createStudioRecovery } from './recovery';
import { compareStudioRecoveryCopies } from './recovery-comparison';

const source={size:300,fingerprint:'ab'.repeat(32),duration:10};
const turn={id:'a',title:'Consulta',start:0,end:1,scriptPrompt:'Interpreta',responseLimit:120,speakerRole:'doctor' as const,language:'en' as const};
const raw=createStudioRecovery(source.size,source.fingerprint,source.duration,[turn],new Set(['a']),'a',0);
const compare=(candidate:string)=>compareStudioRecoveryCopies(raw,candidate,source);

describe('validated recovery copy comparison',()=>{
  it('ignores unknown envelope fields and formatting differences',()=>{
    const copy=JSON.stringify({...JSON.parse(raw),unused:'not part of recovery'},null,2);
    expect(compare(copy)).toEqual({legacy:{cuts:1,confirmed:1,excluded:0,receipts:0},candidate:{cuts:1,confirmed:1,excluded:0,receipts:0},editorialDiffers:false,receiptsDiffer:false,playbackDiffers:false});
  });
  it('detects changed editorial content with identical counts',()=>{
    const copy=createStudioRecovery(source.size,source.fingerprint,source.duration,[{...turn,title:'Otra consulta'}],new Set(['a']),'a',0);
    const result=compare(copy);
    expect(result.legacy).toEqual(result.candidate);
    expect(result.editorialDiffers).toBe(true);
    expect(result.receiptsDiffer).toBe(false);
  });
  it('distinguishes receipt changes from playback and editorial changes',()=>{
    const copy=createStudioRecovery(source.size,source.fingerprint,source.duration,[turn],new Set(['a']),'a',0.5,[],[{key:'dd'.repeat(32),status:'unconfirmed'}]);
    expect(compare(copy)).toMatchObject({editorialDiffers:false,receiptsDiffer:true,playbackDiffers:true});
  });
  it('rejects malformed snapshots or a different recording instead of declaring equivalence',()=>{
    expect(()=>compare('{}')).toThrow();
    expect(()=>compare(createStudioRecovery(source.size,'cd'.repeat(32),source.duration,[turn],new Set(),'a',0))).toThrow();
  });
});
