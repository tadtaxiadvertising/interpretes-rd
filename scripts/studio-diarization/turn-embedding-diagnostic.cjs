'use strict';
// Diagnostic only: use known clean reference boundaries, never role/language
// labels, to test whether a speaker model separates individual turns.
const { readFileSync, statSync, writeFileSync }=require('node:fs');
const { resolve }=require('node:path');
const { createRequire }=require('node:module');
const { inspectMonoPcm }=require('./wav.cjs');
const { toRttm }=require('./rttm.cjs');

function normalize(values){
  const x=Array.from(values);
  if(!x.length||x.length>4096||!x.every(Number.isFinite))throw Error('invalid_embedding');
  const norm=Math.hypot(...x);
  if(norm<1e-9)throw Error('empty_embedding');
  return x.map(v=>v/norm);
}
function distance(a,b){
  if(a.length!==b.length)throw Error('embedding_dimension');
  return Math.max(0,Math.min(2,1-a.reduce((s,v,i)=>s+v*b[i],0)));
}
// Complete linkage prevents a chain of intermediate embeddings from joining
// two clearly dissimilar voices. Deterministic ties and no known speaker count.
function cluster(vectors,threshold){
  if(!Number.isFinite(threshold)||threshold<0||threshold>2||!vectors.length||vectors.length>100)throw Error('cluster_bounds');
  let groups=vectors.map((_,i)=>[i]);
  const d=vectors.map((a,i)=>vectors.map((b,j)=>i===j?0:distance(a,b)));
  while(groups.length>1){
    let best=Infinity, pair=null;
    for(let i=0;i<groups.length;i++)for(let j=i+1;j<groups.length;j++){
      let score=0;
      for(const a of groups[i])for(const b of groups[j])score=Math.max(score,d[a][b]);
      if(score<best){best=score;pair=[i,j];}
    }
    if(!pair||best>threshold)break;
    const [i,j]=pair;groups[i].push(...groups[j]);groups.splice(j,1);
  }
  const labels=new Array(vectors.length);
  groups.forEach((g,k)=>g.forEach(i=>{labels[i]=k;}));
  return labels;
}
function extractWindows(raw,duration){
  if(!Array.isArray(raw)||!raw.length||raw.length>100)throw Error('window_count');
  return raw.map(({start,end})=>{
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>duration||end-start<1||end-start>30)throw Error('window_bounds');
    return {start,end};
  });
}
function run(args){
  if(args.length!==5)throw Error('usage: WAV WINDOW_JSON MODEL ENGINE_DIR OUTPUT_PREFIX');
  const [wav,windows,model,engine,prefix]=args.map(x=>resolve(x));
  if(statSync(wav).size>10_000_000||statSync(windows).size>100_000||statSync(model).size>100_000_000)throw Error('file_bounds');
  const n=inspectMonoPcm(readFileSync(wav));
  const sherpa=createRequire(resolve(engine,'package.json'))('sherpa-onnx-node');
  const wave=sherpa.readWave(wav);
  if(wave.sampleRate!==16000||wave.samples.length!==n)throw Error('audio_format');
  const turns=extractWindows(JSON.parse(readFileSync(windows,'utf8')),n/16000);
  const extractor=new sherpa.SpeakerEmbeddingExtractor({model,numThreads:1,debug:false});
  const vectors=turns.map(({start,end})=>{
    const stream=extractor.createStream();
    stream.acceptWaveform({sampleRate:16000,samples:wave.samples.slice(Math.round(start*16000),Math.round(end*16000))});
    return normalize(extractor.compute(stream));
  });
  for(const threshold of [0.15,0.25,0.35,0.45,0.55,0.65]){
    const labels=cluster(vectors,threshold);
    const count=new Set(labels).size;
    // Too many clusters is a rejected candidate, not a truncated prediction.
    if(count>20){console.log(JSON.stringify({threshold,count,rejected:true}));continue;}
    writeFileSync(prefix+'.'+threshold+'.rttm',toRttm(turns.map((t,i)=>({...t,speaker:labels[i]})),n/16000),{flag:'wx',mode:0o600});
    console.log(JSON.stringify({threshold,count}));
  }
}
if(require.main===module){try{run(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={normalize,distance,cluster,extractWindows};
