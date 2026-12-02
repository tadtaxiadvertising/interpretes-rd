'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalize,distance,cluster,extractWindows}=require('./turn-embedding-diagnostic.cjs');
test('cosine distances are invariant to scale',()=>assert.ok(distance(normalize([2,1]),normalize([4,2]))<1e-9));
test('groups identical recurring voices without using order',()=>assert.deepEqual(cluster([[1,0],[0,1],[1,0]],0.1),[0,1,0]));
test('complete linkage does not chain two dissimilar endpoints',()=>{
  const vectors=[[1,0],normalize([1,1]),[0,1]];
  const labels=cluster(vectors,0.4);assert.notEqual(labels[0],labels[2]);
});
test('rejects invalid vectors, windows and thresholds',()=>{
  for(const v of [[0,0],[NaN,1],[]])assert.throws(()=>normalize(v));
  assert.throws(()=>cluster([[1,0]],NaN));
  assert.throws(()=>extractWindows([{start:0,end:0.1}],5));
});
test('window extraction discards labels and text',()=>assert.deepEqual(extractWindows([{start:1,end:3,role:'interpreter',language:'es',text:'private'}],5),[{start:1,end:3}]));
