import { TranscriptionError } from './groq';

export const PCM_SAMPLE_RATE=16000;
export const PCM_BYTES_PER_SAMPLE=2;
const MAX_SAMPLES=7200*PCM_SAMPLE_RATE;
const MAX_CHUNK_SECONDS=600;
export type AudioChunk={index:number;startSample:number;endSample:number};
export type ChunkPlan={sampleRate:typeof PCM_SAMPLE_RATE;totalSamples:number;chunks:AudioChunk[]};

// Input duration is derived from normalized PCM samples, not browser metadata.
// Do not overlap chunks or remove repeated speech heuristically.
export function planTranscriptionChunks(totalSamples:number,chunkSeconds=300):ChunkPlan{
  if(!Number.isSafeInteger(totalSamples)||totalSamples<1||totalSamples>MAX_SAMPLES||
     !Number.isSafeInteger(chunkSeconds)||chunkSeconds<30||chunkSeconds>MAX_CHUNK_SECONDS)
    throw new TranscriptionError('invalid_chunk_plan');
  const step=chunkSeconds*PCM_SAMPLE_RATE;
  const chunks:AudioChunk[]=[];
  for(let startSample=0;startSample<totalSamples;startSample+=step){
    chunks.push({index:chunks.length,startSample,endSample:Math.min(startSample+step,totalSamples)});
  }
  return {sampleRate:PCM_SAMPLE_RATE,totalSamples,chunks};
}
export function validateChunkPlan(plan:ChunkPlan){
  if(plan.sampleRate!==PCM_SAMPLE_RATE||!Number.isSafeInteger(plan.totalSamples)||plan.totalSamples<1||plan.totalSamples>MAX_SAMPLES||
     !Array.isArray(plan.chunks)||plan.chunks.length<1||plan.chunks.length>240)throw new TranscriptionError('invalid_chunk_plan');
  let cursor=0;
  for(const [index,chunk] of plan.chunks.entries()){
    if(chunk.index!==index||chunk.startSample!==cursor||!Number.isSafeInteger(chunk.endSample)||chunk.endSample<=cursor||
       chunk.endSample>plan.totalSamples||chunk.endSample-cursor>MAX_CHUNK_SECONDS*PCM_SAMPLE_RATE)
      throw new TranscriptionError('invalid_chunk_plan');
    cursor=chunk.endSample;
  }
  if(cursor!==plan.totalSamples)throw new TranscriptionError('invalid_chunk_plan');
}
