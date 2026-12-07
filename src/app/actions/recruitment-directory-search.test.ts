import { beforeEach,describe,it,expect,vi } from 'vitest';
const m=vi.hoisted(()=>({auth:vi.fn(),profile:vi.fn(),rows:vi.fn(),execute:vi.fn(),transaction:vi.fn()}));
vi.mock('@/lib/auth/actions',()=>({validateAction:m.auth}));
vi.mock('@/lib/prisma',()=>({default:{$transaction:m.transaction}}));
import { searchCandidateDirectory } from './recruitment-directory-search';
describe('private global candidate search server action',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    m.auth.mockResolvedValue({user:{role:'admin',profileId:'admin-profile'}});
    m.profile.mockResolvedValue({id:'admin-profile',role:'admin'});
    m.execute.mockResolvedValue(0);
    m.rows.mockResolvedValue([]);
    m.transaction.mockImplementation(async cb=>cb({userProfile:{findUnique:m.profile},recruitmentCandidate:{findMany:m.rows},$executeRaw:m.execute}));
  });
  it('denies unauthorized requests before opening a transaction',async()=>{
    for(const auth of [{error:'denied'},{user:{role:'admin',profileId:null}},{user:{role:'candidate',profileId:'x'}}]){
      m.auth.mockResolvedValueOnce(auth);
      expect(await searchCandidateDirectory({query:'example',page:1})).toEqual({ok:false,reason:'forbidden'});
    }
    expect(m.transaction).not.toHaveBeenCalled();
  });
  it('rejects invalid input and missing, mismatched or demoted profiles',async()=>{
    expect(await searchCandidateDirectory({query:'a',page:1})).toEqual({ok:false,reason:'invalid'});
    expect(m.transaction).not.toHaveBeenCalled();
    for(const profile of [null,{id:'another',role:'admin'},{id:'admin-profile',role:'candidate'}]){
      m.profile.mockResolvedValueOnce(profile);
      expect(await searchCandidateDirectory({query:'example',page:1})).toEqual({ok:false,reason:'forbidden'});
    }
    expect(m.rows).not.toHaveBeenCalled();
  });
  it('selects minimal fields, limits work and never returns the lookahead row',async()=>{
    m.rows.mockResolvedValue(Array.from({length:21},(_,i)=>({id:i+1,name:'Candidate '+i,email:'test@example.test',telefono:null,pais:null,notas:'private notes',applications:[{status:'REJECTED',extra:'private'}]})));
    const result=await searchCandidateDirectory({query:'example_test',page:2});
    expect(m.auth).toHaveBeenCalledWith('admin');
    expect(m.profile).toHaveBeenCalledWith({where:{id:'admin-profile'},select:{id:true,role:true}});
    expect(m.execute.mock.calls[0][0].join('')).toContain("SET LOCAL statement_timeout = '3000ms'");
    expect(m.rows).toHaveBeenCalledWith(expect.objectContaining({skip:20,take:21,orderBy:[{createdAt:'desc'},{id:'desc'}],select:{id:true,name:true,email:true,telefono:true,pais:true,applications:{select:{status:true},take:1,orderBy:{createdAt:'desc'}}}}));
    expect(result).toMatchObject({ok:true,page:2,hasNext:true});
    if(!result.ok)throw Error('Expected successful search');
    expect(result.rows).toHaveLength(20);
    expect(result.rows[0]).toEqual({id:1,name:'Candidate 0',email:'test@example.test',telefono:null,pais:null,applicationStatus:'REJECTED'});
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it('returns a generic error and does not log query content',async()=>{
    m.rows.mockRejectedValue(new Error('private-query@example.test'));
    const log=vi.spyOn(console,'error').mockImplementation(()=>{});
    try{
      expect(await searchCandidateDirectory({query:'private-query@example.test',page:1})).toEqual({ok:false,reason:'unavailable'});
      expect(log).toHaveBeenCalledWith('[recruitment] Candidate directory search failed:','Error');
    }finally{log.mockRestore();}
  });
});
