// Executed through stdin by the freshly built CI worker image only.
// Uses the actual compiled worker, pg, Supabase SDK (inside worker), FFmpeg.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import pg from 'pg';
import ffmpeg from 'ffmpeg-static';

const joint=process.env.CI_API_WORKER_JOINT==='true';
const password=joint?'postgres':'ci-loopback-only';
const url='postgresql://postgres:'+password+'@127.0.0.1:5432/interpreters_e2e';
const storage='http://127.0.0.1:18081';
const key='ci-synthetic-storage-key-not-production';
assert.equal(process.env.CI,'true');
assert.equal(process.env.CI_WORKER_RUNTIME,'true');
assert.equal(process.env.DATABASE_URL,url);
assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL,storage);
assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY,key);
assert.ok(process.getuid()>0);
assert.ok(Object.values(networkInterfaces()).flat().every(x=>x.internal));
const db=new pg.Client({host:'127.0.0.1',port:5432,user:'postgres',
  password,database:'interpreters_e2e',ssl:false,connectionTimeoutMillis:5000,statement_timeout:5000});
const source=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','sine=frequency=440:duration=0.3',
  '-c:a','libopus','-f','webm','pipe:1'],{timeout:10000,maxBuffer:1024*1024});
assert.equal(source.status,0);
assert.ok(source.stdout.length>100);
const objects=new Map();
let reads=0,writes=0,unexpected=0;
const server=createServer(async(req,res)=>{
  try{
    const path=req.url??'';
    if(req.headers.authorization!=='Bearer '+key||req.headers.apikey!==key){
      unexpected++;res.writeHead(403).end();return;
    }
    if(req.method==='GET'&&['/storage/v1/object/authenticated/roleplay-audio/ci/source.webm',
      '/storage/v1/object/roleplay-audio/ci/source.webm'].includes(path)){
      reads++;
      if(joint){
        // Hold the real SDK download until a successful authenticated API
        // request has observed this in-flight operation in PostgreSQL.
        assert.equal((await db.query("UPDATE public.ci_runtime_barrier SET phase='DOWNLOADING' WHERE singleton=true AND phase='WAITING'")).rowCount,1);
        const deadline=Date.now()+45000;
        let released=false;
        while(Date.now()<deadline){
          const phase=(await db.query("SELECT phase FROM public.ci_runtime_barrier WHERE singleton=true")).rows[0]?.phase;
          if(phase==='RELEASED'){released=true;break;}
          await delay(100);
        }
        assert.ok(released,'Authenticated API did not release synthetic download');
      }
      res.writeHead(200,{'content-type':'audio/webm'}).end(source.stdout);return;
    }
    if(req.method==='POST'&&/^\/storage\/v1\/object\/roleplay-audio\/ci\/source\.[a-f0-9-]{36}\.mp3$/.test(path)){
      assert.equal(req.headers['x-upsert'],'false');
      assert.equal(req.headers['content-type'],'audio/mpeg');
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;assert.ok(size<=1024*1024);chunks.push(chunk);}
      const name=path.slice('/storage/v1/object/roleplay-audio/'.length);
      assert.ok(!objects.has(name));
      objects.set(name,Buffer.concat(chunks));
      writes++;
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({Key:'roleplay-audio/'+name}));
      return;
    }
    unexpected++;res.writeHead(404,{'content-type':'application/json'}).end('{"message":"Synthetic route not supported"}');
  }catch{unexpected++;res.writeHead(400).end();}
});
let child;
try{
  await db.connect();
  const identity=(await db.query("SELECT current_database() AS name,host(inet_server_addr()) AS host")).rows[0];
  assert.deepEqual(identity,{name:'interpreters_e2e',host:'127.0.0.1'});
  assert.equal((await db.query("SELECT count(*)::int AS n FROM public.roleplay_audio_jobs")).rows[0].n,1);
  server.listen(18081,'127.0.0.1');
  await once(server,'listening');
  child=spawn(process.execPath,['/app/dist/roleplay-audio-worker.mjs'],{
    cwd:'/app',env:{CI:'true',NODE_ENV:'production',PATH:process.env.PATH,HOME:'/tmp',
      DATABASE_URL:url,NEXT_PUBLIC_SUPABASE_URL:storage,SUPABASE_SERVICE_ROLE_KEY:key,
      ROLEPLAY_AUDIO_WORKER_ID:'ci-runtime'},stdio:['ignore','pipe','pipe'],
  });
  // Drain output without exposing arbitrary worker diagnostics.
  child.stdout.resume();child.stderr.resume();
  const exited=once(child,'exit');
  const deadline=Date.now()+(joint?75000:45000);
  let row;
  while(Date.now()<deadline){
    assert.equal(child.exitCode,null,'Worker exited before completion');
    row=(await db.query(`SELECT j.status::text,j.attempts,j.locked_by,j.locked_at,j.completed_at,
      r.audio_status::text,r.processed_audio_path,r.processing_error FROM public.roleplay_audio_jobs j
      JOIN public.roleplay_responses r ON r.scenario_id=j.scenario_id WHERE j.id='ci-job'`)).rows[0];
    if(row?.status==='COMPLETED')break;
    if(row?.status==='FAILED'||row?.attempts>1)throw Error('Synthetic worker job failed');
    await delay(250);
  }
  assert.equal(row?.status,'COMPLETED');
  assert.equal(row.audio_status,'READY');
  assert.equal(row.attempts,1);
  assert.equal(row.locked_by,null);
  assert.equal(row.locked_at,null);
  assert.equal(row.processing_error,null);
  assert.ok(row.completed_at);
  assert.equal(reads,1);
  assert.equal(writes,1);
  assert.equal(unexpected,0);
  const output=objects.get(row.processed_audio_path);
  assert.ok(output?.length>100);
  const decoded=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-i','pipe:0','-f','null','-'],
    {input:output,timeout:10000,maxBuffer:1024*1024});
  assert.equal(decoded.status,0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.notifications')).rows[0].n,0);
  if(joint){
    assert.equal((await db.query("UPDATE public.ci_runtime_barrier SET phase='COMPLETED' WHERE singleton=true AND phase='RELEASED'")).rowCount,1);
    console.log('CI joint worker: authenticated API released in-flight download and MP3 was verified.');
  }
  child.kill('SIGTERM');
  const timer=setTimeout(()=>child.kill('SIGKILL'),10000);
  try{assert.deepEqual(await exited,[0,null]);}finally{clearTimeout(timer);}
  console.log('Isolated compiled worker runtime verified: loopback PostgreSQL, actual SDK HTTP storage, WebM to MP3, atomic completion and graceful shutdown.');
}finally{
  if(child&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  server.closeAllConnections();
  await new Promise(resolve=>server.close(()=>resolve()));
  await db.end();
}
