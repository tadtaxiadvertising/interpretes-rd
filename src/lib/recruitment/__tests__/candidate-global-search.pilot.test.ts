// @vitest-environment node
import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest';
import { PrismaClient,type Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
const m=vi.hoisted(()=>({auth:vi.fn(),transaction:vi.fn()}));
vi.mock('@/lib/auth/actions',()=>({validateAction:m.auth}));
vi.mock('@/lib/prisma',()=>({default:{$transaction:m.transaction}}));
import { searchCandidateDirectory } from '@/app/actions/recruitment-directory-search';

const enabled=process.env.CI==='true'&&process.env.GITHUB_ACTIONS==='true'&&
  process.env.RECRUITMENT_ISOLATED_SEARCH_PILOT==='true'&&process.env.NODE_ENV!=='production';
const profileId='00000000-0000-4000-8000-000000000001';

describe.skipIf(!enabled)('global candidate search with actual Prisma PostgreSQL adapter',()=>{
  let db:PrismaClient;
  let observedTimeout:string|undefined;
  beforeAll(async()=>{
    // No application singleton or environment-derived URL. Disposable CI only.
    db=new PrismaClient({adapter:new PrismaPg({
      host:'127.0.0.1',port:5432,database:'recruitment_search_test',
      user:'postgres',password:'isolated-ci-fixture-only',ssl:false,
      connectionTimeoutMillis:5000,statement_timeout:10000,max:1,
    })});
    expect(await db.$queryRaw<{name:string;port:number}[]>`
      SELECT current_database() AS name,inet_server_port() AS port
    `).toEqual([{name:'recruitment_search_test',port:5432}]);
    await db.$executeRaw`CREATE TYPE public."RecruitmentApplicationStatus" AS ENUM ('APPLIED','REJECTED','HIRED')`;
    await db.$executeRaw`CREATE TABLE public.user_profiles(id uuid PRIMARY KEY,role text NOT NULL)`;
    await db.$executeRaw`CREATE TABLE public.recruitment_candidates(
      id integer PRIMARY KEY,name text NOT NULL,email text NOT NULL UNIQUE,
      telefono text,pais text,notas text,created_at timestamptz
    )`;
    await db.$executeRaw`CREATE TABLE public.recruitment_applications(
      id text PRIMARY KEY,candidate_id integer NOT NULL UNIQUE REFERENCES public.recruitment_candidates(id),
      status public."RecruitmentApplicationStatus" NOT NULL,created_at timestamptz NOT NULL
    )`;
    await db.$executeRaw`INSERT INTO public.user_profiles VALUES(${profileId}::uuid,'admin')`;
    // All records are synthetic, including deliberately similar decoys.
    const fixtures=[
      {id:1,name:'Literal ab%cd',email:'percent@example.test',phone:null,province:'Santiago'},
      {id:2,name:'Literal abXcd',email:'percent-decoy@example.test',phone:null,province:'Santiago'},
      {id:3,name:'Literal ef_gh',email:'underscore@example.test',phone:null,province:'Santiago'},
      {id:4,name:'Literal efXgh',email:'underscore-decoy@example.test',phone:null,province:'Santiago'},
      {id:5,name:'Literal ij\\kl',email:'slash@example.test',phone:null,province:'Santiago'},
      {id:6,name:'Literal ijkl',email:'slash-decoy@example.test',phone:null,province:'Santiago'},
      {id:7,name:"María O'Neil",email:'accent@example.test',phone:'8095550100',province:'La Vega'},
    ];
    for(const row of fixtures){
      await db.$executeRaw`INSERT INTO public.recruitment_candidates
        VALUES(${row.id},${row.name},${row.email},${row.phone},${row.province},'synthetic-private-note','2026-11-01T00:00:00Z')`;
    }
    await db.$executeRaw`INSERT INTO public.recruitment_applications
      VALUES('synthetic-app-7',7,'REJECTED','2026-11-01T00:00:00Z')`;
    await db.$executeRaw`INSERT INTO public.recruitment_candidates
      SELECT n,'Synthetic pagination '||n,'batch-'||n||'@example.test',NULL,NULL,
        'synthetic-private-note','2026-11-02T00:00:00Z'::timestamptz
      FROM generate_series(100,144) n`;
    m.auth.mockResolvedValue({user:{role:'admin',profileId}});
    // Only the authentication boundary is mocked; the actual action runs
    // unchanged against a real transaction, Prisma query and enum relation.
    m.transaction.mockImplementation(async(callback:(tx:Prisma.TransactionClient)=>Promise<unknown>,options:Parameters<PrismaClient['$transaction']>[1])=>
      db.$transaction(async tx=>{
        const result=await callback(tx);
        observedTimeout=(await tx.$queryRaw<{value:string}[]>`SELECT current_setting('statement_timeout') AS value`)[0].value;
        return result;
      },options));
  },30000);
  afterAll(async()=>{if(db)await db.$disconnect();});

  async function ids(query:string,page=1){
    const result=await searchCandidateDirectory({query,page});
    if(!result.ok)throw new Error('Expected successful isolated search');
    return result.rows.map(row=>row.id);
  }
  it('matches pattern characters literally and ANDs terms across fields',async()=>{
    expect(await ids('ab%cd')).toEqual([1]);
    expect(await ids('ef_gh')).toEqual([3]);
    expect(await ids('ij\\kl')).toEqual([5]);
    expect(await ids("O'Neil")).toEqual([7]);
    expect(await ids('MARÍA 809555')).toEqual([7]);
    expect(await ids('MARÍA Santiago')).toEqual([]);
    expect(await ids("abc' OR '1'='1")).toEqual([]);
    expect(observedTimeout).toBe('3s');
    // SET LOCAL must not leak to the next transaction on the same pool.
    expect(await db.$queryRaw<{value:string}[]>`SELECT current_setting('statement_timeout') AS value`).toEqual([{value:'10s'}]);
  });
  it('keeps stable tie-break ordering and excludes lookahead from returned records',async()=>{
    const pages=[];
    for(const page of [1,2,3])pages.push(await searchCandidateDirectory({query:'Synthetic pagination',page}));
    expect(pages.map(result=>result.ok?{page:result.page,count:result.rows.length,next:result.hasNext}:result)).toEqual([
      {page:1,count:20,next:true},{page:2,count:20,next:true},{page:3,count:5,next:false},
    ]);
    expect(pages.flatMap(result=>result.ok?result.rows.map(row=>row.id):[])).toEqual(Array.from({length:45},(_,i)=>144-i));
    expect(JSON.stringify(pages)).not.toContain('synthetic-private-note');
    expect(await searchCandidateDirectory({query:"O'Neil",page:1})).toEqual({ok:true,page:1,hasNext:false,rows:[
      {id:7,name:"María O'Neil",email:'accent@example.test',telefono:'8095550100',pais:'La Vega',applicationStatus:'REJECTED'},
    ]});
  });
  it('fails safely under a real database lock and recovers after release',async()=>{
    const blocker=new PrismaClient({adapter:new PrismaPg({
      host:'127.0.0.1',port:5432,database:'recruitment_search_test',
      user:'postgres',password:'isolated-ci-fixture-only',ssl:false,
      connectionTimeoutMillis:5000,statement_timeout:10000,max:1,
    })});
    const log=vi.spyOn(console,'error').mockImplementation(()=>{});
    try{
      expect(await ids('ab%cd')).toEqual([1]);
      await blocker.$transaction(async tx=>{
        await tx.$executeRaw`LOCK TABLE public.recruitment_candidates IN ACCESS EXCLUSIVE MODE`;
        // The lock remains held until the action returns. The search must
        // fail closed rather than return an empty success or wait forever.
        expect(await searchCandidateDirectory({query:'ab%cd',page:1})).toEqual({ok:false,reason:'unavailable'});
        expect(log).toHaveBeenCalledWith('[recruitment] Candidate directory search failed:','Error');
      },{timeout:10000});
      expect(await ids('ab%cd')).toEqual([1]);
    }finally{log.mockRestore();await blocker.$disconnect();}
  },15000);
  it('denies search when the actual linked profile is demoted or absent',async()=>{
    await db.$executeRaw`UPDATE public.user_profiles SET role='candidate' WHERE id=${profileId}::uuid`;
    try{
      expect(await searchCandidateDirectory({query:'Synthetic pagination',page:1})).toEqual({ok:false,reason:'forbidden'});
      m.auth.mockResolvedValueOnce({user:{role:'admin',profileId:'00000000-0000-4000-8000-000000000002'}});
      expect(await searchCandidateDirectory({query:'Synthetic pagination',page:1})).toEqual({ok:false,reason:'forbidden'});
    }finally{
      await db.$executeRaw`UPDATE public.user_profiles SET role='admin' WHERE id=${profileId}::uuid`;
    }
  });
});
