import 'server-only';
import { TranscriptionError } from './groq';
import { PCM_SAMPLE_RATE,PCM_BYTES_PER_SAMPLE,validateChunkPlan,type ChunkPlan } from './chunk-plan';

function header(samples:number):ArrayBuffer{
  const bytes=samples*PCM_BYTES_PER_SAMPLE;
  const buffer=new ArrayBuffer(44);
  const view=new DataView(buffer);
  function tag(offset:number,value:string){for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));}
  tag(0,'RIFF');view.setUint32(4,36+bytes,true);tag(8,'WAVE');
  tag(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);
  view.setUint16(22,1,true);view.setUint32(24,PCM_SAMPLE_RATE,true);
  view.setUint32(28,PCM_SAMPLE_RATE*PCM_BYTES_PER_SAMPLE,true);
  view.setUint16(32,PCM_BYTES_PER_SAMPLE,true);view.setUint16(34,16,true);
  tag(36,'data');view.setUint32(40,bytes,true);
  return buffer;
}

// Trusted, normalized signed little-endian PCM16 mono from a local decoder.
// This does not accept arbitrary WAV/container headers or client duration.
export function createTranscriptionWavChunk(pcm:Blob,plan:ChunkPlan,index:number){
  validateChunkPlan(plan);
  if(pcm.size!==plan.totalSamples*PCM_BYTES_PER_SAMPLE||!Number.isSafeInteger(index)||index<0||index>=plan.chunks.length)
    throw new TranscriptionError('invalid_chunk_source');
  const chunk=plan.chunks[index];
  const samples=chunk.endSample-chunk.startSample;
  const audio=new Blob([header(samples),pcm.slice(chunk.startSample*PCM_BYTES_PER_SAMPLE,chunk.endSample*PCM_BYTES_PER_SAMPLE)],{type:'audio/wav'});
  if(audio.size>25_000_000)throw new TranscriptionError('invalid_chunk_size');
  return {audio,filename:'chunk-'+String(index+1).padStart(3,'0')+'.wav',audioSeconds:samples/PCM_SAMPLE_RATE};
}
