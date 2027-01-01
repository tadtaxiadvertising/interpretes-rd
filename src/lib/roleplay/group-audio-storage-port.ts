import 'server-only';
import { createHash } from 'node:crypto';
import { planGroupAudioVerification,type GroupAudioVerificationInput } from './group-audio-verification';
import type { GroupAudioWritePort } from './group-audio-write-fence';
import { ROLEPLAY_DIRECT_UPLOAD_MAX_TOTAL_BYTES } from './direct-upload-contract';
import { ROLEPLAY_PRIVATE_AUDIO_BUCKET,requirePrivateRoleplayAudioBucket } from './private-audio-bucket-readiness';

type Config={origin:string;serviceRoleKey:string};
type FetchPort=typeof fetch;

/** Experimental private transport only. Require fresh private bucket metadata
 * before object I/O; effective permissions and immutability still need audit.
 * Never expose this
 * factory or its privileged credentials via HTTP. The durable fence must
 * authorize each write; this port itself does not acquire a fence. */
export function createGroupAudioStoragePort(
  config:Config,input:GroupAudioVerificationInput,request:FetchPort=fetch,
):GroupAudioWritePort{
  const fail=()=>new Error('GROUP_STORAGE_UNAVAILABLE');
  let origin:URL;
  let planned:ReturnType<typeof planGroupAudioVerification>;
  try{
    origin=new URL(config.origin);
    if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||
      origin.search||origin.hash||new URL(input.storageOrigin).origin!==origin.origin||
      typeof config.serviceRoleKey!=='string'||!config.serviceRoleKey.trim()||
      /[\s\x00-\x1f\x7f]/.test(config.serviceRoleKey)) throw fail();
    planned=planGroupAudioVerification(input);
    if(planned.objects.reduce((sum,item)=>sum+item.sizeBytes,0)>ROLEPLAY_DIRECT_UPLOAD_MAX_TOTAL_BYTES) throw fail();
  }catch{throw fail();}
  const objects=new Map(planned.objects.map(item=>[item.path,item]));
  // Server secret keys are API keys, not Auth JWTs. Keep privileged access
  // on the API-key channel and never mint a synthetic Bearer identity.
  const headers={apikey:config.serviceRoleKey};
  const endpoint=(path:string,read:boolean)=>origin.origin+'/storage/v1/object/'+(read?'authenticated/':'') +ROLEPLAY_PRIVATE_AUDIO_BUCKET+'/'+path;
  const signalFor=(signal:AbortSignal)=>AbortSignal.any([signal,AbortSignal.timeout(60_000)]);
  const cancel=async(response:Response)=>{try{await response.body?.cancel();}catch{/* preserve failure */}};
  const requireReady=async(signal:AbortSignal)=>{
    await requirePrivateRoleplayAudioBucket({
      async getBucket(bucket){
        const response=await request(origin.origin+'/storage/v1/bucket/'+bucket,{
          method:'GET',headers,signal:signalFor(signal),redirect:'error',cache:'no-store',
        });
        if(response.status!==200){await cancel(response);throw fail();}
        // Bucket metadata is small; bound even an untrusted provider response.
        const reader=response.body?.getReader();
        if(!reader) throw fail();
        const chunks:Uint8Array[]=[];let total=0;
        try{
          for(;;){
            const {done,value}=await reader.read();
            if(done) break;
            total+=value.byteLength;
            if(total>16384) throw fail();
            chunks.push(value);
          }
          if(signal.aborted) throw fail();
          return {data:JSON.parse(Buffer.concat(chunks).toString('utf8')),error:null};
        }finally{
          await reader.cancel().catch(()=>{});
          reader.releaseLock();
        }
      },
    });
  };
  // Defense in depth within this port instance. Durable claims still protect
  // across processes. Even an interrupted call consumes this local attempt.
  const attempted=new Set<string>();
  return {
    async writeIfAbsent(path,bytes,mime,signal){
      try{
        const item=objects.get(path);
        if(!item||mime!==item.mime||signal.aborted||attempted.has(path)||
          !ArrayBuffer.isView(bytes)||Object.prototype.toString.call(bytes)!=='[object Uint8Array]'||
          bytes.byteLength!==item.sizeBytes) throw fail();
        const copy=new Uint8Array(bytes);
        if(createHash('sha256').update(copy).digest('hex')!==item.sha256) throw fail();
        attempted.add(path);
        await requireReady(signal);
        if(signal.aborted) throw fail();
        const form=new FormData();
        form.append('cacheControl','0');
        form.append('file',new Blob([copy],{type:mime}),'audio');
        const response=await request(endpoint(path,false),{
          method:'POST',headers:{...headers,'x-upsert':'false'},body:form,
          signal:signalFor(signal),redirect:'error',cache:'no-store',
        });
        await cancel(response);
        if((response.status!==200&&response.status!==201)||signal.aborted) throw fail();
      }catch{throw fail();}
    },
    async read(path,signal){
      try{
        const item=objects.get(path);
        if(!item||signal.aborted) throw fail();
        await requireReady(signal);
        if(signal.aborted) throw fail();
        const response=await request(endpoint(path,true),{
          method:'GET',headers:{...headers,'Accept-Encoding':'identity','Cache-Control':'no-cache'},
          signal:signalFor(signal),redirect:'error',cache:'no-store',
        });
        const length=response.headers.get('content-length');
        const encoding=response.headers.get('content-encoding');
        if(response.status!==200||!response.body||signal.aborted||
          (encoding!==null&&encoding!=='identity')||
          (length!==null&&(!/^\d+$/.test(length)||Number(length)!==item.sizeBytes))){
          await cancel(response);throw fail();
        }
        // The consumer must enforce the expected stream length and digest,
        // even when Content-Length is absent, then decode the same bytes.
        return response.body;
      }catch{throw fail();}
    },
  };
}
