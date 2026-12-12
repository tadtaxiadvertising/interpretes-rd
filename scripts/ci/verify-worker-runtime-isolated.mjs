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
let crashedOwner=null, recoveredOwner=null, finalOwner=null, unconfirmedPath=null;
const server=createServer(async(req,res)=>{
  try{
    const path=req.url??'';
    if(req.headers.authorization!=='Bearer '+key||req.headers.apikey!==key){
      unexpected++;res.writeHead(403).end();return;
    }
    if(req.method==='GET'&&['/storage/v1/object/authenticated/roleplay-audio/ci/source.webm',
      '/storage/v1/object/roleplay-audio/ci/source.webm'].includes(path)){
      reads++;
      if(!joint){
        // First attempt is held before any bytes are returned. The supervisor
        // kills the real process while the committed lease is still owned.
        if(reads===1)return;
        assert.ok(reads===2||reads===3);
        const claim=(await db.query("SELECT status::text,attempts,locked_by FROM public.roleplay_audio_jobs WHERE id='ci-job'")).rows[0];
        assert.equal(claim.status,'PROCESSING');
        assert.equal(claim.attempts,reads);
        assert.ok(claim.locked_by&&claim.locked_by!==crashedOwner);
        if(reads===2)recoveredOwner=claim.locked_by;
        else {
          assert.ok(recoveredOwner&&claim.locked_by!==recoveredOwner);
          finalOwner=claim.locked_by;
        }
      }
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
      if(!joint&&writes===1){
        // Persist the whole MP3 in the fixture, but withhold the HTTP
        // acknowledgement. The worker cannot yet publish the DB result.
        unconfirmedPath=name;
        return;
      }
      assert.equal(writes,joint?1:2);
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({Key:'roleplay-audio/'+name}));
      return;
    }
    unexpected++;res.writeHead(404,{'content-type':'application/json'}).end('{"message":"Synthetic route not supported"}');
  }catch{unexpected++;res.writeHead(400).end();}
});
let child;
function startWorker(){
  const processChild=spawn(process.execPath,['/app/dist/roleplay-audio-worker.mjs'],{
    cwd:'/app',env:{CI:'true',NODE_ENV:'production',PATH:process.env.PATH,HOME:'/tmp',
      DATABASE_URL:url,NEXT_PUBLIC_SUPABASE_URL:storage,SUPABASE_SERVICE_ROLE_KEY:key,
      ROLEPLAY_AUDIO_WORKER_ID:'ci-runtime'},stdio:['ignore','pipe','pipe'],
  });
  processChild.stdout.resume();processChild.stderr.resume();
  return processChild;
}
try{
  await db.connect();
  const identity=(await db.query("SELECT current_database() AS name,host(inet_server_addr()) AS host")).rows[0];
  assert.deepEqual(identity,{name:'interpreters_e2e',host:'127.0.0.1'});
  assert.equal((await db.query("SELECT count(*)::int AS n FROM public.roleplay_audio_jobs")).rows[0].n,1);
  server.listen(18081,'127.0.0.1');
  await once(server,'listening');
  child=startWorker();
  let exited=once(child,'exit');
  if(!joint){
    const claimDeadline=Date.now()+20000;
    while(reads===0&&Date.now()<claimDeadline){
      assert.equal(child.exitCode,null);
      assert.equal(child.signalCode,null);
      await delay(100);
    }
    assert.equal(reads,1);
    const pending=async()=>(await db.query(`SELECT j.status::text,j.attempts,j.locked_by,
      j.locked_at IS NOT NULL AS locked,j.completed_at,r.audio_status::text,r.source_audio_path,
      r.processed_audio_path FROM public.roleplay_audio_jobs j JOIN public.roleplay_responses r
      ON r.scenario_id=j.scenario_id WHERE j.id='ci-job'`)).rows[0];
    const before=await pending();
    assert.equal(before.status,'PROCESSING');assert.equal(before.attempts,1);
    assert.equal(before.audio_status,'PROCESSING');assert.equal(before.locked,true);
    assert.equal(before.completed_at,null);assert.equal(before.processed_audio_path,null);
    assert.equal(before.source_audio_path,'ci/source.webm');
    assert.ok(before.locked_by?.startsWith('ci-runtime-'));
    crashedOwner=before.locked_by;
    assert.equal(writes,0);
    assert.equal(child.kill('SIGKILL'),true);
    assert.deepEqual(await exited,[null,'SIGKILL']);
    assert.deepEqual(await pending(),before);
    // Age only this exact synthetic lease after observing the process exit.
    // Keep the production five-minute threshold and claim code unchanged.
    assert.equal((await db.query("UPDATE public.roleplay_audio_jobs SET locked_at=now()-interval '6 minutes' WHERE id='ci-job' AND status='PROCESSING' AND attempts=1 AND locked_by=$1",[crashedOwner])).rowCount,1);
    child=startWorker();
    exited=once(child,'exit');
    console.log('CI worker crash: interrupted private download, preserved source and expired only synthetic lease.');
    const writeDeadline=Date.now()+45000;
    while(writes===0&&Date.now()<writeDeadline){
      assert.equal(child.exitCode,null);
      assert.equal(child.signalCode,null);
      await delay(100);
    }
    assert.equal(reads,2);assert.equal(writes,1);assert.equal(objects.size,1);
    assert.ok(unconfirmedPath&&recoveredOwner&&recoveredOwner!==crashedOwner);
    const unconfirmed=objects.get(unconfirmedPath);
    assert.ok(unconfirmed?.length>100);
    const snapshot=Buffer.from(unconfirmed);
    const afterWrite=await pending();
    assert.equal(afterWrite.status,'PROCESSING');assert.equal(afterWrite.attempts,2);
    assert.equal(afterWrite.locked_by,recoveredOwner);assert.equal(afterWrite.locked,true);
    assert.equal(afterWrite.audio_status,'PROCESSING');
    assert.equal(afterWrite.source_audio_path,'ci/source.webm');
    assert.equal(afterWrite.completed_at,null);assert.equal(afterWrite.processed_audio_path,null);
    assert.equal(child.kill('SIGKILL'),true);
    assert.deepEqual(await exited,[null,'SIGKILL']);
    assert.deepEqual(await pending(),afterWrite);
    assert.deepEqual(objects.get(unconfirmedPath),snapshot);
    assert.equal((await db.query("UPDATE public.roleplay_audio_jobs SET locked_at=now()-interval '6 minutes' WHERE id='ci-job' AND status='PROCESSING' AND attempts=2 AND locked_by=$1",[recoveredOwner])).rowCount,1);
    child=startWorker();
    exited=once(child,'exit');
    console.log('CI worker crash after storage: MP3 retained without database publication, synthetic lease expired.');
  }
  const expectedAttempts=joint?1:3;
  const deadline=Date.now()+(joint?75000:45000);
  let row;
  while(Date.now()<deadline){
    assert.equal(child.exitCode,null,'Worker exited before completion');
    assert.equal(child.signalCode,null,'Worker terminated before completion');
    row=(await db.query(`SELECT j.status::text,j.attempts,j.locked_by,j.locked_at,j.completed_at,
      r.audio_status::text,r.processed_audio_path,r.processing_error FROM public.roleplay_audio_jobs j
      JOIN public.roleplay_responses r ON r.scenario_id=j.scenario_id WHERE j.id='ci-job'`)).rows[0];
    if(row?.status==='COMPLETED')break;
    if(row?.status==='FAILED'||row?.attempts>expectedAttempts)throw Error('Synthetic worker job failed');
    await delay(250);
  }
  assert.equal(row?.status,'COMPLETED');
  assert.equal(row.audio_status,'READY');
  assert.equal(row.attempts,expectedAttempts);
  assert.equal(row.locked_by,null);
  assert.equal(row.locked_at,null);
  assert.equal(row.processing_error,null);
  assert.ok(row.completed_at);
  assert.equal(reads,expectedAttempts);
  if(!joint){
    assert.ok(recoveredOwner&&finalOwner&&new Set([crashedOwner,recoveredOwner,finalOwner]).size===3);
    assert.ok(unconfirmedPath&&row.processed_audio_path!==unconfirmedPath);
    assert.ok(objects.has(unconfirmedPath));
  }
  assert.equal(writes,joint?1:2);
  assert.equal(objects.size,writes);
  assert.equal(unexpected,0);
  const output=objects.get(row.processed_audio_path);
  assert.ok(output?.length>100);
  for(const bytes of objects.values()){
    assert.ok(bytes.length>100);
    const decoded=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-i','pipe:0','-f','null','-'],
      {input:bytes,timeout:10000,maxBuffer:1024*1024});
    assert.equal(decoded.status,0);
  }
  const references=(await db.query("SELECT source_audio_path,processed_audio_path,audio_status::text FROM public.roleplay_responses")).rows;
  assert.deepEqual(references,[{source_audio_path:'ci/source.webm',processed_audio_path:row.processed_audio_path,audio_status:'READY'}]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.notifications')).rows[0].n,0);
  if(joint){
    assert.equal((await db.query("UPDATE public.ci_runtime_barrier SET phase='COMPLETED' WHERE singleton=true AND phase='RELEASED'")).rowCount,1);
    console.log('CI joint worker: authenticated API released in-flight download and MP3 was verified.');
  }
  child.kill('SIGTERM');
  const timer=setTimeout(()=>child.kill('SIGKILL'),10000);
  try{assert.deepEqual(await exited,[0,null]);}finally{clearTimeout(timer);}
  if(!joint){
    console.log('CI worker crash recovery: three distinct owners, third attempt, two retained MP3 objects and only one READY reference verified.');
    // Review actual fixture paths and committed DB references with the same
    // read-only inventory functions used by the maintenance audit. The
    // standalone CI supervisor alone receives the reviewed TS source mount.
    const {summarizeRoleplayAudioInventory,summarizeRoleplayMp3Inventory}=
      await import('file:///app/ci-audio-inventory.ts');
    const responses=(await db.query('SELECT source_audio_path AS "sourceAudioPath", processed_audio_path AS "processedAudioPath" FROM public.roleplay_responses')).rows;
    const jobs=(await db.query('SELECT source_audio_path AS "sourceAudioPath" FROM public.roleplay_audio_jobs')).rows;
    assert.deepEqual(responses,[{sourceAudioPath:'ci/source.webm',processedAudioPath:row.processed_audio_path}]);
    assert.deepEqual(jobs,[{sourceAudioPath:'ci/source.webm'}]);
    const retained=new Map([['ci/source.webm',Buffer.from(source.stdout)],...Array.from(objects,([path,bytes])=>[path,Buffer.from(bytes)])]);
    const observedAt=Date.UTC(2026,0,1);
    const timestamp=new Date(observedAt).toISOString();
    // Age metadata is synthetic; the path identities come from actual
    // successful/ambiguous SDK writes, not invented MP3 names.
    const inventory=[...retained.keys()].map(path=>({path,createdAt:timestamp,updatedAt:timestamp}));
    const mp3Paths=[...objects.keys()];
    assert.deepEqual(summarizeRoleplayMp3Inventory(mp3Paths,responses,jobs),{
      scannedMp3Objects:2,referencedMp3Objects:1,unreferencedMp3Candidates:1,
    });
    assert.deepEqual(summarizeRoleplayAudioInventory(inventory,responses,jobs,observedAt),{
      scannedAudioObjects:3,referencedAudioObjects:2,unreferencedYoungerThan14Days:1,
      unreferencedUnknownAge:0,unreferencedOlderThan14Days:0,
    });
    const agedAt=observedAt+15*24*60*60*1000;
    assert.deepEqual(summarizeRoleplayAudioInventory(inventory,responses,jobs,agedAt),{
      scannedAudioObjects:3,referencedAudioObjects:2,unreferencedYoungerThan14Days:0,
      unreferencedUnknownAge:0,unreferencedOlderThan14Days:1,
    });
    const duplicate=inventory.find(entry=>entry.path===unconfirmedPath);
    assert.ok(duplicate);
    assert.deepEqual(summarizeRoleplayAudioInventory([...inventory,duplicate],responses,jobs,agedAt),{
      scannedAudioObjects:3,referencedAudioObjects:2,unreferencedYoungerThan14Days:0,
      unreferencedUnknownAge:1,unreferencedOlderThan14Days:0,
    });
    // The audit returns counts, not deletion authority; every byte and
    // committed reference remains unchanged after all three observations.
    assert.equal(objects.size,2);
    assert.deepEqual(source.stdout,retained.get('ci/source.webm'));
    for(const [path,bytes] of objects)assert.deepEqual(bytes,retained.get(path));
    assert.deepEqual((await db.query('SELECT source_audio_path AS "sourceAudioPath", processed_audio_path AS "processedAudioPath" FROM public.roleplay_responses')).rows,responses);
    assert.deepEqual((await db.query('SELECT source_audio_path AS "sourceAudioPath" FROM public.roleplay_audio_jobs')).rows,jobs);
    console.log('CI worker inventory: original and published MP3 referenced, unconfirmed MP3 classified by age, ambiguous listing downgraded; no objects modified.');
  }
  console.log('Isolated compiled worker runtime verified: loopback PostgreSQL, actual SDK HTTP storage, WebM to MP3, atomic completion and graceful shutdown.');
}finally{
  if(child&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  server.closeAllConnections();
  await new Promise(resolve=>server.close(()=>resolve()));
  await db.end();
}
