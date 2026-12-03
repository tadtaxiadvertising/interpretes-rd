// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { alignAcousticGroups, assignAcousticGroupRole, parseLocalRttm, pendingAcousticSelection } from './acoustic-groups';
const row=(start:number,duration:number,id:string,recording='fixture')=>'SPEAKER '+recording+' 1 '+start+' '+duration+' <NA> <NA> '+id+' <NA> <NA>';
const cue=(start:number,end:number,text:string,speaker:string|null=null)=>({start,end,text,speaker});
describe('local diarization metadata',()=>{
  it('anonymizes recurring voices across languages and preserves original text/times',()=>{
    const intervals=parseLocalRttm([row(0,2,'voice-a'),row(2,2,'voice-b'),row(4,2,'voice-c'),row(6,2,'voice-b')].join('\n'),8);
    const source=[cue(0,2,'Hello'),cue(2,4,'Hola'),cue(4,6,'Sí'),cue(6,8,'Yes')];
    const result=alignAcousticGroups(source,intervals);
    expect(result.assigned).toBe(4);
    expect(result.cues.map(c=>c.acousticGroup)).toEqual(['speaker 1','speaker 2','speaker 3','speaker 2']);
    expect(result.cues.map(({acousticGroup:_,...c})=>c)).toEqual(source);
    const roles=assignAcousticGroupRole(result.cues,'speaker 2','Intérprete');
    expect(roles.changed).toEqual([1,3]);
    expect(roles.cues.map(c=>c.speaker)).toEqual([null,'Intérprete',null,'Intérprete']);
  });
  it('does not attribute a mixed, overlapping or mostly uncovered cue',()=>{
    const intervals=parseLocalRttm([row(0,3,'a'),row(2,2,'b')].join('\n'),10);
    const result=alignAcousticGroups([cue(0,4,'mixed'),cue(5,8,'gap')],intervals);
    expect(result.assigned).toBe(0);
    expect(result.unresolved).toBe(2);
    expect(result.cues.map(c=>c.acousticReview)).toEqual(['multiple-groups','insufficient-coverage']);
    expect(result.cues.map(c=>c.text)).toEqual(['mixed','gap']);
    expect(result.cues.every(c=>c.speaker===null)).toBe(true);
  });
  it('does not double count overlapping intervals of one group or overwrite labels',()=>{
    const intervals=parseLocalRttm([row(0,1,'a'),row(0.5,1,'a')].join('\n'),4);
    const result=alignAcousticGroups([cue(0,2,'partial'),cue(0,1,'known','Cliente (en)')],intervals);
    expect(result.assigned).toBe(0);
    expect(result.preserved).toBe(1);
  });
  it('does not propagate a group into a contradictory reviewed role',()=>{
    const existing=[{...cue(0,2,'Hello','Cliente (en)'),acousticGroup:'speaker 1'},
      {...cue(2,4,'Hola'),acousticGroup:'speaker 1'}];
    expect(assignAcousticGroupRole(existing,'speaker 1','Intérprete').changed).toEqual([]);
  });
  it('blocks only selected unresolved cues that will actually be applied',()=>{
    const pending=[{...cue(0,2,'a','Cliente (en)'),acousticReview:'multiple-groups' as const},
      {...cue(2,4,'b','Intérprete (es)'),acousticReview:'insufficient-coverage' as const},cue(4,6,'c')];
    expect(pendingAcousticSelection(pending,[0,1,2,0,-1,99],true)).toEqual([0]);
    expect(pendingAcousticSelection(pending,[0,1,2],false)).toEqual([0,1]);
    expect(pendingAcousticSelection(pending,[2],false)).toEqual([]);
  });
  it('rejects other recordings, malformed or out-of-range times',()=>{
    expect(()=>parseLocalRttm(row(0,2,'a')+'\n'+row(2,1,'b','other'),4)).toThrow();
    expect(()=>parseLocalRttm(row(0,5,'a'),4)).toThrow();
    expect(()=>parseLocalRttm('invalid',4)).toThrow();
  });
});
