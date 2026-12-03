'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {scanChanges,partition}=require('./speaker-change.cjs');
test('same voice yields no proposed split',()=>{
 const w={start:0,end:4},a=new Float32Array(64000);
 const scores=scanChanges(a,w,()=>[1,0]);
 assert.equal(scores.length,5);
 assert.deepEqual(partition(w,scores,.55).windows,[w]);
});
test('detects a change without a silence and preserves the full interval',()=>{
 const w={start:0,end:4},a=new Float32Array(64000);a.fill(1,32000);
 const embed=x=>{let mean=x.reduce((s,v)=>s+v,0)/x.length;const u=[1-mean,mean],n=Math.hypot(...u);return u.map(v=>v/n);};
 const result=partition(w,scanChanges(a,w,embed),.55);
 assert.deepEqual(result.windows,[{start:0,end:2},{start:2,end:4}]);
 assert.equal(result.changes[0].score,1);
});
test('suppresses nearby peaks and never creates sub-context fragments',()=>{
 const result=partition({start:0,end:5},[{at:1.2,score:.8},{at:1.6,score:.2},{at:2,score:.9},{at:2.4,score:.2},{at:3.6,score:.8}],.65);
 assert.deepEqual(result.windows,[{start:0,end:2},{start:2,end:3.6},{start:3.6,end:5}]);
 assert.ok(result.windows.every(w=>w.end-w.start>=1.2-1e-8));
});
test('rejects invalid bounds and unsupported threshold; short window is unchanged',()=>{
 assert.throws(()=>scanChanges(new Float32Array(16000),{start:0,end:2},()=>[1]));
 assert.throws(()=>partition({start:0,end:2},[],.4));
 assert.deepEqual(partition({start:0,end:2},scanChanges(new Float32Array(32000),{start:0,end:2},()=>{throw Error('unexpected inference');}),.55).windows,[{start:0,end:2}]);
});
