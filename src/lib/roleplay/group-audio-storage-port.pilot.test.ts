// @vitest-environment node
import { createHash,randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createClient } from '@supabase/supabase-js';
import { describe,it,expect } from 'vitest';
import { prepareGroupCreationIdentity,type GroupCreationIntent } from './group-creation-contract';
import { claimGroupCreation } from './group-creation-ledger';
import { writeGroupAudioSlotOnce,recoverGroupAudioSlot } from './group-audio-write-fence';
import { verifyGroupAudioBatch } from './group-audio-verification';
import { createGroupAudioStoragePort } from './group-audio-storage-port';
import { groupAudioBatchPath } from './group-audio-batch-path';

const local='http://127.0.0.1:54321';
const origin='https://synthetic-group-storage.invalid';
const bucket='roleplay-audio-private';
const enabled=process.env.ROLEPLAY_ISOLATED_STORAGE_PILOT==='true'&&
  process.env.CI==='true'&&process.env.GITHUB_ACTIONS==='true'&&
  !!process.env.ROLEPLAY_LOCAL_STATUS_FILE&&process.env.NODE_ENV!=='production';
function assert(value:unknown,message:string):asserts value{
  if(!value) throw new Error(message);
}
function wav(){
  const b=Buffer.alloc(16044);
  b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);
  b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(16000,40);
  return new Uint8Array(b);
}
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

