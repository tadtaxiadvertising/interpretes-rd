'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {candidateWindows,acousticReview}=require('./boundary-review.cjs');
test('bounds padded windows at shared midpoint without duplicate time',()=>{
 const r=candidateWindows(new Float32Array(64000),()=>[{start:0,end:2.1},{start:1.9,end:4}],'moderate');
 assert.deepEqual(r.accepted,[{start:0,end:2},{start:2,end:4}]);
});
test('retains short windows for review and fails closed on truncation',()=>{
 const a=new Float32Array(64000);
 assert.deepEqual(candidateWindows(a,()=>[{start:0,end:.8}],'sensitive').review,[{start:0,end:.8}]);
 assert.throws(()=>candidateWindows(a,()=>Array(100).fill({start:0,end:1}),'sensitive'));
 assert.throws(()=>candidateWindows(a,()=>[{start:0,end:5}],'moderate'));
 assert.throws(()=>candidateWindows(a,()=>[],'unsupported'));
});
test('compares independent halves without assigning a role or assuming overlap',()=>{
 const pcm=new Float32Array(64000);pcm.fill(1,32000);
 const embed=x=>x[0]===0?[1,0]:[0,1];
 assert.deepEqual(acousticReview(pcm,{start:0,end:4},embed),{suspect:true,checked:true,score:1});
 assert.deepEqual(acousticReview(pcm,{start:0,end:2},embed),{suspect:false,checked:false});
 assert.deepEqual(acousticReview(pcm,{start:0,end:4},()=>[1,0]),{suspect:false,checked:true,score:0});
});
