'use strict';
// Laboratory only. Detect candidate changes, not simultaneous speaker separation.
const {readFileSync,statSync,writeFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {createRequire}=require('node:module');
const {decodeMono}=require('./auto-turn-windows.cjs');
const {candidateWindows}=require('./boundary-review.cjs');
const {normalize,distance,cluster}=require('./turn-embedding-diagnostic.cjs');
const {toRttm}=require('./rttm.cjs');
const SR=16000, CONTEXT=19200, HOP=6400, MAX_EMBEDS=600;

function scanChanges(samples,w,embed){
  const start=Math.round(w.start*SR),end=Math.round(w.end*SR);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>samples.length||end<=start||end-start>30*SR)throw Error('window_bounds');
  const scores=[];
  for(let at=start+CONTEXT;at<=end-CONTEXT;at+=HOP){
    const left=embed(samples.slice(at-CONTEXT,at)),right=embed(samples.slice(at,at+CONTEXT));
    scores.push({at:at/SR,score:distance(left,right)});
  }
  return scores;
}
function partition(w,scores,threshold){
  if(![0.55,0.65].includes(threshold))throw Error('threshold');
  // Keep strongest local maxima first. Do not chain nearby peaks into short clips.
  const ranked=scores.filter((s,i)=>s.score>=threshold&&s.score>=(scores[i-1]?.score??-1)&&s.score>=(scores[i+1]?.score??-1))
    .sort((a,b)=>b.score-a.score||a.at-b.at);
  const chosen=[];
  for(const s of ranked){
    if(!Number.isFinite(s.at)||!Number.isFinite(s.score)||s.at-w.start<1.2-1e-8||w.end-s.at<1.2-1e-8)continue;
    if(chosen.every(c=>Math.abs(c.at-s.at)>=1.2-1e-8))chosen.push(s);
  }
  const boundaries=[w.start,...chosen.sort((a,b)=>a.at-b.at).map(s=>s.at),w.end];
  return {windows:boundaries.slice(1).map((end,i)=>({start:boundaries[i],end})),changes:chosen};
}
function run(args){
  if(args.length!==5)throw Error('usage: WAV VAD MODEL ENGINE PREFIX');
  const [wav,vad,model,engine,prefix]=args.map(x=>resolve(x));
  if(statSync(wav).size>10_000_000||statSync(model).size>100_000_000)throw Error('file_bounds');
  const samples=decodeMono(readFileSync(wav)),duration=samples.length/SR;
  const {detectLocalSpeech}=require(vad);
  const {accepted,review}=candidateWindows(samples,detectLocalSpeech,'baseline');
  const sherpa=createRequire(resolve(engine,'package.json'))('sherpa-onnx-node');
  const extractor=new sherpa.SpeakerEmbeddingExtractor({model,numThreads:1,debug:false});
  let calls=0;
  const embed=pcm=>{
    if(++calls>MAX_EMBEDS)throw Error('embedding_budget');
    const stream=extractor.createStream();
    stream.acceptWaveform({sampleRate:SR,samples:pcm});
    return normalize(extractor.compute(stream));
  };
  const scanned=accepted.map(w=>({w,scores:scanChanges(samples,w,embed)}));
  for(const mode of ['baseline','0.55','0.65']){
    const proposals=mode==='baseline'?scanned.map(({w})=>({windows:[w],changes:[]})):scanned.map(({w,scores})=>partition(w,scores,Number(mode)));
    const windows=proposals.flatMap(p=>p.windows);
    if(windows.length>100)throw Error('window_count');
    const vectors=windows.map(w=>embed(samples.slice(Math.round(w.start*SR),Math.round(w.end*SR))));
    const labels=vectors.length?cluster(vectors,0.45):[];
    const groups=new Set(labels).size;
    if(groups>20)throw Error('too_many_groups');
    writeFileSync(prefix+'.'+mode+'.rttm',windows.length?toRttm(windows.map((w,i)=>({...w,speaker:labels[i]})),duration):'',{flag:'wx',mode:0o600});
    console.log(JSON.stringify({mode,windows:windows.length,groups,changes:proposals.flatMap(p=>p.changes),pending:review.length,calls}));
  }
}
if(require.main===module){try{run(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={scanChanges,partition};
