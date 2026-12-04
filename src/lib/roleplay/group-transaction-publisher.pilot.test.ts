// @vitest-environment node
import { createHash,randomUUID } from 'node:crypto';
import { recoverGroupAudioSlot,writeGroupAudioSlotOnce } from './group-audio-write-fence';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { describe,it,expect } from 'vitest';
import { prepareGroupCreationIdentity,type GroupCreationIntent } from './group-creation-contract';
import { claimGroupCreation } from './group-creation-ledger';
import { groupAudioBatchPath } from './group-audio-batch-path';
import { publishVerifiedGroupTransaction } from './group-transaction-publisher';
import { recoverGroupReceiptSnapshot } from './group-creation-evidence';

const enabled=process.env.ROLEPLAY_ISOLATED_GROUP_PUBLISHER==='true' &&
  process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true' && process.env.NODE_ENV!=='production';
// Never read DATABASE_URL, DIRECT_URL, Supabase credentials or application singleton.
const config={host:'127.0.0.1',port:55439,user:'postgres',password:'isolated-ci-fixture-only',
  database:'roleplay_group_publisher_test',ssl:false as const,connectionTimeoutMillis:5000,statement_timeout:20000};
const origin='https://fixture.invalid';
describe.skipIf(!enabled)('isolated real Prisma group publisher',()=>{
  it('commits one publication, recovers receipt, excludes occupied owners and rolls back a partial group',async()=>{
    const setup=new Client(config);
    const db1=new PrismaClient({adapter:new PrismaPg({...config,max:1})});
    const db2=new PrismaClient({adapter:new PrismaPg({...config,max:1})});
    try{
      await setup.connect();
      const fresh=await setup.query<{ok:boolean}>("SELECT current_database()='roleplay_group_publisher_test' AND to_regclass('public.roleplay_sessions') IS NULL AND to_regclass('public.roleplay_group_creation_requests') IS NULL AS ok");
      expect(fresh.rows[0]?.ok).toBe(true);
      await setup.query(await readFile(resolve(process.cwd(),'scripts/ci/fixtures/roleplay-group-publisher.sql'),'utf8'));
      for(const name of ['roleplay-sequential-registry.sql','roleplay-group-creation-requests.sql','roleplay-group-session-provenance.sql','roleplay-group-audio-write-claims.sql']){
        const sql=(await readFile(resolve(process.cwd(),'docs/operations/staged-sql',name),'utf8')).trimEnd();
        expect(sql.split('\n').filter(line=>line==='BEGIN;')).toHaveLength(1);
        expect(sql.split('\n').filter(line=>line==='ROLLBACK;')).toHaveLength(1);
        expect(sql.endsWith('ROLLBACK;')).toBe(true);
        await setup.query(sql.slice(0,-'ROLLBACK;'.length)+'COMMIT;');
      }
      const fixture=(actor:string,ids:number[],candidate=true)=>{
        const requestKey=randomUUID();
        const intent:GroupCreationIntent={recipientType:candidate?'selected-candidates':'selected-interpreters',
          recipientIds:ids,projectPart:null,content:{requiresBilingualOpening:false,libraryFingerprint:null,
            scenarios:[{title:'Synthetic fixture',durationLimitSec:60,scriptPrompt:null}],
            audios:[{mime:'audio/mpeg',sizeBytes:10,sha256:'a'.repeat(64)}]}};
        return {identity:prepareGroupCreationIdentity(actor,requestKey,intent),intent,storageOrigin:origin};
      };
      const withClaim=(f:ReturnType<typeof fixture>,claimToken:string)=>{
        const path=groupAudioBatchPath(f.identity,claimToken)+'/0.mp3';
        return {...f,claimToken,verifiedAudio:[{...f.intent.content.audios[0],path,url:'private-'+path}]};
      };
      // Synthetic references are not actual Storage evidence; insert only the
      // database fence in this fixture to exercise the transactional guard.
      const seedFence=async(publication:ReturnType<typeof withClaim>)=>{
        for(const [order,item] of publication.verifiedAudio.entries()){
          await setup.query(
            'INSERT INTO public.roleplay_group_audio_write_claims(actor_user_id,request_key,slot_order,object_path,mime,size_bytes,sha256,payload_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
            [publication.identity.actorUserId,publication.identity.requestKey,order,item.path,item.mime,item.sizeBytes,item.sha256,publication.identity.payloadHash],
          );
        }
      };
      // Actual DB fence, two independent Prisma clients, synthetic provider.
      const wav=Buffer.alloc(16044);
      wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
      wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
      wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);
      wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(16000,40);
      const audioIntent:GroupCreationIntent={...fixture('ci-fence',[1]).intent,
        content:{requiresBilingualOpening:false,libraryFingerprint:null,
          scenarios:[{title:'Synthetic fence',durationLimitSec:60,scriptPrompt:null}],
          audios:[{mime:'audio/wav',sizeBytes:wav.length,sha256:createHash('sha256').update(wav).digest('hex')}]}};
      const audioIdentity=prepareGroupCreationIdentity('ci-fence',randomUUID(),audioIntent);
      const audioClaim=await claimGroupCreation(db1,audioIdentity);
      if(audioClaim.kind!=='CLAIMED') throw new Error('Audio claim failed');
      const audioInput={identity:audioIdentity,intent:audioIntent,claimToken:audioClaim.claimToken,storageOrigin:origin};
      let writes=0;let stored:Uint8Array|undefined;
      const port={
        async writeIfAbsent(_path:string,bytes:Uint8Array){writes++;stored=new Uint8Array(bytes);throw new Error('Synthetic lost acknowledgement');},
        async read(){if(!stored) throw new Error('Not present');return new Response(new Uint8Array(stored)).body!;},
      };
      const concurrentAudio=await Promise.allSettled([writeGroupAudioSlotOnce(db1,port,audioInput,0,wav),writeGroupAudioSlotOnce(db2,port,audioInput,0,wav)]);
      expect(concurrentAudio.some(r=>r.status==='fulfilled')).toBe(true);
      expect(writes).toBe(1);
      expect((await recoverGroupAudioSlot(db2,{read:port.read},audioInput,0)).sha256).toBe(audioIntent.content.audios[0].sha256);
      expect(writes).toBe(1);
      expect((await setup.query("SELECT count(*)::int AS n FROM public.roleplay_group_audio_write_claims WHERE actor_user_id='ci-fence'")).rows[0].n).toBe(1);
      await expect(setup.query("DELETE FROM public.roleplay_group_audio_write_claims WHERE actor_user_id='ci-fence'")).rejects.toMatchObject({code:'23514'});
      const f=fixture('ci-admin-a',[3,2,1]);
      const claims=await Promise.all([claimGroupCreation(db1,f.identity),claimGroupCreation(db2,f.identity)]);
      const winners=claims.filter(c=>c.kind==='CLAIMED');
      expect(winners).toHaveLength(1);
      expect(claims.filter(c=>c.kind==='IN_PROGRESS')).toHaveLength(1);
      const winner=winners[0];
      if(winner.kind!=='CLAIMED') throw new Error('No claim winner');
      const publication=withClaim(f,winner.claimToken);
      await expect(publishVerifiedGroupTransaction(db1,publication)).rejects.toMatchObject({code:'COMPLETION_REJECTED'});
      expect(await recoverGroupReceiptSnapshot(db2,f.identity.actorUserId,f.identity.requestKey)).toEqual({status:'IN_PROGRESS'});
      await seedFence(publication);
      // Competing writers with the same winning token still cannot publish twice.
      const results=await Promise.allSettled([publishVerifiedGroupTransaction(db1,publication),publishVerifiedGroupTransaction(db2,publication)]);
      expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
      const success=results.find(r=>r.status==='fulfilled');
      if(!success||success.status!=='fulfilled') throw new Error('Publication failed');
      expect(success.value).toMatchObject({status:'COMPLETED',requestedCount:3,createdCount:1,skippedCount:1,unavailableCount:1});
      expect(await recoverGroupReceiptSnapshot(db2,f.identity.actorUserId,f.identity.requestKey)).toEqual(success.value);
      expect(await recoverGroupReceiptSnapshot(db2,'ci-foreign',f.identity.requestKey)).toEqual({status:'NOT_FOUND'});
      const count=async(actor:string)=>Number((await setup.query<{n:number}>('SELECT count(*)::int AS n FROM public.roleplay_sessions WHERE group_actor_user_id=$1',[actor])).rows[0].n);
      expect(await count('ci-admin-a')).toBe(1);
      const linked=await setup.query<{status:string;scenarios:number;accesses:number}>(
        "SELECT s.status::text AS status,(SELECT count(*)::int FROM public.roleplay_scenarios r WHERE r.session_id=s.id) AS scenarios,(SELECT count(*)::int FROM public.roleplay_access a WHERE a.session_id=s.id) AS accesses FROM public.roleplay_sessions s WHERE group_actor_user_id='ci-admin-a'");
      expect(linked.rows).toEqual([{status:'DRAFT',scenarios:1,accesses:1}]);
      const privateRows=await setup.query("SELECT s.base_audio_url,s.base_audio_path,r.base_audio_url AS scenario_url FROM public.roleplay_sessions s JOIN public.roleplay_scenarios r ON r.session_id=s.id WHERE s.group_actor_user_id='ci-admin-a'");
      expect(privateRows.rows).toEqual([{base_audio_url:publication.verifiedAudio[0].url,base_audio_path:publication.verifiedAudio[0].url,scenario_url:publication.verifiedAudio[0].url}]);
      // Legacy candidate owner must not block an interpreter with the same ID.
      const i=fixture('ci-admin-i',[1],false);
      const ic=await claimGroupCreation(db1,i.identity);
      if(ic.kind!=='CLAIMED') throw new Error('Interpreter claim failed');
      const ip=withClaim(i,ic.claimToken);
      await seedFence(ip);
      const ir=await publishVerifiedGroupTransaction(db1,ip);
      expect(ir.createdCount).toBe(1);
      expect(await recoverGroupReceiptSnapshot(db2,i.identity.actorUserId,i.identity.requestKey)).toEqual(ir);
      // A distinct request cannot duplicate an already occupied recipient.
      const blocked=fixture('ci-admin-b',[1,2]);
      const bc=await claimGroupCreation(db1,blocked.identity);
      if(bc.kind!=='CLAIMED') throw new Error('Blocked claim failed');
      const bp=withClaim(blocked,bc.claimToken);
      await seedFence(bp);
      const br=await publishVerifiedGroupTransaction(db1,bp);
      expect(br).toMatchObject({status:'NO_CREATIONS',createdCount:0,skippedCount:2});
      expect(await recoverGroupReceiptSnapshot(db2,blocked.identity.actorUserId,blocked.identity.requestKey)).toEqual(br);
      // Fixture trigger throws on candidate 5, after candidate 4's writes.
      const bad=fixture('ci-admin-fail',[4,5]);
      const fc=await claimGroupCreation(db1,bad.identity);
      if(fc.kind!=='CLAIMED') throw new Error('Failure claim failed');
      const fp=withClaim(bad,fc.claimToken);
      await seedFence(fp);
      await expect(publishVerifiedGroupTransaction(db1,fp)).rejects.toMatchObject({code:'STORE_UNAVAILABLE'});
      expect(await count('ci-admin-fail')).toBe(0);
      expect(await recoverGroupReceiptSnapshot(db2,bad.identity.actorUserId,bad.identity.requestKey)).toEqual({status:'IN_PROGRESS'});
      const orphans=await setup.query<{n:number}>("SELECT (SELECT count(*) FROM public.roleplay_scenarios r LEFT JOIN public.roleplay_sessions s ON s.id=r.session_id WHERE s.id IS NULL)::int+(SELECT count(*) FROM public.roleplay_access a LEFT JOIN public.roleplay_sessions s ON s.id=a.session_id WHERE s.id IS NULL)::int AS n");
      expect(orphans.rows[0].n).toBe(0);
      expect((await setup.query("SELECT count(*)::int AS n FROM public.roleplay_sessions WHERE recruitment_candidate_id IN (4,5)")).rows[0].n).toBe(0);
    }finally{
      await Promise.allSettled([db1.$disconnect(),db2.$disconnect(),setup.end()]);
    }
  },120_000);
});
