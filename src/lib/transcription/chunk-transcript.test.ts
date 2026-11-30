// @vitest-environment node
import { describe,expect,it } from 'vitest';
import { planTranscriptionChunks,validateChunkPlan,PCM_SAMPLE_RATE } from './chunk-plan';
import { createTranscriptionWavChunk } from './chunk-audio';
import { reconstructChunkTranscript } from './chunk-transcript';

describe('local transcription chunking',()=>{
  const plan=planTranscriptionChunks(30*PCM_SAMPLE_RATE+3,30);
  it('covers the source exactly without overlap or dropped samples',()=>{
    expect(plan.chunks).toEqual([{index:0,startSample:0,endSample:480000},{index:1,startSample:480000,endSample:480003}]);
    expect(planTranscriptionChunks(7200*PCM_SAMPLE_RATE).chunks).toHaveLength(24);
    expect(()=>planTranscriptionChunks(7200*PCM_SAMPLE_RATE+1)).toThrow('invalid_chunk_plan');
    expect(()=>validateChunkPlan({...plan,chunks:[{index:0,startSample:1,endSample:plan.totalSamples}]})).toThrow('invalid_chunk_plan');
  });
  it('creates valid PCM WAV headers and preserves the exact final samples',async()=>{
    const data=new Uint8Array(plan.totalSamples*2);
    data.set([1,2,3,4,5,6],data.length-6);
    const {audio,audioSeconds,filename}=createTranscriptionWavChunk(new Blob([data]),plan,1);
    const bytes=await audio.arrayBuffer();
    const view=new DataView(bytes);
    expect(new TextDecoder().decode(bytes.slice(0,4))).toBe('RIFF');
    expect(view.getUint32(4,true)).toBe(42);
    expect(view.getUint16(22,true)).toBe(1);
    expect(view.getUint32(24,true)).toBe(16000);
    expect(view.getUint16(34,true)).toBe(16);
    expect(view.getUint32(40,true)).toBe(6);
    expect([...new Uint8Array(bytes.slice(44))]).toEqual([1,2,3,4,5,6]);
    expect(audioSeconds).toBe(3/16000);
    expect(filename).toBe('chunk-002.wav');
  });
  it('rejects mismatched source length and invalid chunk index',()=>{
    expect(()=>createTranscriptionWavChunk(new Blob(['bad']),plan,0)).toThrow('invalid_chunk_source');
    expect(()=>createTranscriptionWavChunk(new Blob([new Uint8Array(plan.totalSamples*2)]),plan,2)).toThrow('invalid_chunk_source');
  });
  const full=planTranscriptionChunks(60*PCM_SAMPLE_RATE,30);
  const results=[{index:0,transcript:{text:'Sí',segments:[{start:28,end:29,text:'Sí'}]}},{index:1,transcript:{text:'Sí',segments:[{start:0,end:1,text:'Sí'}]}}];
  it('reconstructs out-of-order results and preserves repeated speech',()=>{
    expect(reconstructChunkTranscript(full,[results[1],results[0]])).toEqual({text:'Sí\nSí',segments:[{start:28,end:29,text:'Sí'},{start:30,end:31,text:'Sí'}],reviewBoundaries:[30]});
  });
  it('rejects incomplete or duplicate results',()=>{
    expect(()=>reconstructChunkTranscript(full,[results[0]])).toThrow('incomplete_chunk_results');
    expect(()=>reconstructChunkTranscript(full,[results[0],results[0]])).toThrow('invalid_chunk_results');
  });
  it('rejects untimed text and timestamps outside the chunk',()=>{
    expect(()=>reconstructChunkTranscript(full,[results[0],{index:1,transcript:{text:'Hola',segments:[]}}])).toThrow('invalid_chunk_transcript');
    expect(()=>reconstructChunkTranscript(full,[results[0],{index:1,transcript:{text:'Hola',segments:[{start:29,end:31,text:'Hola'}]}}])).toThrow('invalid_chunk_timestamp');
  });
});
