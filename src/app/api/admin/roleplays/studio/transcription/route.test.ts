// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/auth/actions',()=>({validateAction:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({actorFromBearer:vi.fn()}));
vi.mock('@/lib/security/rate-limit',()=>({applyRateLimit:vi.fn(),RATE_LIMITS:{audioUpload:{},sessionAccess:{}}}));
vi.mock('@/lib/transcription/runtime',()=>({getRuntimeTranscriptionManager:vi.fn()}));
vi.mock('@/lib/transcription/inspect-audio',()=>({inspectTranscriptionMp3:vi.fn()}));
import { GET, POST } from './route';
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
  function readiness(headers: HeadersInit = {}) {
    return GET(new Request(origin+'/api/admin/roleplays/studio/transcription',{headers}) as never);
  }
  it('checks effective configuration without sending audio or reserving quota',async()=>{
    const response=await readiness();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({success:true,configurationReady:true,providerVerified:false});
    expect(getRuntimeTranscriptionManager).toHaveBeenCalledOnce();
    expect(inspectTranscriptionMp3).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
  });
  it('rejects unauthorized readiness checks before constructing the manager',async()=>{
    vi.mocked(validateAction).mockResolvedValue({error:'Forbidden',code:'UNAUTHORIZED'});
    expect((await readiness()).status).toBe(403);
    expect(getRuntimeTranscriptionManager).not.toHaveBeenCalled();
  });
  it('rejects foreign origin and mismatched bearer for readiness',async()=>{
    expect((await readiness({origin:'https://other.example'})).status).toBe(403);
    expect((await readiness({'sec-fetch-site':'cross-site'})).status).toBe(403);
    vi.mocked(actorFromBearer).mockResolvedValue({role:'admin',userId:'other'} as never);
    expect((await readiness({authorization:'Bearer fixture'})).status).toBe(403);
    expect(getRuntimeTranscriptionManager).not.toHaveBeenCalled();
  });
  it('rate-limits readiness without reading credentials',async()=>{
    vi.mocked(applyRateLimit).mockReturnValue({success:false} as never);
    expect((await readiness()).status).toBe(429);
    expect(getRuntimeTranscriptionManager).not.toHaveBeenCalled();
  });
  it('reports disabled readiness without reading credentials',async()=>{
    vi.stubEnv('TRANSCRIPTION_STUDIO_PILOT_ENABLED','false');
    const response=await readiness();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({code:'TRANSCRIPTION_DISABLED'});
    expect(getRuntimeTranscriptionManager).not.toHaveBeenCalled();
  });
  it('rejects a malformed runtime origin',async()=>{
    vi.stubEnv('FRONTEND_ORIGIN','https://studio.example.test/');
    expect((await readiness()).status).toBe(503);
    expect(getRuntimeTranscriptionManager).not.toHaveBeenCalled();
  });
  it('redacts composition failures and never sends audio',async()=>{
    vi.mocked(getRuntimeTranscriptionManager).mockRejectedValue(new Error('private-fixture-secret'));
    const response=await readiness();
    expect(response.status).toBe(503);
    const body=await response.json();
    expect(body).toMatchObject({code:'TRANSCRIPTION_CONFIGURATION_UNAVAILABLE'});
    expect(JSON.stringify(body)).not.toContain('private-fixture-secret');
    expect(transcribe).not.toHaveBeenCalled();
  });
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
    const response=await POST(request() as never);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({code:'TRANSCRIPTION_DISABLED'});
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
    expect(transcribe.mock.calls[0][0]).toMatchObject({filename:'pilot.mp3',preciseTurns:true});
    expect(transcribe.mock.calls[0][1]).toBe(12);
  });
  it('does not submit failed audio inspection',async()=>{
    vi.mocked(inspectTranscriptionMp3).mockRejectedValue(new Error('invalid'));
    expect((await POST(request() as never)).status).toBe(422);
    expect(transcribe).not.toHaveBeenCalled();
  });
  it.each(['missing_credentials','vault_selection_required','quota_ledger_unavailable','invalid_quota_configuration'])('reports safe configuration error %s',async(code)=>{
    vi.mocked(getRuntimeTranscriptionManager).mockRejectedValue(new TranscriptionError(code));
    const response=await POST(request() as never);
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body=await response.json();
    expect(body.code).toBe('TRANSCRIPTION_CONFIGURATION_UNAVAILABLE');
    expect(JSON.stringify(body)).not.toContain(code);
    expect(transcribe).not.toHaveBeenCalled();
  });
  it.each([[401,'TRANSCRIPTION_PROVIDER_AUTH'],[403,'TRANSCRIPTION_PROVIDER_AUTH'],[500,'TRANSCRIPTION_PROVIDER_UNAVAILABLE'],[503,'TRANSCRIPTION_PROVIDER_UNAVAILABLE']] as const)('classifies provider HTTP %i without retrying',async(status,code)=>{
    transcribe.mockRejectedValue(new TranscriptionError('provider_error',status));
    const response=await POST(request() as never);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({code});
    expect(transcribe).toHaveBeenCalledOnce();
  });
  it('distinguishes an in-flight request from disabled configuration',async()=>{
    let finish!: (value: unknown)=>void;
    let started!: ()=>void;
    const ready = new Promise<void>(resolve=>{started=resolve;});
    transcribe.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;started();}));
    const first = POST(request() as never);
    await ready;
    try {
      const response=await POST(request() as never);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({code:'TRANSCRIPTION_BUSY'});
      expect(transcribe).toHaveBeenCalledOnce();
    } finally {
      finish({provider:'groq',text:'Hola',segments:[{start:0,end:1,text:'Hola'}]});
      expect((await first).status).toBe(200);
    }
  });
  it('reports quota exhaustion without retrying',async()=>{
    transcribe.mockRejectedValue(new TranscriptionError('all_local_quotas_exhausted'));
    expect((await POST(request() as never)).status).toBe(429);
    expect(transcribe).toHaveBeenCalledOnce();
  });
  it('returns sanitized metadata when details=1 is requested',async()=>{
    vi.stubEnv('GROQ_TRANSCRIPTION_MODEL','whisper-large-v3-turbo');
    vi.stubEnv('TRANSCRIPTION_CREDENTIAL_SOURCE','vault');
    vi.stubEnv('GROQ_AUDIO_SECONDS_PER_HOUR','6480');
    const response=await GET(new Request(origin+'/api/admin/roleplays/studio/transcription?details=1') as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success:true,
      configurationReady:true,
      providerVerified:false,
      provider:'groq',
      model:'whisper-large-v3-turbo',
      credentialSource:'vault',
      limits:{secondsPerHour:6480},
    });
  });
  it('clamps minor Whisper tail overshoot onto decoded duration and maps empty/network errors',async()=>{
    transcribe.mockResolvedValueOnce({provider:'groq',text:'Hola',segments:[{start:10,end:12.4,text:'Hola'}]});
    const ok=await POST(request() as never);
    expect(ok.status).toBe(200);
    expect((await ok.json()).srt).toContain('00:00:10,000 --> 00:00:12,000');

    transcribe.mockResolvedValueOnce({provider:'groq',text:'',segments:[]});
    const empty=await POST(request() as never);
    expect(empty.status).toBe(422);
    expect(await empty.json()).toMatchObject({code:'TRANSCRIPTION_EMPTY'});

    transcribe.mockRejectedValueOnce(new TranscriptionError('provider_failure'));
    const net=await POST(request() as never);
    expect(net.status).toBe(502);
    expect(await net.json()).toMatchObject({code:'TRANSCRIPTION_NETWORK_ERROR'});
  });
});
