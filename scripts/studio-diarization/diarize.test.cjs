'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {spawnSync}=require('node:child_process');
const {inspectMonoPcm}=require('./wav.cjs');
function fixture(channels=1,rate=16000){
  const samples=16000*channels;
  const b=Buffer.alloc(44+samples*2);
  b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(channels,22);
  b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*channels*2,28);
  b.writeUInt16LE(channels*2,32);b.writeUInt16LE(16,34);
  b.write('data',36);b.writeUInt32LE(samples*2,40);return b;
}
test('accepts mono PCM and rejects stereo, wrong sample rate and truncation',()=>{
  assert.equal(inspectMonoPcm(fixture()),16000);
  for(const bytes of [fixture(2),fixture(1,8000),fixture().subarray(0,100)]){
    assert.throws(()=>inspectMonoPcm(bytes),/audio_format/);
  }
});
test('runs CLI contract with a simulated local engine, preserves groups and refuses overwrite',()=>{
  const dir=mkdtempSync(join(tmpdir(),'studio-diarization-test-'));
  try{
    const engine=join(dir,'node_modules','sherpa-onnx-node');
    mkdirSync(engine,{recursive:true});
    writeFileSync(join(engine,'index.js'),"exports.readWave=()=>({sampleRate:16000,samples:new Float32Array(16000)});exports.OfflineSpeakerDiarization=class{constructor(config){if(config.clustering.numClusters!==-1||config.segmentation.numThreads!==1)throw Error('config');this.sampleRate=16000;}process(samples){if(samples.length!==16000)throw Error('samples');return [{start:0,end:0.3,speaker:0},{start:0.3,end:0.7,speaker:1},{start:0.7,end:1,speaker:0}];}};");
    const audio=join(dir,'audio.wav'),a=join(dir,'a.onnx'),b=join(dir,'b.onnx'),out=join(dir,'result.rttm');
    writeFileSync(audio,fixture());writeFileSync(a,'fake');writeFileSync(b,'fake');
    const run=(...extra)=>spawnSync(process.execPath,[join(__dirname,'diarize.cjs'),audio,a,b,out,dir,...extra],{encoding:'utf8',timeout:10000});
    for(const args of [['-1','0'],['-1','NaN'],['3','0.35']]) assert.match(run(...args).stderr,/clustering_threshold/);
    assert.equal(run().status,0);
    const original=readFileSync(out,'utf8');
    assert.deepEqual(original.trim().split('\n').map(line=>line.split(' ')[7]),['voice_1','voice_2','voice_1']);
    assert.equal(run().status,1);assert.equal(readFileSync(out,'utf8'),original);
    writeFileSync(audio,fixture(2));assert.match(run().stderr,/audio_format/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
