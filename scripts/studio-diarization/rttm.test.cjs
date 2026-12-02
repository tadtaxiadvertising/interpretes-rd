'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {toRttm}=require('./rttm.cjs');
test('keeps recurrent groups and overlaps; output contains no source identities',()=>{
  const text=toRttm([{start:2,end:3,speaker:40},{start:0,end:2,speaker:7},{start:1.5,end:2.4,speaker:40},{start:4,end:5,speaker:7}],5);
  assert.deepEqual(text.trim().split('\n'),[
    'SPEAKER studio 1 0.000 2.000 <NA> <NA> voice_1 <NA> <NA>',
    'SPEAKER studio 1 1.500 0.900 <NA> <NA> voice_2 <NA> <NA>',
    'SPEAKER studio 1 2.000 1.000 <NA> <NA> voice_2 <NA> <NA>',
    'SPEAKER studio 1 4.000 1.000 <NA> <NA> voice_1 <NA> <NA>',
  ]);
});
test('clamps small frame tail overshoot',()=>{
  assert.match(toRttm([{start:0,end:2.01,speaker:0}],2),/0.000 2.000/);
});
test('rejects empty, invalid or excessive time metadata',()=>{
  for(const segments of [[],[{start:-1,end:1,speaker:0}],[{start:0,end:5,speaker:0}],[{start:0,end:1,speaker:'private'}],[{start:0,end:0.0001,speaker:0}]]){
    assert.throws(()=>toRttm(segments,2));
  }
});
test('does not accept unbounded speaker count',()=>{
  assert.throws(()=>toRttm(Array.from({length:21},(_,speaker)=>({start:0,end:1,speaker})),2));
});
