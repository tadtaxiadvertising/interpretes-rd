import 'server-only';
import { validGroqCredential } from './credential-crypto';

const MODELS = ['whisper-large-v3-turbo','whisper-large-v3','openai/gpt-oss-20b','openai/gpt-oss-120b'] as const;
export type GroqProbeResult =
  | { status:'accepted'; models: (typeof MODELS)[number][] }
  | { status:'invalid_credential'|'forbidden'|'rate_limited'|'unavailable'|'invalid_response'|'blocked'|'unauthorized' };

// Fixed endpoint; no prompts, files, caller URL or inference requests.
export async function probeGroqModels(secret:string, fetcher:typeof fetch=fetch):Promise<GroqProbeResult> {
  if(!validGroqCredential(secret)) return {status:'invalid_credential'};
  try {
    const response=await fetcher('https://api.groq.com/openai/v1/models',{
      method:'GET',headers:{Authorization:'Bearer '+secret,Accept:'application/json'},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10_000),
    });
    if(!response.ok){
      await response.body?.cancel().catch(()=>undefined);
      return {status:response.status===401?'invalid_credential':response.status===403?'forbidden':response.status===429?'rate_limited':'unavailable'};
    }
    const reader=response.body?.getReader();
    if(!reader) return {status:'invalid_response'};
    const decoder=new TextDecoder();
    let body='',bytes=0;
    try {
      while(true){
        const {done,value}=await reader.read();
        if(done)break;
        bytes+=value.byteLength;
        if(bytes>256_000){await reader.cancel();return {status:'invalid_response'};}
        body+=decoder.decode(value,{stream:true});
      }
      body+=decoder.decode();
    } finally {reader.releaseLock();}
    const parsed=JSON.parse(body);
    if(parsed?.object!=='list'||!Array.isArray(parsed.data)) return {status:'invalid_response'};
    const models=MODELS.filter(id=>parsed.data.some((item:unknown)=>{
      if(!item||typeof item!=='object')return false;
      const row=item as Record<string,unknown>;
      return row.id===id&&row.active!==false;
    }));
    return {status:'accepted',models};
  } catch {return {status:'unavailable'};}
}
