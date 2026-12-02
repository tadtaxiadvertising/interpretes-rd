// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { refineGroqTurns } from './turn-segmentation';
const original = [{start:0,end:3,text:'Good morning. Buenos días.'}];
const words = [
  {word:'Good',start:0.1,end:0.35},{word:'morning.',start:0.35,end:0.8},
  {word:'Buenos',start:1.6,end:2},{word:'días.',start:2,end:2.6},
];
describe('lossless word-timed editorial cuts',()=>{
  it('separates a bilingual block at an actual pause without inventing speaker labels',()=>{
    expect(refineGroqTurns(original,words)).toEqual([
      {start:0,end:0.8,text:'Good morning.'},{start:1.6,end:3,text:'Buenos días.'},
    ]);
  });
  it('preserves a short sentence with no pause',()=>{
    const s=[{start:0,end:1,text:'Good morning.'}];
    expect(refineGroqTurns(s,words.slice(0,2))).toEqual(s);
  });
  it('keeps source text when word alignment differs',()=>{
    expect(refineGroqTurns(original,words.map((w,i)=>i===2?{...w,word:'Hola'}:w))).toEqual(original);
  });
  it('keeps the original for absent, malformed or overlapping timestamps',()=>{
    expect(refineGroqTurns(original,undefined)).toEqual(original);
    expect(refineGroqTurns(original,[...words,{word:'extra',start:2,end:3}])).toEqual(original);
    expect(refineGroqTurns(original,[...words,{word:'extra',start:4,end:5}])).toEqual(original);
  });
  it('does not duplicate words across existing cue boundaries',()=>{
    const s=[{start:0,end:1,text:'Good morning.'},{start:1.5,end:3,text:'Buenos días.'}];
    expect(refineGroqTurns(s,words)).toEqual(s);
  });
});
