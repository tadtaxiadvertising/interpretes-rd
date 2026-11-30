// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import ffmpegPath from 'ffmpeg-static';
import { withDecodedTranscriptionAudio } from './local-decoder';
import { createTranscriptionWavChunk } from './chunk-audio';
import { planTranscriptionChunks } from './chunk-plan';

function wave(){
  const samples=new Int16Array(16000);
  for(let i=0;i<samples.length;i++)samples[i]=Math.round(Math.sin(i*2*Math.PI*440/16000)*2000);
  return createTranscriptionWavChunk(new Blob([samples.buffer]),planTranscriptionChunks(samples.length),0).audio;
}
describe('local audio normalization',()=>{
  it('decodes synthetic WAV and preserves exact sample count',async()=>{
    const result=await withDecodedTranscriptionAudio(wave(),'wav',async({pcm,plan})=>{
      expect(pcm.size).toBe(32000);
      expect(plan.totalSamples).toBe(16000);
      return createTranscriptionWavChunk(pcm,plan,0).audioSeconds;
    });
    expect(result).toBe(1);
  },20000);
  it('decodes synthetic MP3 into bounded mono PCM',async()=>{
    if(!ffmpegPath)throw Error('FFmpeg required');
    const encoded=spawnSync(ffmpegPath,['-hide_banner','-loglevel','error','-f','lavfi','-i','sine=frequency=440:duration=1','-f','mp3','pipe:1'],{maxBuffer:1000000});
    expect(encoded.status).toBe(0);
    const audio=new Blob([Uint8Array.from(encoded.stdout)]);
    await withDecodedTranscriptionAudio(audio,'mp3',async({pcm,plan})=>{
      expect(plan.totalSamples/16000).toBeGreaterThan(0.9);
      expect(plan.totalSamples/16000).toBeLessThan(1.2);
      expect(pcm.size).toBe(plan.totalSamples*2);
    });
  },20000);
  it('rejects corrupt audio without invoking its consumer',async()=>{
    let called=false;
    await expect(withDecodedTranscriptionAudio(new Blob(['bad']),'mp3',async()=>{called=true;})).rejects.toMatchObject({code:'audio_decode_failed'});
    expect(called).toBe(false);
  },20000);
  it('rejects cancellation and invalid formats before decoding',async()=>{
    const controller=new AbortController();controller.abort();
    await expect(withDecodedTranscriptionAudio(wave(),'wav',async()=>{},controller.signal)).rejects.toMatchObject({code:'invalid_decode_input'});
    await expect(withDecodedTranscriptionAudio(wave(),'http' as never,async()=>{})).rejects.toMatchObject({code:'invalid_decode_input'});
  });
  it('prevents simultaneous decoding and releases the lock after a consumer failure',async()=>{
    await expect(withDecodedTranscriptionAudio(wave(),'wav',async()=>{
      await expect(withDecodedTranscriptionAudio(wave(),'wav',async()=>{})).rejects.toMatchObject({code:'decoder_busy'});
      throw Error('consumer fixture');
    })).rejects.toThrow('consumer fixture');
    expect(await withDecodedTranscriptionAudio(wave(),'wav',async({plan})=>plan.totalSamples)).toBe(16000);
  },20000);
});
