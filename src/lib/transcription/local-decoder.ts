import 'server-only';
import { spawn } from 'node:child_process';
import { createWriteStream, openAsBlob } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import ffmpegPath from 'ffmpeg-static';
import { TranscriptionError } from './groq';
import { PCM_SAMPLE_RATE, PCM_BYTES_PER_SAMPLE, planTranscriptionChunks, type ChunkPlan } from './chunk-plan';

const FORMATS = {mp3:'mp3',wav:'wav',m4a:'mov',mp4:'mov',ogg:'ogg',flac:'flac',webm:'matroska'} as const;
export type LocalAudioFormat = keyof typeof FORMATS;
const MAX_INPUT_BYTES=64*1024*1024;
const MAX_PCM_BYTES=7200*PCM_SAMPLE_RATE*PCM_BYTES_PER_SAMPLE;
const TIMEOUT_MS=180_000;
let active=false;

type DecodedAudio={pcm:Blob;plan:ChunkPlan};

// The callback must finish using the file-backed PCM before returning.
// No paths or URLs from callers, no network protocols, no provider calls.
export async function withDecodedTranscriptionAudio<T>(
  audio:Blob, format:LocalAudioFormat, consume:(decoded:DecodedAudio)=>Promise<T>,
  signal?:AbortSignal,
):Promise<T>{
  if(!ffmpegPath||!Object.hasOwn(FORMATS,format)||audio.size<1||audio.size>MAX_INPUT_BYTES||signal?.aborted)
    throw new TranscriptionError('invalid_decode_input');
  if(active)throw new TranscriptionError('decoder_busy');
  active=true;
  let directory:string|undefined;
  try{
    directory=await mkdtemp(join(tmpdir(),'ird-transcription-'));
    const output=join(directory,'normalized.pcm');
    const input=Buffer.from(await audio.arrayBuffer());
    if(signal?.aborted)throw new TranscriptionError('decode_cancelled');
    const child=spawn(ffmpegPath,[
      '-hide_banner','-loglevel','error','-nostdin','-xerror',
      '-protocol_whitelist','pipe','-threads','1','-f',FORMATS[format],'-i','pipe:0',
      '-map','0:a:0','-vn','-sn','-dn','-ac','1','-ar',String(PCM_SAMPLE_RATE),
      '-c:a','pcm_s16le','-f','s16le','pipe:1',
    ],{stdio:'pipe'});
    let bytes=0,stopped=false,overflow=false;
    const abort=()=>{stopped=true;child.kill('SIGKILL');};
    const timer=setTimeout(abort,TIMEOUT_MS);
    signal?.addEventListener('abort',abort,{once:true});
    const exit=new Promise<boolean>(resolve=>{
      child.once('error',()=>resolve(false));
      child.once('close',code=>resolve(code===0));
    });
    const bounded=new Transform({transform(chunk:Buffer,_encoding,callback){
      bytes+=chunk.length;
      if(bytes>MAX_PCM_BYTES){overflow=true;callback(new Error('output_limit'));return;}
      callback(null,chunk);
    }});
    child.stderr.resume();
    child.stdin.on('error',()=>{/* decoder exit determines outcome */});
    if(signal?.aborted)abort();
    const writing=pipeline(child.stdout,bounded,createWriteStream(output,{flags:'wx',mode:0o600}))
      .then(()=>true,()=>{abort();return false;});
    child.stdin.end(input);
    let decoded=false;
    try{
      const [ok,written]=await Promise.all([exit,writing]);
      decoded=ok&&written&&!stopped&&!signal?.aborted;
    }finally{
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
    }
    if(overflow)throw new TranscriptionError('decoded_duration_limit');
    if(!decoded||bytes<PCM_BYTES_PER_SAMPLE||bytes%PCM_BYTES_PER_SAMPLE!==0)
      throw new TranscriptionError('audio_decode_failed');
    const pcm=await openAsBlob(output);
    if(pcm.size!==bytes)throw new TranscriptionError('decoded_size_mismatch');
    return await consume({pcm,plan:planTranscriptionChunks(bytes/PCM_BYTES_PER_SAMPLE)});
  }finally{
    try{if(directory)await rm(directory,{recursive:true,force:true});}
    finally{active=false;}
  }
}
