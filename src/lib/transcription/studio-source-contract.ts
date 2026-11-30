import {TranscriptionError} from './groq';
import type {LocalAudioFormat} from './local-decoder';
export const STUDIO_TRANSCRIPTION_BUCKET='transcription-studio-private';
export const STUDIO_SOURCE_MAX_BYTES=32*1024*1024;
export const STUDIO_SOURCE_MIME={mp3:'audio/mpeg',wav:'audio/wav',flac:'audio/flac',ogg:'audio/ogg',webm:'audio/webm',mp4:'audio/mp4',m4a:'audio/mp4'} as const;
const allowedMimes=new Set<string>(Object.values(STUDIO_SOURCE_MIME));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export type StudioSource={id:string;format:LocalAudioFormat;byte_count:number;sha256:string};
export function validStudioBucket(value:unknown):boolean{
  if(!value||typeof value!=='object')return false;
  const b=value as Record<string,unknown>;
  return b.id===STUDIO_TRANSCRIPTION_BUCKET&&b.name===STUDIO_TRANSCRIPTION_BUCKET&&b.public===false&&
    b.file_size_limit===STUDIO_SOURCE_MAX_BYTES&&Array.isArray(b.allowed_mime_types)&&
    b.allowed_mime_types.length===allowedMimes.size&&new Set(b.allowed_mime_types).size===allowedMimes.size&&
    b.allowed_mime_types.every((x:unknown)=>typeof x==='string'&&allowedMimes.has(x));
}
export function studioSourcePath(source:StudioSource):string{
  if(!uuid.test(source.id)||!Object.hasOwn(STUDIO_SOURCE_MIME,source.format)||!Number.isSafeInteger(source.byte_count)||
    source.byte_count<1||source.byte_count>STUDIO_SOURCE_MAX_BYTES||! /^[a-f0-9]{64}$/.test(source.sha256))
    throw new TranscriptionError('invalid_studio_source');
  return 'synthetic/'+source.id+'/'+source.sha256+'.'+source.format;
}

