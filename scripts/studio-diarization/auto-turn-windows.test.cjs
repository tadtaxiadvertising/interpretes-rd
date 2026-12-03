'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {detectWindows,decodeMono}=require('./auto-turn-windows.cjs');
test('decodes signed PCM without discarding negative samples',()=>{
 const b=Buffer.alloc(50);b.write('RIFF');b.writeUInt32LE(42,4);b.write('WAVE',8);b.write('fmt ',12);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(6,40);b.writeInt16LE(-32768,44);b.writeInt16LE(0,46);b.writeInt16LE(16384,48);
 assert.deepEqual(Array.from(decodeMono(b)),[-1,0,0.5]);
 assert.throws(()=>decodeMono(b.subarray(0,49)));
});
test('keeps short and long windows pending instead of assigning roles',()=>{
 const r=detectWindows(new Float32Array(16000*40),()=>[{start:0,end:.8},{start:1,end:3},{start:4,end:39}],0.3);
 assert.deepEqual(r.accepted,[{start:1,end:3}]);
 assert.deepEqual(r.review,[{start:0,end:.8},{start:4,end:39}]);
});
test('rejects unsupported thresholds and potentially truncated results',()=>{
 assert.throws(()=>detectWindows(new Float32Array(16000),()=>[],0.15));
 assert.throws(()=>detectWindows(new Float32Array(16000),()=>Array(100).fill({start:0,end:1}),0.2));
});
