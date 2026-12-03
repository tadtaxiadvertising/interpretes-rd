'use strict';
// Laboratory only. No reference timestamps, roles, or text are read by inference.
// A discrepancy between halves is a review signal, NOT overlap detection.
const {readFileSync,statSync,writeFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {createRequire}=require('node:module');
const {decodeMono,detectWindows}=require('./auto-turn-windows.cjs');
const {normalize,distance,cluster}=require('./turn-embedding-diagnostic.cjs');
const {toRttm}=require('./rttm.cjs');

function candidateWindows(samples,detector,profile){
  if(profile==='baseline')return detectWindows(samples,detector,0.3);
  if(!['sensitive','moderate'].includes(profile))throw Error('profile');
  const raw=detector([samples],16000,{thresholdRms:profile==='sensitive'?0.012:0.02,
    minSilenceDurationSec:0.3,minSpeechDurationSec:0.35,preRollSec:0.10,postRollSec:0.10});
  if(raw.length>=100)throw Error('window_limit_reached');
  const duration=samples.length/16000;
  const windows=raw.map(({start,end})=>({start,end}));
  for(let i=0;i<windows.length;i++){
    const w=windows[i];
    if(!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end>duration||w.end<=w.start||
      (i&&w.start<windows[i-1].start))throw Error('window_bounds');
  }
  // Padding cannot create duplicate speaker-time between neighboring windows.
  for(let i=1;i<windows.length;i++){
    const a=windows[i-1],b=windows[i];
    if(a.end>b.start){
      const middle=(a.end+b.start)/2;
      if(middle<=a.start||middle>=b.end)throw Error('window_overlap');
      a.end=middle;b.start=middle;
    }
  }
  return {accepted:windows.filter(w=>w.end-w.start>=1&&w.end-w.start<=30),
    review:windows.filter(w=>w.end-w.start<1||w.end-w.start>30)};
}
function acousticReview(samples,window,embed){
  // Shorter windows have insufficient independent context for this heuristic.
  if(window.end-window.start<2.4)return {suspect:false,checked:false};
  const a=Math.round(window.start*16000), b=Math.round(window.end*16000), mid=Math.floor((a+b)/2);
  const score=distance(embed(samples.slice(a,mid)),embed(samples.slice(mid,b)));
  return {suspect:score>0.55,checked:true,score};
}
function run(args){
  if(args.length!==6)throw Error('usage: WAV VAD MODEL ENGINE OUTPUT_PREFIX PROFILE');
  const [wav,vad,model,engine,prefix]=args.slice(0,5).map(x=>resolve(x)),profile=args[5];
  if(statSync(wav).size>10_000_000||statSync(model).size>100_000_000)throw Error('file_bounds');
  const samples=decodeMono(readFileSync(wav)),duration=samples.length/16000;
  const {detectLocalSpeech}=require(vad);
  const {accepted,review}=candidateWindows(samples,detectLocalSpeech,profile);
  const sherpa=createRequire(resolve(engine,'package.json'))('sherpa-onnx-node');
  const extractor=new sherpa.SpeakerEmbeddingExtractor({model,numThreads:1,debug:false});
  const embed=pcm=>{
    const stream=extractor.createStream();
    stream.acceptWaveform({sampleRate:16000,samples:pcm});
    return normalize(extractor.compute(stream));
  };
  const rows=accepted.map(w=>({...w,vector:embed(samples.slice(Math.round(w.start*16000),Math.round(w.end*16000))),
    ...acousticReview(samples,w,embed)}));
  console.log(JSON.stringify({profile,accepted:rows.length,shortOrLong:review.length,
    checked:rows.filter(x=>x.checked).length,suspected:rows.filter(x=>x.suspect).length,
    reviewSeconds:review.reduce((s,w)=>s+w.end-w.start,0),
    suspectSeconds:rows.filter(x=>x.suspect).reduce((s,w)=>s+w.end-w.start,0)}));
  for(const mode of ['all','guarded']){
    const use=mode==='all'?rows:rows.filter(w=>!w.suspect);
    const labels=use.length?cluster(use.map(w=>w.vector),0.45):[];
    if(new Set(labels).size>20)throw Error('too_many_groups');
    const path=prefix+'.'+mode+'.rttm';
    // Empty predictions count as missed speech; never skip or hide them.
    const rttm=use.length?toRttm(use.map((w,i)=>({start:w.start,end:w.end,speaker:labels[i]})),duration):'';
    writeFileSync(path,rttm,{flag:'wx',mode:0o600});
    console.log(JSON.stringify({mode,windows:use.length,groups:new Set(labels).size}));
  }
}
if(require.main===module){try{run(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={candidateWindows,acousticReview};
