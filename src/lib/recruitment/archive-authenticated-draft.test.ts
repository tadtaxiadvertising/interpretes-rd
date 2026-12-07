import { beforeEach,describe,expect,it,vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
const m=vi.hoisted(()=>({auth:vi.fn()}));
vi.mock('@/lib/auth-rbac',()=>({requireRole:m.auth}));
import { prepareAuthenticatedArchiveOperation } from './archive-authenticated-draft';

const proposal={candidateId:5,expectedVersion:0,operation:'archive',
  requestId:'00000000-0000-4000-8000-000000000005',reason:'Synthetic archive reason'};
const scope={actorId:'authenticated-admin',candidateId:5,operation:'archive',grantId:'9223372036854775807'};
const context={candidateId:5,version:0,operation:null,historyCount:'0',applicationCount:'1',
  applicationStatus:'REJECTED',activeSession:false,requestUsed:false};
function fixture(scopes:unknown[]=[scope],contexts:unknown[]=[context]){
  const query=vi.fn().mockResolvedValueOnce(scopes).mockResolvedValueOnce(contexts);
  const tx={$queryRaw:query};
  const run=vi.fn(async(callback:(value:unknown)=>unknown)=>callback(tx));
  const db={$transaction:run} as unknown as Pick<PrismaClient,'$transaction'>;
  return {query,run,prepare:(input:unknown=proposal)=>prepareAuthenticatedArchiveOperation(db,input)};
}
describe('authenticated archive proposal preparation',()=>{
  beforeEach(()=>{m.auth.mockReset();m.auth.mockResolvedValue({id:'authenticated-admin',role:'ADMIN'});});
  it('derives the immutable actor and exact bigint grant in a consistent read snapshot',async()=>{
    const f=fixture();
    expect(await f.prepare()).toEqual({prepared:true,
      draft:{...proposal,actorId:'authenticated-admin',expectedGrantId:scope.grantId},
      requiresReconciliation:true,activationAuthorized:false});
    expect(m.auth).toHaveBeenCalledWith('ADMIN');
    expect(m.auth.mock.invocationCallOrder[0]).toBeLessThan(f.run.mock.invocationCallOrder[0]);
    expect(f.run).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'RepeatableRead',timeout:5000});
    expect(f.query).toHaveBeenCalledTimes(2);
    const first=f.query.mock.calls[0];
    expect(first.slice(1)).toEqual(['authenticated-admin',5,'archive']);
    expect(first[0].join('')).toContain("r.change='revoke'");
    for(const [sql] of f.query.mock.calls)expect(sql.join('')).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });
  it('rejects malformed proposals and injected server fields before authentication',async()=>{
    const f=fixture();
    for(const patch of [{actorId:'fake'},{grantId:'1'},{expectedGrantId:'1'},{activationAuthorized:true},
      {candidateId:'5'},{candidateId:0},{expectedVersion:-1},{expectedVersion:2147483647},
      {operation:'delete'},{requestId:'bad'},{reason:'short'},{reason:'bad\u0000reason example'}]){
      expect(await f.prepare({...proposal,...patch})).toEqual({prepared:false,reason:'invalid-proposal'});
    }
    expect(m.auth).not.toHaveBeenCalled();expect(f.run).not.toHaveBeenCalled();
  });
  it('rejects missing, wrong, ambiguous or malformed scope before evidence reads',async()=>{
    for(const scopes of [[],[scope,scope],[{...scope,actorId:'other'}],[{...scope,candidateId:6}],
      [{...scope,operation:'restore'}],[{...scope,grantId:'0'}],[{...scope,grantId:'9223372036854775808'}],[{...scope,grantId:1}]]){
      const f=fixture(scopes);
      expect(await f.prepare()).toEqual({prepared:false,reason:'permission-unavailable'});
      expect(f.query).toHaveBeenCalledTimes(1);
    }
  });
  it('preserves exact positive bigint boundaries under the ES2017 target',async()=>{
    for(const grantId of ['1','9007199254740993','999999999999999999','9223372036854775806','9223372036854775807']){
      const f=fixture([{...scope,grantId}]);
      expect(await f.prepare()).toMatchObject({prepared:true,draft:{expectedGrantId:grantId}});
    }
    for(const grantId of ['00','01','-1','+1','1e3',' 1','1\n','9223372036854775808','10000000000000000000']){
      const f=fixture([{...scope,grantId}]);
      expect(await f.prepare()).toEqual({prepared:false,reason:'permission-unavailable'});
      expect(f.query).toHaveBeenCalledTimes(1);
    }
  });
  it('rejects stale versions, reused request keys and repeated operations',async()=>{
    for(const ctx of [{...context,requestUsed:true},{...context,version:1,operation:'archive',historyCount:'1'}]){
      expect(await fixture([scope],[ctx]).prepare()).toEqual({prepared:false,reason:'transition-conflict'});
    }
    expect(await fixture([scope],[{...context,version:1,operation:'archive',historyCount:'1'}]).prepare({...proposal,expectedVersion:1})).toEqual({prepared:false,reason:'transition-conflict'});
  });
  it('rejects unverified context and ineligible archival candidates',async()=>{
    for(const ctx of [{...context,historyCount:'1'},{...context,operation:'archive'},{...context,applicationCount:'2'},{...context,activeSession:null}]){
      expect(await fixture([scope],[ctx]).prepare()).toEqual({prepared:false,reason:'unverified-context'});
    }
    for(const ctx of [{...context,applicationStatus:'HIRED'},{...context,applicationStatus:'APPLIED'},
      {...context,applicationCount:'0',applicationStatus:null},{...context,activeSession:true}]){
      expect(await fixture([scope],[ctx]).prepare()).toEqual({prepared:false,reason:'ineligible-candidate'});
    }
  });
  it('prepares restoration with its own grant without reopening the application',async()=>{
    const restore={...proposal,expectedVersion:1,operation:'restore'};
    const f=fixture([{...scope,operation:'restore'}],[{...context,version:1,operation:'archive',historyCount:'1'}]);
    expect(await f.prepare(restore)).toMatchObject({prepared:true,draft:{operation:'restore',expectedVersion:1,expectedGrantId:scope.grantId},activationAuthorized:false});
  });
  it('fails closed on auth or database exceptions without exposing details',async()=>{
    const log=vi.spyOn(console,'error').mockImplementation(()=>{});
    try{
      const f=fixture();m.auth.mockRejectedValueOnce(new Error('synthetic-private-identity'));
      expect(await f.prepare()).toEqual({prepared:false,reason:'unavailable'});
      expect(f.run).not.toHaveBeenCalled();
      const other=fixture();other.query.mockReset().mockRejectedValueOnce(new Error('synthetic-private-db'));
      expect(await other.prepare()).toEqual({prepared:false,reason:'unavailable'});
      expect(log).toHaveBeenCalledWith('[recruitment] Archive preparation unavailable:','Error');
      expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic-private');
    }finally{log.mockRestore();}
  });
});