describe.skipIf(!enabled)('isolated group Storage transport with real Prisma and Supabase',()=>{
  it('writes exactly once, recovers lost acknowledgement, rejects overwrite and does not recycle an absent object',async()=>{
    const status=JSON.parse(await readFile(process.env.ROLEPLAY_LOCAL_STATUS_FILE!,'utf8')) as Record<string,unknown>;
    assert(status.API_URL===local||status.API_URL==='http://localhost:54321','local API required');
    assert(typeof status.DB_URL==='string'&&typeof status.SERVICE_ROLE_KEY==='string','local status incomplete');
    const dbUrl=new URL(status.DB_URL);
    assert(['postgres:','postgresql:'].includes(dbUrl.protocol)&&['127.0.0.1','localhost'].includes(dbUrl.hostname)&&
      dbUrl.port==='54322'&&dbUrl.pathname==='/postgres'&&dbUrl.username==='postgres'&&!dbUrl.search&&!dbUrl.hash,'local database required');
    dbUrl.hostname='127.0.0.1';
    const config={connectionString:dbUrl.toString(),connectionTimeoutMillis:5000,statement_timeout:20000,ssl:false as const};
    const setup=new Client(config);
    const db1=new PrismaClient({adapter:new PrismaPg({...config,max:1})});
    const db2=new PrismaClient({adapter:new PrismaPg({...config,max:1})});
    try{
      await setup.connect();
      const fresh=await setup.query<{ok:boolean}>("SELECT current_database()='postgres' AND to_regclass('public.roleplay_group_creation_requests') IS NULL AND to_regclass('public.roleplay_group_audio_write_claims') IS NULL AS ok");
      assert(fresh.rows[0]?.ok,'local database not fresh');
      for(const name of ['roleplay-group-creation-requests.sql','roleplay-group-audio-write-claims.sql']){
        const sql=(await readFile(resolve(process.cwd(),'docs/operations/staged-sql',name),'utf8')).trimEnd();
        expect(sql.split('\n').filter(line=>line==='BEGIN;')).toHaveLength(1);
        expect(sql.split('\n').filter(line=>line==='ROLLBACK;')).toHaveLength(1);
        expect(sql.endsWith('ROLLBACK;')).toBe(true);
        await setup.query(sql.slice(0,-'ROLLBACK;'.length)+'COMMIT;');
      }
      const storage=createClient(local,status.SERVICE_ROLE_KEY,{
        auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
        global:{fetch:(input,init)=>{
          const url=new URL(input instanceof Request?input.url:String(input));
          assert(url.origin===local,'nonlocal SDK request refused');
          return fetch(input,{...init,redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(20_000),...(init?.signal?[init.signal]:[])])});
        }},
      }).storage;
      const buckets=await storage.listBuckets();
      assert(!buckets.error&&buckets.data?.length===0,'unexpected local buckets');
      // Private fixture exercises authenticated transport, NOT the current
      // publisher's public URL delivery; no clinical content is involved.
      const created=await storage.createBucket(bucket,{public:false,fileSizeLimit:15*1024*1024,allowedMimeTypes:['audio/mpeg','audio/wav','audio/webm','audio/mp4']});
      assert(!created.error,'local bucket creation failed');
      const metadata=await storage.getBucket(bucket);
      assert(!metadata.error&&metadata.data?.public===false,'local bucket not private');
      const api=storage.from(bucket),bytes=wav();
      const intent:GroupCreationIntent={recipientType:'selected-candidates',recipientIds:[1],projectPart:null,
        content:{requiresBilingualOpening:false,libraryFingerprint:null,
          scenarios:[{title:'Synthetic group audio',durationLimitSec:60,scriptPrompt:null}],
          audios:[{mime:'audio/wav',sizeBytes:bytes.length,sha256:digest(bytes)}]}};
      async function fixture(){
        const identity=prepareGroupCreationIdentity('ci-group-storage',randomUUID(),intent);
        const claim=await claimGroupCreation(db1,identity);
        assert(claim.kind==='CLAIMED','fixture claim failed');
        return {identity,intent,claimToken:claim.claimToken,storageOrigin:origin};
      }
      let posts=0,gets=0,successfulPosts=0;
      // Test-only translation of the exact synthetic HTTPS origin to the
      // local HTTP stack. No TLS claim; no external network or redirects.
      const network:typeof fetch=async(input,init)=>{
        const url=new URL(input instanceof Request?input.url:String(input));
        if(url.origin===origin&&url.pathname==='/storage/v1/bucket/'+bucket&&!url.search&&!url.hash){
          assert(init?.method==='GET'&&init.redirect==='error','invalid metadata request');
          return fetch(local+url.pathname,{...init,redirect:'error'});
        }
        assert(url.origin===origin&&/^\/storage\/v1\/object\/(?:authenticated\/)?roleplay-audio-private\/base\/bulk-[0-9a-f-]{36}\/0\.wav$/.test(url.pathname)&&!url.search&&!url.hash,'unexpected fixture request');
        assert(init?.redirect==='error','redirect policy absent');
        if(init?.method==='POST'){
          posts++;
          assert(new Headers(init.headers).get('x-upsert')==='false','overwrite allowed');
        }else if(init?.method==='GET') gets++;
        else throw new Error('unexpected method');
        const result=await fetch(local+url.pathname,{...init,redirect:'error'});
        if(init.method==='POST'&&result.ok){
          successfulPosts++;
          // Discard the successful provider response to exercise recovery.
          await result.body?.cancel();
          throw new Error('synthetic lost acknowledgement after actual upload');
        }
        return result;
      };
      const f=await fixture(),cfg={origin,serviceRoleKey:status.SERVICE_ROLE_KEY};
      const port1=createGroupAudioStoragePort(cfg,f,network);
      const port2=createGroupAudioStoragePort(cfg,f,network);
      const result=await Promise.allSettled([
        writeGroupAudioSlotOnce(db1,port1,f,0,bytes),
        writeGroupAudioSlotOnce(db2,port2,f,0,bytes),
      ]);
      expect(result.some(r=>r.status==='fulfilled')).toBe(true);
      expect(posts).toBe(1);expect(successfulPosts).toBe(1);
      const path=groupAudioBatchPath(f.identity,f.claimToken)+'/0.wav';
      expect(await recoverGroupAudioSlot(db2,{read:port2.read},f,0)).toMatchObject({path,sha256:digest(bytes),sizeBytes:bytes.length});
      expect(await verifyGroupAudioBatch(db2,{read:port2.read},f)).toHaveLength(1);
      expect(posts).toBe(1);
      // Provider duplicate behavior, independently of the application fence.
      const changed=bytes.slice();changed[44]=1;
      const overwrite=await api.upload(path,changed,{upsert:false,contentType:'audio/wav',cacheControl:'0'});
      expect(Boolean(overwrite.error)).toBe(true);
      const read=await api.download(path);
      assert(!read.error&&read.data,'local download failed');
      expect(digest(new Uint8Array(await read.data.arrayBuffer()))).toBe(digest(bytes));
      const signed=await api.createSignedUrl(path,60);
      assert(!signed.error&&signed.data?.signedUrl,'local private signing failed');
      const signedUrl=new URL(signed.data.signedUrl);
      assert(signedUrl.origin===local&&signedUrl.pathname==='/storage/v1/object/sign/'+bucket+'/'+path&&signedUrl.searchParams.has('token'),'invalid local signed URL');
      const signedResponse=await fetch(signedUrl,{redirect:'error',signal:AbortSignal.timeout(10000)});
      expect(signedResponse.status).toBe(200);
      expect(digest(new Uint8Array(await signedResponse.arrayBuffer()))).toBe(digest(bytes));
      const anonymous=await fetch(local+'/storage/v1/object/public/'+bucket+'/'+path,{redirect:'error',signal:AbortSignal.timeout(10000)});
      expect(anonymous.ok).toBe(false);
      await anonymous.body?.cancel();
      // The fence may survive an interruption before provider I/O. Neither
      // duplicate attempt nor read-only recovery may send another POST.
      const g=await fixture();
      let interrupted=0;
      const interruptedNetwork:typeof fetch=async(input,init)=>{
        if(init?.method==='POST'){interrupted++;throw new Error('synthetic pre-network failure');}
        return network(input,init);
      };
      const interruptedPort=createGroupAudioStoragePort(cfg,g,interruptedNetwork);
      await expect(writeGroupAudioSlotOnce(db1,interruptedPort,g,0,bytes)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
      const before=gets;
      await expect(writeGroupAudioSlotOnce(db2,createGroupAudioStoragePort(cfg,g,network),g,0,bytes)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
      await expect(recoverGroupAudioSlot(db2,{read:interruptedPort.read},g,0)).rejects.toMatchObject({code:'AUDIO_UNVERIFIED'});
      expect(interrupted).toBe(1);expect(posts).toBe(1);expect(gets).toBeGreaterThan(before);
      const fences=await setup.query<{n:number}>('SELECT count(*)::int AS n FROM public.roleplay_group_audio_write_claims');
      expect(fences.rows[0]?.n).toBe(2);
    }finally{
      await Promise.allSettled([db1.$disconnect(),db2.$disconnect(),setup.end()]);
    }
  },120_000);
});
