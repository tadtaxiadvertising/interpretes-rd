import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const m=vi.hoisted(()=>({identity:null as any,access:null as any,findFirst:vi.fn(),sign:vi.fn(),setCookie:vi.fn(),opening:vi.fn()}));
vi.mock('@/lib/prisma',()=>({default:{roleplayAccess:{findFirst:m.findFirst}}}));
vi.mock('@/lib/identity/resolve-user',()=>({resolveCurrentIdentity:async()=>m.identity}));
vi.mock('next/headers',()=>({cookies:async()=>({set:m.setCookie})}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
vi.mock('@/lib/roleplay',()=>({getSignedAudioUrl:m.sign,createSignedResponseUploadUrl:vi.fn(),confirmUpload:vi.fn(),validateAudioMetadata:vi.fn()}));
vi.mock('@/lib/roleplay/bilingual-opening-guard',()=>({canProgressPastBilingualOpening:m.opening,OPENING_REQUIRED_MESSAGE:'Opening required'}));
vi.mock('@/lib/auth/actions',()=>({validateAction:vi.fn()}));
vi.mock('@/lib/notifications/notify-roleplay',()=>({notifyRoleplayEvaluation:vi.fn()}));
import {validateInviteToken} from '@/app/actions/roleplay';

const origin='https://fixture.invalid';
const reference='private-base/bulk-123e4567-e89b-12d3-0456-426614174000/0.wav';
const legacy=origin+'/storage/v1/object/public/roleplay-audio/base/legacy/0.wav';
const run=()=>validateInviteToken({token:'fixture-token'});
describe('server action invitation playback parity',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL',origin);
    m.identity={userId:'candidate-fixture',role:'candidate',candidateId:7,interpreterId:null};
    m.access={usedAt:null,expiresAt:new Date(Date.now()+60_000),session:{id:'fixture-session',status:'INVITED',recruitmentCandidateId:7,interpreterId:9,baseAudioUrl:reference,baseAudioPath:reference}};
    m.findFirst.mockImplementation(async()=>m.access);
    m.sign.mockResolvedValue('https://signed.example/fixture');
    m.opening.mockResolvedValue(true);
  });
  afterEach(()=>vi.unstubAllEnvs());
  it('signs a private group reference only after authorization and opening',async()=>{
    expect(await run()).toMatchObject({success:true,data:{baseAudioUrl:'https://signed.example/fixture'}});
    expect(m.sign).toHaveBeenCalledExactlyOnceWith(reference,3600);
    expect(m.opening.mock.invocationCallOrder[0]).toBeLessThan(m.sign.mock.invocationCallOrder[0]);
  });
  it('handles a private path with an empty URL and signs canonical legacy storage',async()=>{
    m.access.session.baseAudioUrl='';
    expect(await run()).toMatchObject({success:true,data:{baseAudioUrl:'https://signed.example/fixture'}});
    expect(m.sign).toHaveBeenLastCalledWith(reference,3600);
    m.access.session.baseAudioUrl=legacy;m.access.session.baseAudioPath=null;
    expect(await run()).toMatchObject({success:true,data:{baseAudioUrl:'https://signed.example/fixture'}});
    expect(m.sign).toHaveBeenLastCalledWith('base/legacy/0.wav',3600);
  });
  it('rejects stale signed URLs, malformed references and conflicting fields',async()=>{
    for(const [url,path] of [[legacy+'?token=STALE',null],[legacy,reference],[reference,'base/legacy/0.wav'],[reference+'?token=STALE',null]]){
      m.access.session.baseAudioUrl=url;m.access.session.baseAudioPath=path;
      const result=await run();
      expect(result).toMatchObject({success:true,data:{baseAudioUrl:null}});
      expect(JSON.stringify(result)).not.toContain('STALE');
    }
    expect(m.sign).not.toHaveBeenCalled();
  });
  it('does not sign for foreign owner, provisional interpreter, used or expired invitation, or closed opening',async()=>{
    m.identity.candidateId=8;expect(await run()).toMatchObject({success:false,code:'FORBIDDEN'});
    m.identity={userId:'other',role:'interpreter',candidateId:null,interpreterId:9};expect(await run()).toMatchObject({success:false,code:'FORBIDDEN'});
    m.identity={userId:'candidate-fixture',role:'candidate',candidateId:7,interpreterId:null};
    m.access.usedAt=new Date();expect(await run()).toMatchObject({success:false,code:'TOKEN_USED'});
    m.access.usedAt=null;m.access.expiresAt=new Date(Date.now()-1000);expect(await run()).toMatchObject({success:false,code:'TOKEN_EXPIRED'});
    m.access.expiresAt=new Date(Date.now()+60_000);m.opening.mockResolvedValue(false);
    expect(await run()).toMatchObject({success:true,data:{baseAudioUrl:null}});
    expect(m.sign).not.toHaveBeenCalled();
  });
  it('keeps external legacy HTTPS assets and fails closed when private signing fails',async()=>{
    m.access.session.baseAudioPath=null;m.access.session.baseAudioUrl='https://assets.example/fixture.wav';
    expect(await run()).toMatchObject({success:true,data:{baseAudioUrl:'https://assets.example/fixture.wav'}});
    expect(m.sign).not.toHaveBeenCalled();
    m.access.session.baseAudioUrl=reference;m.sign.mockRejectedValue(new Error('private failure'));
    expect(await run()).toMatchObject({success:true,data:{baseAudioUrl:null}});
  });
});
