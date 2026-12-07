// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readRoleplayQaRevisionEvidence, readAndPrepareRoleplayQaRevision } from './qa-revision-read';

import { prepareScopedQaRevisionPreview } from './qa-revision-eligibility';

const enabled = process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true' &&
  process.env.ROLEPLAY_ISOLATED_QA_REVISION_PILOT === 'true' && process.env.NODE_ENV !== 'production';

describe.skipIf(!enabled)('isolated QA revision reader Prisma pilot', () => {
  it('decodes actual PostgreSQL arrays, dates and JSON through the application adapter', async () => {
    // Deliberately no environment-derived database URL or application singleton.
    const db = new PrismaClient({ adapter: new PrismaPg({
      host: '127.0.0.1', port: 5432, database: 'roleplay_qa_revision_test',
      user: 'postgres', password: 'isolated-ci-fixture-only', ssl: false,
      connectionTimeoutMillis: 5000, statement_timeout: 10000, max: 1,
    }) });
    try {
      const identity = await db.$queryRaw<{ name: string; port: number }[]>`
        SELECT current_database() AS name, inet_server_port() AS port
      `;
      expect(identity).toEqual([{ name: 'roleplay_qa_revision_test', port: 5432 }]);
      const verified = await readRoleplayQaRevisionEvidence(db, 'session-a', 5);
      expect(verified).toMatchObject({
        verified: true, revision: 3,
        original: { totalScore: 80, passed: true },
        effective: { totalScore: 96, passed: true },
        activationAuthorized: false,
      });
      expect(await readRoleplayQaRevisionEvidence(db, 'session-a', 6)).toMatchObject({ verified: false });
      expect(await readRoleplayQaRevisionEvidence(db, 'missing', 5)).toMatchObject({ verified: false });
      expect(await readRoleplayQaRevisionEvidence(db, 'session-b', 6)).toMatchObject({ verified: false });
      expect(await readRoleplayQaRevisionEvidence(db, 'session-unrevised', 5)).toMatchObject({
        verified: true, revision: 0, effective: { totalScore: 80, passed: true }, activationAuthorized: false,
      });
      const proposal = {
        expectedSessionId:'session-a',expectedQaScoreId:1,expectedRevision:3,
        requestId:'00000000-0000-0000-0000-000000000010',
        dimensions:{protocol:9.8,interpretation:9.8,language:9.8,service:9.8,technical:9.8},
        criticalError:false,reason:'Synthetic pilot correction',
      };
      const context={ownershipVerified:true,laterAttemptExists:false,sequentialOrGroup:false,openingRequired:false};
      const actors={requestedBy:'pilot-requester',approvedBy:'pilot-approver'};
      expect(await readAndPrepareRoleplayQaRevision(db,'session-a',5,proposal,context,actors))
        .toMatchObject({prepared:true,draft:{revision:4,before:{total:9600},after:{total:9800}},activationAuthorized:false});
      expect(await readAndPrepareRoleplayQaRevision(db,'session-a',6,proposal,context,actors))
        .toEqual({prepared:false,reason:'unavailable-history'});
      expect(await readAndPrepareRoleplayQaRevision(db,'session-a',5,{...proposal,expectedRevision:2},context,actors))
        .toEqual({prepared:false,reason:'stale-revision'});
      // Synthetic eligibility fixtures are installed by the disposable SQL harness.
      expect(await prepareScopedQaRevisionPreview(db,'session-a',5,proposal,actors))
        .toMatchObject({prepared:true,draft:{revision:4,before:{total:9600},after:{total:9800}},activationAuthorized:false});
      expect(await prepareScopedQaRevisionPreview(db,'session-a',6,proposal,actors))
        .toEqual({prepared:false,reason:'unverified-context'});
      const olderProposal={...proposal,expectedSessionId:'session-unrevised',expectedQaScoreId:4,expectedRevision:0};
      expect(await prepareScopedQaRevisionPreview(db,'session-unrevised',5,olderProposal,actors))
        .toEqual({prepared:false,reason:'unverified-context'});
      // Test optional staged metadata in a rolled-back transaction; a
      // sequential owner marker without a registry entry must still deny.
      await expect(db.$transaction(async tx=>{
        await tx.$executeRaw`ALTER TABLE public.roleplay_sessions ADD COLUMN sequential_owner_key TEXT`;
        await tx.$executeRaw`CREATE TABLE public.roleplay_project_assignments(session_id TEXT PRIMARY KEY)`;
        await tx.$executeRaw`UPDATE public.roleplay_sessions SET sequential_owner_key='synthetic-orphan' WHERE id='session-a'`;
        const {inspectQaRevisionEligibility}=await import('./qa-revision-eligibility');
        expect(await inspectQaRevisionEligibility(tx,'session-a',5)).toEqual({eligible:false});
        await tx.$executeRaw`UPDATE public.roleplay_sessions SET sequential_owner_key=NULL WHERE id='session-a'`;
        expect(await inspectQaRevisionEligibility(tx,'session-a',5)).toMatchObject({eligible:true});
        throw new Error('rollback synthetic staged metadata');
      })).rejects.toThrow('rollback synthetic staged metadata');
      // Use two separate adapters in the disposable CI database. Confirm
      // that the helper's key is held against the original admin lock
      // expression, while a different recipient remains available.
      const {lockCandidateRoleplayRecipient,isCurrentCandidateRetrySource}=await import('./candidate-recipient-lock');
      const peer=new PrismaClient({adapter:new PrismaPg({
        host:'127.0.0.1',port:5432,database:'roleplay_qa_revision_test',
        user:'postgres',password:'isolated-ci-fixture-only',ssl:false,
        connectionTimeoutMillis:5000,statement_timeout:10000,max:1,
      })});
      try {
        await expect(db.$transaction(async tx=>{
          expect(await lockCandidateRoleplayRecipient(tx,5)).toBe(true);
          expect(await peer.$transaction(async other=>{
            return other.$queryRaw<{same:boolean;different:boolean}[]>`
              SELECT pg_try_advisory_xact_lock(hashtextextended('roleplay:candidate:5',0)) AS same,
                pg_try_advisory_xact_lock(hashtextextended('roleplay:candidate:6',0)) AS different
            `;
          })).toEqual([{same:false,different:true}]);
          expect(await isCurrentCandidateRetrySource(tx,'session-a',5)).toBe(true);
          expect(await isCurrentCandidateRetrySource(tx,'session-unrevised',5)).toBe(false);
          await tx.$executeRaw`INSERT INTO public.roleplay_sessions(id,status,recruitment_candidate_id,created_at)
            VALUES('synthetic-newer-attempt','STARTED',5,'2026-11-03T00:00:00Z')`;
          expect(await isCurrentCandidateRetrySource(tx,'session-a',5)).toBe(false);
          await tx.$executeRaw`UPDATE public.roleplay_sessions SET status='CANCELLED' WHERE id='synthetic-newer-attempt'`;
          expect(await isCurrentCandidateRetrySource(tx,'session-a',5)).toBe(true);
          await tx.$executeRaw`UPDATE public.roleplay_sessions SET status='STARTED',created_at='2026-11-02T00:00:00Z' WHERE id='synthetic-newer-attempt'`;
          expect(await isCurrentCandidateRetrySource(tx,'session-a',5)).toBe(false);
          throw new Error('rollback synthetic retry source');
        },{isolationLevel:'ReadCommitted',timeout:15000})).rejects.toThrow('rollback synthetic retry source');
        expect(await peer.$transaction(async other=>lockCandidateRoleplayRecipient(other,5))).toBe(true);
      } finally { await peer.$disconnect(); }
      // The same deletion service used by both admin surfaces must
      // preserve candidate ownership even for cancelled sessions and
      // legacy score-only records. These IDs exist only in the CI fixture.
      const {deleteCandidateWithoutRoleplayHistory}=await import('../recruitment/delete-candidate-without-roleplay-history');
      await db.$executeRaw`INSERT INTO public.recruitment_candidates(id,result_roleplay)
        VALUES(71,NULL),(72,NULL),(73,0)`;
      await db.$executeRaw`INSERT INTO public.roleplay_sessions(id,status,recruitment_candidate_id,created_at)
        VALUES('synthetic-delete-cancelled','CANCELLED',72,'2026-11-04T00:00:00Z')`;
      expect(await deleteCandidateWithoutRoleplayHistory(db,5)).toEqual({outcome:'protected'});
      expect(await deleteCandidateWithoutRoleplayHistory(db,72)).toEqual({outcome:'protected'});
      expect(await deleteCandidateWithoutRoleplayHistory(db,73)).toEqual({outcome:'protected'});
      expect(await deleteCandidateWithoutRoleplayHistory(db,71)).toEqual({outcome:'deleted'});
      expect(await deleteCandidateWithoutRoleplayHistory(db,71)).toEqual({outcome:'missing'});
      expect(await db.$queryRaw<{id:number}[]>`
        SELECT id FROM public.recruitment_candidates WHERE id IN(71,72,73) ORDER BY id
      `).toEqual([{id:72},{id:73}]);
      expect(await db.$queryRaw<{owner:number;status:string}[]>`
        SELECT recruitment_candidate_id AS owner,status FROM public.roleplay_sessions
        WHERE id='synthetic-delete-cancelled'
      `).toEqual([{owner:72,status:'CANCELLED'}]);
      // Cleanup is limited to synthetic rows in the disposable database.
      await db.$executeRaw`DELETE FROM public.roleplay_sessions WHERE id='synthetic-delete-cancelled'`;
      await db.$executeRaw`DELETE FROM public.recruitment_candidates WHERE id IN(72,73)`;
      // Read-only: the original and revision count must remain unchanged.
      expect(await db.$queryRaw<{ total: number; count: number }[]>`
        SELECT (q.total_score*100)::integer AS total,
          (SELECT count(*)::integer FROM public.roleplay_qa_revisions WHERE session_id='session-a') AS count
        FROM public.qa_scores q WHERE q.id=1
      `).toEqual([{ total: 8000, count: 3 }]);
    } finally {
      await db.$disconnect();
    }
  }, 30000);

  it('serializes hard deletion against even a non-cooperating FK-backed session insertion',async()=>{
    const connect=()=>new PrismaClient({adapter:new PrismaPg({
      host:'127.0.0.1',port:5432,database:'roleplay_qa_revision_test',
      user:'postgres',password:'isolated-ci-fixture-only',ssl:false,
      connectionTimeoutMillis:5000,statement_timeout:10000,max:1,
    })});
    const writer=connect(), competitor=connect();
    const {deleteCandidateWithoutRoleplayHistory}=await import('../recruitment/delete-candidate-without-roleplay-history');
    type Tx=Prisma.TransactionClient;
    const observe=async(tx:Tx,blocked:number,blocker:number)=>{
      // A real lock wait, not a timing assumption based on sleep.
      for(let attempt=0;attempt<50;attempt++){
        const rows=await tx.$queryRaw<{waiting:boolean}[]>`
          SELECT ${blocker}::integer=ANY(pg_blocking_pids(${blocked}::integer)) AS waiting
        `;
        if(rows[0]?.waiting===true)return;
        await new Promise(resolve=>setTimeout(resolve,40));
      }
      throw new Error('Expected PostgreSQL lock wait was not observed');
    };
    const pid=async(db:Pick<Tx,'$queryRaw'>)=>{
      const rows=await db.$queryRaw<{pid:number}[]>`SELECT pg_backend_pid() AS pid`;
      return rows[0].pid;
    };
    const settle=<T,>(promise:Promise<T>)=>promise.then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
    const insert=async(tx:Tx,id:number,sessionId:string)=>{
      await tx.$executeRaw`INSERT INTO public.roleplay_sessions(id,status,recruitment_candidate_id,created_at)
        VALUES(${sessionId},'STARTED',${id},'2026-11-05T00:00:00Z')`;
    };
    const identity=await writer.$queryRaw<{name:string;port:number}[]>`
      SELECT current_database() AS name,inet_server_port() AS port
    `;
    expect(identity).toEqual([{name:'roleplay_qa_revision_test',port:5432}]);
    try{
      await writer.$executeRaw`INSERT INTO public.recruitment_candidates(id,result_roleplay) VALUES(74,NULL),(75,NULL),(76,NULL),(77,NULL)`;
      const otherPid=await pid(competitor);

      // Insertion first: hold the FK KEY SHARE lock without taking the
      // advisory recipient lock. The real deletion helper must wait on the
      // parent row, then see the newly committed session in a fresh statement.
      let deletion:ReturnType<typeof settle<Awaited<ReturnType<typeof deleteCandidateWithoutRoleplayHistory>>>>|undefined;
      try{
        await writer.$transaction(async tx=>{
          await insert(tx,74,'synthetic-delete-race-insert-first');
          deletion=settle(deleteCandidateWithoutRoleplayHistory(competitor,74));
          await observe(tx,otherPid,await pid(tx));
        },{isolationLevel:'ReadCommitted',timeout:10000});
        expect(await deletion).toEqual({ok:true,value:{outcome:'protected'}});
      }finally{if(deletion)await deletion;}
      expect(await writer.$queryRaw<{owner:number}[]>`
        SELECT recruitment_candidate_id AS owner FROM public.roleplay_sessions
        WHERE id='synthetic-delete-race-insert-first'
      `).toEqual([{owner:74}]);
      expect(await writer.$queryRaw<{id:number}[]>`SELECT id FROM public.recruitment_candidates WHERE id=74`).toEqual([{id:74}]);

      // Deletion first: keep the real helper's transaction open just after
      // its DELETE. A writer that ignores advisory locks still waits on the
      // parent FK and fails with 23503 after deletion commits.
      let creation:ReturnType<typeof settle<void>>|undefined;
      const heldDb={
        $transaction:async (callback:(tx:Tx)=>Promise<unknown>)=>writer.$transaction(async tx=>{
          const result=await callback(tx);
          expect(result).toEqual({outcome:'deleted'});
          creation=settle(competitor.$transaction(other=>insert(other,75,'synthetic-delete-race-delete-first'),
            {isolationLevel:'ReadCommitted',timeout:10000}));
          await observe(tx,otherPid,await pid(tx));
          return result;
        },{isolationLevel:'ReadCommitted',timeout:10000}),
      } as unknown as Pick<PrismaClient,'$transaction'>;
      try{
        expect(await deleteCandidateWithoutRoleplayHistory(heldDb,75)).toEqual({outcome:'deleted'});
        const result=await creation;
        // Prisma's pinned pg adapter nests the original SQLSTATE in cause.
        // Check the exact FK too: unrelated constraint failures are not proof.
        expect(result).toMatchObject({ok:false,error:{code:'P2010',meta:{driverAdapterError:{
          cause:{kind:'ForeignKeyConstraintViolation',originalCode:'23503',constraint:{index:'ci_roleplay_candidate_fk'}},
        }}}});
      }finally{if(creation)await creation;}
      expect(await writer.$queryRaw<{id:number}[]>`SELECT id FROM public.recruitment_candidates WHERE id=75`).toEqual([]);
      expect(await writer.$queryRaw<{id:string}[]>`
        SELECT id FROM public.roleplay_sessions WHERE id='synthetic-delete-race-delete-first'
      `).toEqual([]);
      // Insertion rolls back: deletion must see no committed history.
      let afterAbortedInsert:ReturnType<typeof settle<Awaited<ReturnType<typeof deleteCandidateWithoutRoleplayHistory>>>>|undefined;
      try{
        await expect(writer.$transaction(async tx=>{
          await insert(tx,76,'synthetic-delete-race-insert-rollback');
          afterAbortedInsert=settle(deleteCandidateWithoutRoleplayHistory(competitor,76));
          await observe(tx,otherPid,await pid(tx));
          throw new Error('rollback synthetic insertion');
        },{isolationLevel:'ReadCommitted',timeout:10000})).rejects.toThrow('rollback synthetic insertion');
        expect(await afterAbortedInsert).toEqual({ok:true,value:{outcome:'deleted'}});
      }finally{if(afterAbortedInsert)await afterAbortedInsert;}
      expect(await writer.$queryRaw<{id:number}[]>`SELECT id FROM public.recruitment_candidates WHERE id=76`).toEqual([]);
      expect(await writer.$queryRaw<{id:string}[]>`
        SELECT id FROM public.roleplay_sessions WHERE id='synthetic-delete-race-insert-rollback'
      `).toEqual([]);

      // Deletion rolls back: the waiting FK-backed INSERT must succeed,
      // preserving the restored parent and its new session ownership.
      let afterAbortedDelete:ReturnType<typeof settle<void>>|undefined;
      const rollbackDb={
        $transaction:async (callback:(tx:Tx)=>Promise<unknown>)=>writer.$transaction(async tx=>{
          expect(await callback(tx)).toEqual({outcome:'deleted'});
          afterAbortedDelete=settle(competitor.$transaction(other=>insert(other,77,'synthetic-delete-race-delete-rollback'),
            {isolationLevel:'ReadCommitted',timeout:10000}));
          await observe(tx,otherPid,await pid(tx));
          throw new Error('rollback synthetic deletion');
        },{isolationLevel:'ReadCommitted',timeout:10000}),
      } as unknown as Pick<PrismaClient,'$transaction'>;
      try{
        await expect(deleteCandidateWithoutRoleplayHistory(rollbackDb,77)).rejects.toThrow('rollback synthetic deletion');
        expect(await afterAbortedDelete).toEqual({ok:true,value:undefined});
      }finally{if(afterAbortedDelete)await afterAbortedDelete;}
      expect(await writer.$queryRaw<{id:number}[]>`SELECT id FROM public.recruitment_candidates WHERE id=77`).toEqual([{id:77}]);
      expect(await writer.$queryRaw<{owner:number}[]>`
        SELECT recruitment_candidate_id AS owner FROM public.roleplay_sessions
        WHERE id='synthetic-delete-race-delete-rollback'
      `).toEqual([{owner:77}]);
      expect(await deleteCandidateWithoutRoleplayHistory(writer,77)).toEqual({outcome:'protected'});
    }finally{
      // Only the synthetic IDs introduced above, in the isolated CI DB.
      try{
        await writer.$executeRaw`DELETE FROM public.roleplay_sessions WHERE id IN('synthetic-delete-race-insert-first','synthetic-delete-race-delete-first','synthetic-delete-race-insert-rollback','synthetic-delete-race-delete-rollback')`;
        await writer.$executeRaw`DELETE FROM public.recruitment_candidates WHERE id IN(74,75,76,77)`;
      }finally{await Promise.all([writer.$disconnect(),competitor.$disconnect()]);}
    }
  },30000);
});
