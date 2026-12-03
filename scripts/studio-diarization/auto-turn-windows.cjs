'use strict';
// Laboratory only: compute speech-like windows from WAV, without reference
// annotations. A window is NOT proof that a single person spoke.
const {readFileSync,statSync,writeFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {inspectMonoPcm}=require('./wav.cjs');
function decodeMono(bytes){
  const count=inspectMonoPcm(bytes);
  for(let offset=12;offset+8<=bytes.length;){
    const length=bytes.readUInt32LE(offset+4);
    if(bytes.toString('ascii',offset,offset+4)==='data'){
      const pcm=new Float32Array(count);
      for(let i=0;i<count;i++)pcm[i]=bytes.readInt16LE(offset+8+2*i)/32768;
      return pcm;
    }
    offset+=8+length+(length%2);
  }
  throw Error('audio_format');
}
function detectWindows(samples,detectLocalSpeech,minSilence){
  if(![0.2,0.3,0.4].includes(minSilence))throw Error('silence_parameter');
  const windows=detectLocalSpeech([samples],16000,{minSilenceDurationSec:minSilence,minSpeechDurationSec:0.5,preRollSec:0.04,postRollSec:0.04});
  if(windows.length>=100)throw Error('window_limit_reached');
  const accepted=[],review=[];
  for(const {start,end} of windows){
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>samples.length/16000)throw Error('window_bounds');
    (end-start>=1&&end-start<=30?accepted:review).push({start,end});
  }
  return {accepted,review};
}
function run(args){
  if(args.length!==4)throw Error('usage: WAV OUTPUT_JSON VAD_MODULE MIN_SILENCE');
  const [wav,out,vad,param]=args;
  if(statSync(wav).size>10_000_000)throw Error('file_bounds');
  const pcm=decodeMono(readFileSync(wav));
  const {detectLocalSpeech}=require(resolve(vad));
  const {accepted,review}=detectWindows(pcm,detectLocalSpeech,Number(param));
  writeFileSync(out,JSON.stringify(accepted),{flag:'wx',mode:0o600});
  console.log(JSON.stringify({detected:accepted.length+review.length,eligible:accepted.length,needs_review:review.length,excluded_seconds:review.reduce((n,r)=>n+r.end-r.start,0),review}));
}
if(require.main===module){try{run(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={decodeMono,detectWindows};
