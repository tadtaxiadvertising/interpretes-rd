// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/auth/actions',()=>({validateAction:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({actorFromBearer:vi.fn()}));
vi.mock('@/lib/security/rate-limit',()=>({applyRateLimit:vi.fn(),RATE_LIMITS:{audioUpload:{}}}));
vi.mock('@/lib/transcription/runtime',()=>({getRuntimeTranscriptionManager:vi.fn()}));
vi.mock('@/lib/transcription/inspect-audio',()=>({inspectTranscriptionMp3:vi.fn()}));
import { POST } from './route';
import { validateAction } from '@/lib/auth/actions';
import { actorFromBearer } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/security/rate-limit';
import { getRuntimeTranscriptionManager } from '@/lib/transcription/runtime';
import { inspectTranscriptionMp3 } from '@/lib/transcription/inspect-audio';
import { TranscriptionError } from '@/lib/transcription/groq';

const origin='https://studio.example.test';
const transcribe=vi.fn();
function request(options: {origin?:string; consent?:string; filename?:string; bearer?:boolean}={}) {
  const data=new FormData();
  data.append('audio',new File(['synthetic fixture'],options.filename??'private-name.mp3',{type:'audio/mpeg'}));
  const headers=new Headers({origin:options.origin??origin,'x-transcription-consent':options.consent??'synthetic-only'});
  if(options.bearer) headers.set('authorization','Bearer fixture');
  return new Request(origin+'/api/admin/roleplays/studio/transcription',{method:'POST',headers,body:data});
}
describe('Groq Studio pilot',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    vi.stubEnv('TRANSCRIPTION_STUDIO_PILOT_ENABLED','true');
    vi.stubEnv('TRANSCRIPTION_ENABLED','true');
    vi.stubEnv('FRONTEND_ORIGIN',origin);
    vi.mocked(validateAction).mockResolvedValue({user:{userId:'admin',role:'admin'}} as never);
    vi.mocked(applyRateLimit).mockReturnValue({success:true} as never);
    vi.mocked(inspectTranscriptionMp3).mockResolvedValue(12);
    vi.mocked(getRuntimeTranscriptionManager).mockReturnValue({transcribe} as never);
    transcribe.mockResolvedValue({provider:'groq',text:'Hola',segments:[{start:0,end:1,text:'Hola'}]});
  });
  afterEach(()=>vi.unstubAllEnvs());
  it('denies non-admin before inspecting audio',async()=>{
    vi.mocked(validateAction).mockResolvedValue({error:'Forbidden',code:'UNAUTHORIZED'});
    expect((await POST(request() as never)).status).toBe(403);
    expect(getRuntimeTranscriptionManager).not.toHaveBeenCalled();
  });
  it('denies mismatched bearer identity',async()=>{
    vi.mocked(actorFromBearer).mockResolvedValue({role:'admin',userId:'other'} as never);
    expect((await POST(request({bearer:true}) as never)).status).toBe(403);
    expect(transcribe).not.toHaveBeenCalled();
  });
  it('stays disabled by default',async()=>{
    vi.stubEnv('TRANSCRIPTION_STUDIO_PILOT_ENABLED','false');
    expect((await POST(request() as never)).status).toBe(503);
    expect(getRuntimeTranscriptionManager).not.toHaveBeenCalled();
  });
  it('requires consent and same origin',async()=>{
    expect((await POST(request({consent:'no'}) as never)).status).toBe(403);
    expect((await POST(request({origin:'https://other.example'}) as never)).status).toBe(403);
    expect(inspectTranscriptionMp3).not.toHaveBeenCalled();
  });
  it('rejects unsupported files and rate-limited requests',async()=>{
    expect((await POST(request({filename:'test.wav'}) as never)).status).toBe(400);
    vi.mocked(applyRateLimit).mockReturnValue({success:false} as never);
    expect((await POST(request() as never)).status).toBe(429);
    expect(transcribe).not.toHaveBeenCalled();
  });
  it('returns private SRT using measured duration and neutral filename',async()=>{
    const response=await POST(request() as never);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({success:true,provider:'groq',durationSeconds:12,srt:'1\n00:00:00,000 --> 00:00:01,000\nHola\n'});
    expect(transcribe.mock.calls[0][0].filename).toBe('pilot.mp3');
    expect(transcribe.mock.calls[0][1]).toBe(12);
  });
  it('does not submit failed audio inspection',async()=>{
    vi.mocked(inspectTranscriptionMp3).mockRejectedValue(new Error('invalid'));
    expect((await POST(request() as never)).status).toBe(422);
    expect(transcribe).not.toHaveBeenCalled();
  });
  it('reports quota exhaustion without retrying',async()=>{
    transcribe.mockRejectedValue(new TranscriptionError('all_local_quotas_exhausted'));
    expect((await POST(request() as never)).status).toBe(429);
    expect(transcribe).toHaveBeenCalledOnce();
  });
});
