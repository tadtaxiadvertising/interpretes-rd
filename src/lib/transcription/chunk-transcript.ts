import { TranscriptionError,type Transcript } from './groq';
import { validateChunkPlan,PCM_SAMPLE_RATE,type ChunkPlan } from './chunk-plan';

export type ChunkTranscript={index:number;transcript:Transcript};
export type ReconstructedTranscript=Transcript&{reviewBoundaries:number[]};

// Require every result exactly once; preserve original chunk text separately
// from the timed cues. Never invent timestamps for a text-only response.
export function reconstructChunkTranscript(plan:ChunkPlan,results:readonly ChunkTranscript[]):ReconstructedTranscript{
  validateChunkPlan(plan);
  if(results.length!==plan.chunks.length)throw new TranscriptionError('incomplete_chunk_results');
  const byIndex=new Map<number,Transcript>();
  for(const result of results){
    if(!Number.isSafeInteger(result.index)||result.index<0||result.index>=plan.chunks.length||byIndex.has(result.index))
      throw new TranscriptionError('invalid_chunk_results');
    byIndex.set(result.index,result.transcript);
  }
  const segments:Transcript['segments']=[];
  const texts:string[]=[];
  const reviewBoundaries:number[]=[];
  for(const chunk of plan.chunks){
    const result=byIndex.get(chunk.index)!;
    const offset=chunk.startSample/PCM_SAMPLE_RATE;
    const duration=(chunk.endSample-chunk.startSample)/PCM_SAMPLE_RATE;
    if(typeof result?.text!=='string'||!Array.isArray(result.segments)||result.segments.length>10000||
      (result.text.trim()&&!result.segments.length))throw new TranscriptionError('invalid_chunk_transcript');
    let previousStart=-1;
    for(const segment of result.segments){
      if(typeof segment?.text!=='string'||!segment.text.trim()||!Number.isFinite(segment.start)||
         !Number.isFinite(segment.end)||segment.start<0||segment.start<previousStart||
         segment.end<=segment.start||segment.end>duration+0.5||segment.start>=duration)
        throw new TranscriptionError('invalid_chunk_timestamp');
      const start=offset+segment.start,end=offset+Math.min(segment.end,duration);
      if(Math.round(end*1000)<=Math.round(start*1000))throw new TranscriptionError('invalid_chunk_timestamp');
      segments.push({start,end,text:segment.text});
      previousStart=segment.start;
    }
    texts.push(result.text);
    if(chunk.index>0)reviewBoundaries.push(offset);
  }
  return {text:texts.join('\n'),segments,reviewBoundaries};
}
